import { createServer as http } from 'node:http';
import { createServer as https } from 'node:https';
import { isIPv4 } from 'node:net';
import { argon2Sync, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { DatabaseSync, backup } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, unwatchFile, watchFile, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { anyDeskKey, companyKey, isCivilMinute, scheduleOrderError, shiftCivilDay } from './public/calendar-core.js';
import { connectionIdentity, createConnectionKey, startNetworkDiscovery } from './network-discovery.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const dir = resolve(process.env.ALLDEV_DATA || join(root, 'dados'));
mkdirSync(dir, { recursive: true });
const configPath = join(dir, 'servidor.json');
const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '')) : {};
const tls = config.pfx ? { pfx:readFileSync(resolve(dir,config.pfx)),passphrase:readFileSync(resolve(dir,config.pfxPasswordFile),'utf8').trim() } :
  config.cert && config.key ? { cert:readFileSync(resolve(dir,config.cert)),key:readFileSync(resolve(dir,config.key)) } : null;
const dbPath = join(dir, 'agenda.sqlite');
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
const query = (sql, ...args) => db.prepare(sql).all(...args);
const one = (sql, ...args) => db.prepare(sql).get(...args);
const run = (sql, ...args) => db.prepare(sql).run(...args);
const json = JSON.stringify;
const parse = JSON.parse;
function transaction(work) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
if (!one('PRAGMA user_version').user_version) transaction(() => {
  db.exec(readFileSync(join(root, 'schema.sql'), 'utf8'));
  db.exec('PRAGMA user_version=1');
  for (const [id, name, color, icon] of [
    ['service','Atendimento','#0066ff','headset'], ['meeting','Reunião','#7547ea','users'],
    ['return','Retorno ao cliente','#059669','repeat'], ['support','Suporte técnico','#ea790a','monitor'],
    ['training','Treinamento','#0891b2','book'], ['task','Tarefa interna','#d24487','check'],
    ['personal','Compromisso pessoal','#64748b','coffee'], ['other','Outros','#4f62ae','calendar']
  ]) run('INSERT INTO categories VALUES (?,?)', id, json({ name, color, icon }));
});
if (one('PRAGMA user_version').user_version === 1) transaction(() => {
  db.exec(`CREATE TABLE account_requests (
    id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    password TEXT NOT NULL, requested_at TEXT NOT NULL
  ); PRAGMA user_version=2;`);
});
if (one('PRAGMA user_version').user_version === 2) transaction(() => {
  db.exec(`CREATE TABLE request_attachments (
    id TEXT PRIMARY KEY, request TEXT NOT NULL REFERENCES activity_requests(id),
    name TEXT NOT NULL, content BLOB NOT NULL
  );
  CREATE INDEX request_attachment_request ON request_attachments(request);
  PRAGMA user_version=3;`);
});
const defaultStatuses = ['Agendado','Em andamento','Aguardando retorno','Aguardando transferência','Transferido','Concluído','Cancelado'];
const teamDelegation = 'Delegação geral';
const priorities = ['Baixa','Normal','Alta','Urgente'];
const clean = (v, max = 4000) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const now = () => new Date().toISOString();
const hid = (s) => createHash('sha256').update(s).digest('hex');
const user = (id) => {
  const row = one('SELECT id,username,data FROM users WHERE id=?', id);
  return row && { id: row.id, username: row.username, ...parse(row.data) };
};
const defaults = { start:'08:00', end:'18:00', saturdayEnd:'', lunchStart:'12:00', lunchEnd:'13:00', days:[1,2,3,4,5], duration:60, view:'Dia', theme:'Claro', presence:'Disponível', native:false, sounds:false, private:false };
const settings = (id) => ({ ...defaults, ...parse(one('SELECT data FROM user_settings WHERE user_id=?', id)?.data || '{}') });
const clients = new Map();
const registrationRates = new Map();
let stopping = false;
let connectionCode, discovery;
const terminal = (a) => ['Concluído','Cancelado'].includes(a.status);
function fail(status, message, data = {}) { throw Object.assign(new Error(message), { status, data }); }
function required(test, message) { if (!test) fail(400, message); }
function admin(u) { if (u.role !== 'admin') fail(403, 'Operação reservada a administradores.'); }
function secret(password, salt = randomBytes(16)) {
  const hash = argon2Sync('argon2id', { message: Buffer.from(password), nonce: salt, parallelism: 1, memory: 19456, passes: 2, tagLength: 32 });
  return salt.toString('hex') + ':' + hash.toString('hex');
}
function accountFields(data, editing = false) {
  const name = clean(data.name, 80), username = clean(data.username, 40).toLowerCase();
  const password = clean(data.password, 256);
  required(name && /^[a-z0-9._-]{3,40}$/.test(username), 'Informe um nome e um usuário válido.');
  required((editing && !password) || password.length >= 4, 'A senha precisa ter pelo menos 4 caracteres.');
  return { name,username,password };
}
function saveUser(data, id) {
  const current = id && user(id);
  if (id && !current) fail(404, 'Colaborador indisponível.');
  const { name,username,password }=accountFields({...data,username:data.username??current?.username},Boolean(id));
  if (id && (data.password || data.confirmPassword))
    required(data.password === data.confirmPassword,'As senhas não coincidem.');
  if (one('SELECT id FROM users WHERE username=? AND id<>?', username, id || '')) fail(409, 'Nome de usuário em uso.');
  const profile = { name, role: data.role === 'admin' ? 'admin' : 'member', active: data.active !== false, teamAccess:data.teamAccess !== false };
  if (current?.role === 'admin' && (!profile.active || profile.role !== 'admin')) {
    const other = query('SELECT data FROM users WHERE id<>?', id).some(row => { const u = parse(row.data); return u.role === 'admin' && u.active; });
    required(other, 'Mantenha pelo menos um administrador ativo.');
  }
  if (id) {
    run('UPDATE users SET username=?, data=? WHERE id=?', username, json(profile), id);
    if (password) run('UPDATE users SET password=? WHERE id=?', secret(password), id);
    if (password || !profile.active) run('DELETE FROM sessions WHERE user_id=?', id);
    return id;
  }
  const created = randomUUID();
  run('INSERT INTO users VALUES (?,?,?,?)', created, username, secret(password), json(profile));
  return created;
}
function registerAccount(data) {
  const {name,username,password}=accountFields(data);
  required(data.password===data.confirmPassword,'As senhas não coincidem.');
  if (!one('SELECT 1 FROM users LIMIT 1')) fail(409,'O administrador precisa configurar o servidor primeiro.');
  const hash=secret(password);
  return transaction(()=>{
    if (one('SELECT 1 FROM users WHERE username=?',username) || one('SELECT 1 FROM account_requests WHERE username=?',username)) return false;
    const id=randomUUID();
    run('INSERT INTO account_requests VALUES (?,?,?,?,?)',id,username,name,hash,now());
    for (const row of query('SELECT id,data FROM users')) {
      const profile=parse(row.data);
      if (profile.active && profile.role==='admin') notify(row.id,'Nova solicitação de conta: '+name,'account:'+id);
    }
    return true;
  });
}
function reviewAccount(d) {
  const request=one('SELECT * FROM account_requests WHERE id=?',clean(d.id,40));
  if (!request) fail(404,'Solicitação de conta indisponível.');
  required(['approve','decline'].includes(d.decision),'Selecione uma decisão válida.');
  if (d.decision==='approve') {
    if (one('SELECT 1 FROM users WHERE username=?',request.username)) fail(409,'Este usuário já foi cadastrado. Você pode recusar a solicitação.');
    const profile={name:request.name,role:'member',active:true,teamAccess:true};
    run('INSERT INTO users VALUES (?,?,?,?)',randomUUID(),request.username,request.password,json(profile));
  }
  run('DELETE FROM account_requests WHERE id=?',request.id);
  return true;
}
function auth(req) {
  const token = /(?:^|; )agenda=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
  if (!token) return;
  const session = one('SELECT user_id FROM sessions WHERE id=? AND expires>?', hid(token), Date.now());
  const u = session && user(session.user_id);
  if (u?.active) return u;
}
function decode(row) {
  return row && { ...parse(row.data), id:row.id, owner:row.owner, start:row.start, end:row.finish, version:row.version };
}
const get = (id) => decode(one('SELECT * FROM appointments WHERE id=?', id));
const members = (id) => query('SELECT user_id FROM appointment_participants WHERE appointment=?', id).map(x => x.user_id);
const participant = (id, who) => Boolean(one('SELECT 1 FROM appointment_participants WHERE appointment=? AND user_id=?', id, who));
function involved(a, who) {
  return a.owner === who || participant(a.id, who) ||
    Boolean(one("SELECT 1 FROM activity_requests r WHERE r.appointment=? AND (r.sender=? OR r.recipient=?) AND EXISTS (SELECT 1 FROM json_each(r.data,'$.decisions') WHERE json_extract(value,'$.answer')='accept')", a.id, who, who));
}
function own(u, id, version) {
  const a = get(id);
  if (!a || a.owner !== u.id) fail(403, 'Somente o responsável pode alterar o compromisso.');
  if (version !== undefined && a.version !== version) fail(409, 'O compromisso foi alterado. Confira a versão atual antes de tentar novamente.', { syncConflict:true });
  return a;
}
function log(u, id, message) { run('INSERT INTO activity_logs(appointment,actor,at,message) VALUES (?,?,?,?)', id, u.id, now(), message); }
function notify(id, message, dedupe = null) {
  run('INSERT OR IGNORE INTO notifications(user_id,at,message,dedupe) VALUES (?,?,?,?)', id, now(), message, dedupe);
}
function roomChanged() { for (const res of clients.keys()) res.write('event: change\ndata: {}\n\n'); }
function schedule(start, end) {
  start = start || '';
  end = end || '';
  if (!start && !end) return { start, end };
  required(isCivilMinute(start), 'Informe uma data e hora de início válidas.');
  if (end) {
    const dateOnly = typeof end === 'string' && end.length === 10;
    required(isCivilMinute(dateOnly?end+'T00:00':end),'Informe uma data e hora de término válidas.');
    const orderError=scheduleOrderError(start,end);
    required(!orderError,orderError);
  }
  return { start, end };
}
function conflicts(owner, { start, end, id }, confirmed) {
  if (!end || confirmed) return;
  const finish = end.length===10 ? end+'T24:00' : end;
  const collisions = query(`SELECT a.* FROM appointments a
    WHERE (a.owner=? OR EXISTS (SELECT 1 FROM appointment_participants p WHERE p.appointment=a.id AND p.user_id=?))
    AND a.id<>? AND a.start<? AND (CASE WHEN length(a.finish)=10 THEN a.finish || 'T24:00' ELSE a.finish END)>?`,
    owner, owner, id || '', finish, start).map(decode).filter(a => !terminal(a));
  if (collisions.length) fail(409, 'Sobreposição com ' + collisions.map(a => a.title).join(', ') + '.', { overlap:true });
}
function details(input, previous = {}) {
  const title = clean(input.title ?? previous.title, 180);
  const category = clean(input.category ?? previous.category, 80);
  required(title && one('SELECT id FROM categories WHERE id=?', category), 'Informe o título e um tipo válido.');
  const status = input.status ?? previous.status ?? 'Agendado';
  const priority = input.priority ?? previous.priority ?? 'Normal';
  const dateOnly = input.dateOnly ?? previous.dateOnly ?? '';
  const anydesk=clean(input.anydesk ?? previous.anydesk,80);
  required(appointmentStatuses().includes(status) && priorities.includes(priority), 'Status ou prioridade inválidos.');
  required(typeof dateOnly==='string' && (!dateOnly || isCivilMinute(dateOnly+'T00:00')),'Informe uma data válida.');
  return { title, category, status, priority, client:clean(input.client ?? previous.client, 180),
    anydesk,anydeskName:anydesk?clean(input.anydeskName ?? (anyDeskKey(anydesk)===anyDeskKey(previous.anydesk)?previous.anydeskName:''),80):'',
    description:clean(input.description ?? previous.description), notes:clean(input.notes ?? previous.notes),
    dateOnly,
    reminder:Math.max(0, Math.min(10080, Number(input.reminder ?? previous.reminder) || 0)),
    transferFrom:previous.transferFrom || '', created:previous.created || now() };
}
function persist(id, owner, time, data, version) {
  run('INSERT INTO appointments VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,start=excluded.start,finish=excluded.finish,version=excluded.version,data=excluded.data',
    id, owner, time.start, time.end, version, json(time.start&&data.dateOnly?{ ...data,dateOnly:'' }:data));
}
function saveCompanyCode(customerId,anydesk,name) {
  if (!anydesk) return;
  run(`INSERT INTO company_codes(customer_id,access_key,code,name) VALUES (?,?,?,coalesce(?,''))
    ON CONFLICT(customer_id,access_key) DO UPDATE SET name=coalesce(?,company_codes.name)`,
    customerId,anyDeskKey(anydesk),anydesk,name??null,name??null);
}
function registerActivityCustomer({client,anydesk,anydeskName}) {
  const name=clean(client,180), key=companyKey(name);
  if (!key) return;
  const customerId=one('SELECT customer_id FROM customer_names WHERE company_key=?',key)?.customer_id||
    saveCustomer({name});
  saveCompanyCode(customerId,clean(anydesk,80),clean(anydeskName,80)||undefined);
}
if (one('PRAGMA user_version').user_version===3) transaction(()=>{
  db.exec(`CREATE TABLE company_access (
    user_id TEXT NOT NULL REFERENCES users(id),
    company_key TEXT NOT NULL, access_key TEXT NOT NULL,
    company TEXT NOT NULL, code TEXT NOT NULL,
    PRIMARY KEY(user_id,company_key,access_key)
  );
  CREATE TABLE customers (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, contact TEXT NOT NULL,
    phone TEXT NOT NULL, email TEXT NOT NULL, version INTEGER NOT NULL
  );
  CREATE TABLE customer_names (
    company_key TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id)
  );
  CREATE INDEX customer_names_customer ON customer_names(customer_id)`);
  db.exec('PRAGMA user_version=4');
});
if (one('PRAGMA user_version').user_version===4) transaction(()=>{
  db.exec(`CREATE TABLE company_codes (
    customer_id TEXT NOT NULL REFERENCES customers(id),
    access_key TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(customer_id,access_key)
  )`);
  for (const row of query('SELECT company AS client,code AS anydesk FROM company_access ORDER BY rowid')) registerActivityCustomer(row);
  for (const row of query("SELECT data FROM appointments WHERE json_extract(data,'$.anydesk')<>''")) registerActivityCustomer(parse(row.data));
  for (const row of query("SELECT data FROM activity_requests WHERE json_extract(data,'$.draft.anydesk')<>''")) registerActivityCustomer(parse(row.data).draft);
  db.exec('DROP TABLE company_access; PRAGMA user_version=5');
});
if (one('PRAGMA user_version').user_version===5) transaction(()=>{
  if (!query('PRAGMA table_info(company_codes)').some(column=>column.name==='name')) {
    db.exec("ALTER TABLE company_codes ADD COLUMN name TEXT NOT NULL DEFAULT ''");
  }
  db.exec('PRAGMA user_version=6');
});
if (one('PRAGMA user_version').user_version===6) transaction(()=>{
  db.exec(`CREATE TABLE kanban_archives (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    appointment_id TEXT NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
    PRIMARY KEY(user_id,appointment_id)
  );
  CREATE INDEX kanban_archives_appointment ON kanban_archives(appointment_id);
  PRAGMA user_version=7`);
});
if (one('PRAGMA user_version').user_version===7) transaction(()=>{
  db.exec(`CREATE TABLE team_notices (
    id INTEGER PRIMARY KEY,
    author TEXT NOT NULL REFERENCES users(id),
    published_at TEXT NOT NULL,
    body TEXT NOT NULL
  ); PRAGMA user_version=8`);
});
function publishTeamNotice(u,d) {
  const message=clean(d.message,2001);
  required(message&&message.length<=2000,'Escreva um recado de até 2.000 caracteres.');
  return run('INSERT INTO team_notices(author,published_at,body) VALUES (?,?,?)',u.id,now(),message).lastInsertRowid;
}
function archiveCompletedKanban(userId) {
  return run(`INSERT OR IGNORE INTO kanban_archives(user_id,appointment_id)
    SELECT ?,a.id FROM appointments a WHERE json_extract(a.data,'$.status')='Concluído'
    AND (a.owner=? OR EXISTS (
      SELECT 1 FROM appointment_participants p WHERE p.appointment=a.id AND p.user_id=?
    ))`,userId,userId,userId).changes;
}
function saveCustomer(d) {
  const name=clean(d.name,180), key=companyKey(name);
  required(key,'Informe o nome do cliente ou empresa.');
  const previous=d.id?one('SELECT * FROM customers WHERE id=?',clean(d.id,36)):null;
  if (d.id&&!previous) fail(404,'Cliente indisponível.');
  if (previous&&Number(d.version)!==previous.version) fail(409,'O cadastro foi alterado. Reabra o cliente antes de salvar.');
  const id=previous?.id||randomUUID();
  const registered=one('SELECT customer_id FROM customer_names WHERE company_key=?',key);
  if (registered&&registered.customer_id!==id) fail(409,'Já existe um cliente com esse nome.');
  const contact=clean(d.contact,120), phone=clean(d.phone,60), email=clean(d.email,180);
  run('INSERT INTO customers VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,contact=excluded.contact,phone=excluded.phone,email=excluded.email,version=excluded.version',
    id,name,contact,phone,email,(previous?.version||0)+1);
  run('INSERT OR IGNORE INTO customer_names VALUES (?,?)',key,id);
  for (const code of clean(d.codes,8000).split(/\r?\n/)) {
    saveCompanyCode(id,clean(code,80));
  }
  if (Array.isArray(d.accessNames)) for (const entry of d.accessNames) {
    const code=clean(entry?.code,80);
    if (one('SELECT 1 FROM company_codes WHERE customer_id=? AND access_key=?',id,anyDeskKey(code))) {
      saveCompanyCode(id,code,clean(entry.name,80));
    }
  }
  saveCompanyCode(id,clean(d.newAccessCode,80),clean(d.newAccessName,80)||undefined);
  return id;
}
function attachments(id, files, pendingRequest=false) {
  if (!Array.isArray(files)) return [];
  required(files.length <= 6, 'Selecione até seis anexos por operação.');
  const added=[];
  for (const f of files) {
    required(clean(f.name, 180) && typeof f.content === 'string', 'Anexo inválido.');
    const bytes = Buffer.from(f.content, 'base64');
    required(bytes.length > 0 && bytes.length <= 5 * 1024 ** 2, 'Cada anexo deve ter até 5 MB.');
    const file={ id:randomUUID(),name:clean(f.name,180),size:bytes.length,preview:Boolean(imagePreviewType(bytes)) };
    const table=pendingRequest?'request_attachments':'attachments';
    run('INSERT INTO '+table+' VALUES (?,?,?,?)', file.id, id, file.name, bytes);
    added.push(file);
  }
  return added;
}
function imagePreviewType(content) {
  const header=Buffer.from(content.subarray(0,12));
  if (header.subarray(0,8).toString('hex')==='89504e470d0a1a0a') return 'image/png';
  if (header.subarray(0,3).toString('hex')==='ffd8ff') return 'image/jpeg';
  if (['GIF87a','GIF89a'].includes(header.toString('ascii',0,6))) return 'image/gif';
  if (header.toString('ascii',0,4)==='RIFF'&&header.toString('ascii',8,12)==='WEBP') return 'image/webp';
  if (header.toString('hex',0,2)==='424d') return 'image/bmp';
  return '';
}
function attachToRequest(request,files) {
  return attachments(request.appointment||request.id,files,!request.appointment);
}
function moveRequestAttachments(requestId,appointmentId) {
  run('INSERT INTO attachments SELECT id,?,name,content FROM request_attachments WHERE request=?',appointmentId,requestId);
  run('DELETE FROM request_attachments WHERE request=?',requestId);
}
function requestRecord(row) { return { ...parse(row.data), id:row.id, appointment:row.appointment, sender:row.sender, recipient:row.recipient, status:row.status }; }
function categoryStart(d) {
  const start = d.start || '', end = d.end || '';
  return schedule(start, end);
}
function create(u, input) {
  const id = input.id || randomUUID();
  required(/^[0-9a-f-]{36}$/i.test(id), 'Identificador inválido.');
  if (get(id)) fail(409, 'Identificador de compromisso já utilizado.', { syncConflict:true });
  const time = categoryStart(input), data = details(input);
  conflicts(u.id, { ...time, id }, input.confirm);
  persist(id, u.id, time, data, 1);
  registerActivityCustomer(data);
  attachments(id, input.files);
  log(u, id, 'Compromisso criado.');
  return id;
}
function send(u, d) {
  if (d.kind===teamDelegation) return publishTeamTask(u,d);
  required(['Atribuição','Transferência','Convite'].includes(d.kind), 'Tipo de solicitação inválido.');
  const recipient = user(d.recipient);
  required(recipient?.active && recipient.id !== u.id, 'Selecione outro colaborador ativo.');
  const isAssignment = d.kind === 'Atribuição';
  const a = isAssignment ? null : own(u, d.appointment, d.version);
  if (a && terminal(a)) fail(409, 'O compromisso já foi encerrado.');
  if (d.kind === 'Convite' && participant(a.id, recipient.id)) fail(409, 'O colaborador já participa deste compromisso.');
  if (a) {
    const duplicates = query("SELECT * FROM activity_requests WHERE appointment=? AND status IN ('Pendente','Horário sugerido')", a.id).map(requestRecord);
    if (duplicates.some(r => r.kind === d.kind && (d.kind === 'Transferência' || r.recipient === recipient.id))) fail(409, 'Já existe uma solicitação pendente.');
  }
  const time = a && d.kind === 'Convite' ? schedule(a.start,a.end) : categoryStart(d);
  const draft = isAssignment ? details(d) : null;
  if (d.kind === 'Transferência') required(clean(d.remaining), 'Informe o que ainda precisa ser feito.');
  const id = randomUUID();
  const record = { kind:d.kind, ...time, title:a?.title ?? draft.title, client:a?.client ?? draft.client, draft,
    note:clean(d.note), done:clean(d.done), remaining:clean(d.remaining), due:(a??draft).category==='task'?'':clean(d.due,10),
    priority:priorities.includes(d.priority) ? d.priority : a?.priority || 'Normal', created:now(), originalStatus:a?.status };
  run('INSERT INTO activity_requests VALUES (?,?,?,?,?,?)', id, a?.id || null, u.id, recipient.id, 'Pendente', json(record));
  if (draft) registerActivityCustomer(draft);
  if (d.files?.length) {
    record.files=attachToRequest({id,appointment:a?.id},d.files);
    run('UPDATE activity_requests SET data=? WHERE id=?',json(record),id);
  }
  if (d.kind === 'Transferência') {
    run('INSERT INTO transfers VALUES (?)', id);
    persist(a.id,a.owner,a,{ ...details({},a),status:'Aguardando transferência' },a.version+1);
  }
  if (a) {
    log(u,a.id,d.kind + ' solicitada para ' + recipient.name + '.' + [record.done,record.remaining,record.note].filter(Boolean).map(x => ' ' + x).join(''));
  }
  notify(recipient.id,d.kind + ' recebida de ' + u.name + ' · ' + record.title);
  return id;
}
function publishTeamTask(u,d) {
  admin(u);
  const draft=details(d);
  required(draft.category==='task','A delegação geral está disponível para tarefas internas.');
  required(!terminal(draft)&&!['Aguardando transferência','Transferido'].includes(draft.status),'Selecione um status aberto para a tarefa.');
  const time=categoryStart(d);
  const id=randomUUID();
  const record={kind:teamDelegation,...time,title:draft.title,client:draft.client,draft,
    priority:draft.priority,created:now()};
  run('INSERT INTO activity_requests VALUES (?,?,?,?,?,?)',id,null,u.id,null,'Pendente',json(record));
  registerActivityCustomer(draft);
  if (d.files?.length) {
    record.files=attachToRequest({id},d.files);
    run('UPDATE activity_requests SET data=? WHERE id=?',json(record),id);
  }
  const recipients=query("SELECT id FROM users WHERE id<>? AND json_extract(data,'$.active')=1",u.id);
  for (const {id:recipient} of recipients) {
    notify(recipient,u.name+' criou uma tarefa para a equipe · '+draft.title,'team-task:'+id);
  }
  return id;
}
function claimTeamTask(u,d) {
  const row=one('SELECT * FROM activity_requests WHERE id=?',d.id);
  if (!row) fail(404,'Tarefa indisponível.');
  const r=requestRecord(row);
  if (r.kind!==teamDelegation) fail(404,'Tarefa indisponível.');
  if (r.sender===u.id) fail(403,'A tarefa está disponível para os outros colaboradores.');
  if (r.recipient===u.id&&r.appointment) return r.appointment;
  if (r.status!=='Pendente'||r.recipient) fail(409,'Outro colaborador já assumiu esta tarefa.',{claimed:true});
  const time=schedule(r.start,r.end);
  conflicts(u.id,time,d.confirm);
  const id=randomUUID();
  const dateOnly=time.start?'':r.draft.dateOnly||
    new Intl.DateTimeFormat('sv-SE',{timeZone:config.timezone,dateStyle:'short'}).format(new Date());
  const draft={...r.draft,dateOnly};
  persist(id,u.id,time,draft,1);
  moveRequestAttachments(r.id,id);
  const decisions=[...(r.decisions||[]),{answer:'accept',actor:u.id,at:now()}];
  run('UPDATE activity_requests SET appointment=?, recipient=?, status=?, data=? WHERE id=?',
    id,u.id,'Aceita',json({...parse(row.data),draft,decisions}),r.id);
  log(u,id,'Tarefa disponibilizada por '+user(r.sender).name+' e assumida por '+u.name+'.');
  notify(r.sender,u.name+' assumiu a tarefa · '+r.title);
  return id;
}
function reply(u,d) {
  const row = one('SELECT * FROM activity_requests WHERE id=?',d.id);
  if (!row) fail(404,'Solicitação indisponível.');
  const r = requestRecord(row);
  if (r.kind===teamDelegation) fail(403,'Use a ação Assumir tarefa.');
  const needsSender = r.status === 'Horário sugerido';
  if (!['Pendente','Horário sugerido'].includes(r.status) || u.id !== (needsSender ? r.sender : r.recipient)) fail(403,'Esta solicitação não está disponível para resposta.');
  required(['accept','decline','propose'].includes(d.answer),'Resposta inválida.');
  const note = clean(d.note);
  const decision = { answer:d.answer, note, actor:u.id, at:now() };
  const next = { ...parse(row.data), decisions:[...(r.decisions || []), decision] };
  if (d.files?.length) next.files=[...(r.files||[]),...attachToRequest(r,d.files)];
  const a = r.appointment && get(r.appointment);
  let state = 'Recusada', id = r.appointment;
  if (d.answer === 'propose') {
    required(!needsSender,'Responda à sugestão com aceite ou recusa.');
    const time = schedule(d.start,d.end);
    required(time.start,'Informe o horário sugerido.');
    Object.assign(next,time);
    state = 'Horário sugerido';
  }
  if (d.answer === 'accept') {
    if (!user(r.recipient)?.active) fail(409,'O destinatário está inativo.');
    const time = Object.hasOwn(d,'start') ? schedule(d.start,d.end) : schedule(r.start,r.end);
    if (a && (a.owner !== r.sender || terminal(a))) fail(409,'O compromisso mudou e a solicitação não pode mais ser aceita.');
    if (a && r.kind === 'Convite' && !needsSender && (a.start !== r.start || a.end !== r.end)) fail(409,'O horário foi alterado. Peça ao responsável um novo convite.');
    conflicts(r.recipient,{ ...time,id },d.confirm);
    if (r.kind === 'Atribuição') {
      id = randomUUID();
      persist(id,r.recipient,time,r.draft,1);
      moveRequestAttachments(r.id,id);
      log(u,id,'Atividade atribuída por ' + user(r.sender).name + ' e aceita.' + (note ? ' ' + note : ''));
    } else if (r.kind === 'Transferência') {
      persist(id,r.recipient,time,{ ...details({},a), status:'Transferido', priority:r.priority, transferFrom:r.sender },a.version+1);
      log(u,id,'Transferência aceita. Responsável anterior: ' + user(r.sender).name + '.' + (note ? ' ' + note : ''));
      closeRequests(u,a,'Responsável alterado.',r.id);
    } else {
      if (needsSender) {
        for (const who of [a.owner,...members(id)]) conflicts(who,{ ...time,id },d.confirm);
        persist(id,a.owner,time,details({},a),a.version+1);
        for (const who of members(id)) notify(who,'Horário alterado · ' + a.title);
        closeRequests(u,a,'Horário alterado.',r.id,'Convite');
      }
      run('INSERT OR IGNORE INTO appointment_participants VALUES (?,?)',id,r.recipient);
      log(u,id,'Convite aceito por ' + user(r.recipient).name + '.' + (note ? ' ' + note : ''));
    }
    state = 'Aceita';
  } else if (d.answer === 'decline' && a) {
    if (r.kind === 'Transferência' && a.owner === r.sender && a.status === 'Aguardando transferência') {
      persist(a.id,a.owner,a,{ ...details({},a),status:r.originalStatus },a.version+1);
    }
    log(u,a.id,r.kind + ' recusada.' + (note ? ' ' + note : ''));
  } else if (d.answer === 'propose' && a) {
    log(u,a.id,'Novo horário sugerido: ' + next.start + '.' + (note ? ' ' + note : ''));
  }
  run('UPDATE activity_requests SET appointment=?, status=?, data=? WHERE id=?',id,state,json(next),r.id);
  notify(needsSender ? r.recipient : r.sender,r.kind + ' · ' + state + ' · ' + r.title);
  return id;
}
function closeRequests(u,a,reason,except = '',kind = '') {
  for (const row of query("SELECT * FROM activity_requests WHERE appointment=? AND id<>? AND status IN ('Pendente','Horário sugerido')",a.id,except)) {
    const r = requestRecord(row);
    if (kind && r.kind !== kind) continue;
    run("UPDATE activity_requests SET status='Finalizada' WHERE id=?",r.id);
    log(u,a.id,r.kind + ' encerrada. ' + reason);
    notify(r.recipient,r.kind + ' encerrada · ' + a.title);
  }
}
function requestNote(u,d) {
  const row=one('SELECT * FROM activity_requests WHERE id=? AND (sender=? OR recipient=?)',d.id,u.id,u.id);
  if (!row) fail(404,'Solicitação indisponível.');
  const r=requestRecord(row);
  const note=clean(d.note);
  required(note||d.files?.length,'Digite uma observação ou anexe um arquivo.');
  const files=attachToRequest(r,d.files);
  required(note||files.length,'Digite uma observação ou anexe um arquivo.');
  const data={ ...parse(row.data),files:[...(r.files||[]),...files],
    decisions:[...(r.decisions || []),{ answer:'note',note,actor:u.id,at:now() }] };
  run('UPDATE activity_requests SET data=? WHERE id=?',json(data),r.id);
  if (r.appointment) log(u,r.appointment,note?'Observação na solicitação: '+note:'Anexo adicionado à solicitação.');
  const other=r.sender===u.id?r.recipient:r.sender;
  if (other) notify(other,'Nova observação de '+u.name+' · '+r.title);
  return true;
}
function change(u,d) {
  required(Number.isInteger(d.version),'Versão do compromisso obrigatória.');
  const a = own(u,d.id,d.version);
  const data = details(d,a);
  const time = Object.hasOwn(d,'start') ? categoryStart(d) : schedule(a.start,a.end);
  const moved = time.start !== a.start || time.end !== a.end;
  if (!terminal(data) && (moved || terminal(a))) {
    for (const who of [u.id,...members(a.id)]) conflicts(who,{ ...time,id:a.id },d.confirm);
  }
  if (!terminal(data)) {
    const pending = one("SELECT 1 FROM transfers t JOIN activity_requests r ON r.id=t.request WHERE r.appointment=? AND r.status IN ('Pendente','Horário sugerido')",a.id);
    if (pending) required(data.status === a.status,'Responda à transferência pendente antes de alterar o status.');
    if (!pending) required(data.status !== 'Aguardando transferência' || a.status === data.status,'Use a ação Transferir atendimento.');
  }
  persist(a.id,u.id,time,data,a.version+1);
  if (a.status==='Concluído'&&data.status!=='Concluído') run('DELETE FROM kanban_archives WHERE appointment_id=?',a.id);
  if (data.client!==a.client||data.anydesk!==a.anydesk||data.anydeskName!==a.anydeskName) registerActivityCustomer(data);
  attachments(a.id,d.files);
  const changes = [];
  if (moved) changes.push('Horário alterado de ' + (a.start || 'sem horário') + ' para ' + (time.start || 'sem horário') + '.');
  if (data.status !== a.status) changes.push('Status: ' + a.status + ' → ' + data.status + '.');
  if (d.log) changes.push('Observação: ' + clean(d.log));
  log(u,a.id,changes.join(' ') || 'Informações atualizadas.');
  if (moved || data.title !== a.title || data.status !== a.status) {
    for (const who of members(a.id)) notify(who,'Compromisso atualizado · ' + data.title);
  }
  if (moved) closeRequests(u,a,'Horário alterado.','', 'Convite');
  if (terminal(data) && !terminal(a)) {
    closeRequests(u,a,'Compromisso encerrado.');
    for (const row of query("SELECT id,sender,recipient FROM activity_requests WHERE appointment=? AND status='Aceita'",a.id)) {
      run("UPDATE activity_requests SET status='Finalizada' WHERE id=?",row.id);
      for (const who of new Set([row.sender,row.recipient])) if (who !== u.id) notify(who,data.status + ' por ' + u.name + ' · ' + data.title,'final:' + a.id + ':' + (a.version+1));
    }
  }
  return a.id;
}
function state(u) {
  const statuses=appointmentStatuses();
  const seeTeam=u.role==='admin'||u.teamAccess!==false;
  const roster=query('SELECT id,username,data FROM users ORDER BY username').map(row=>{
    const {start,end,saturdayEnd,lunchStart,lunchEnd,days,duration,presence}=settings(row.id);
    return {id:row.id,username:row.username,...parse(row.data),presence,
      ...(seeTeam||row.id===u.id?{workHours:{start,end,saturdayEnd,lunchStart,lunchEnd,days,duration}}:{})};
  });
  const appointments = query('SELECT * FROM appointments ORDER BY start,id').map(decode).flatMap(a => {
    if (involved(a,u.id)) return [{ ...a, participants:members(a.id), writable:a.owner === u.id }];
    if ((!a.start && !a.dateOnly) || terminal(a) || !seeTeam) return [];
    const hidden = settings(a.owner).private || a.category === 'personal';
    return [{ id:a.id, owner:a.owner, start:a.start, end:a.end, dateOnly:a.dateOnly, title:hidden ? 'Ocupado' : a.title, category:hidden ? 'personal' : a.category, status:hidden ? '' : a.status, participants:members(a.id), restricted:true }];
  });
  const requests=query(`SELECT * FROM activity_requests WHERE sender=? OR recipient=?
    OR (recipient IS NULL AND status='Pendente' AND json_extract(data,'$.kind')=?)
    ORDER BY rowid DESC`,u.id,u.id,teamDelegation).map(row=>{
      const r=requestRecord(row);
      if (!['Recusada','Finalizada'].includes(r.status)) r.files=r.files?.map(file=>{
        if (Object.hasOwn(file,'preview')) return file;
        const table=r.appointment?'attachments':'request_attachments';
        const stored=one('SELECT substr(content,1,12) AS header FROM '+table+' WHERE id=? AND '+(r.appointment?'appointment':'request')+'=?',
          file.id,r.appointment||r.id);
        return {...file,preview:Boolean(stored&&imagePreviewType(stored.header))};
      });
      if (r.kind===teamDelegation&&!r.recipient&&r.sender!==u.id) {
        r.draft={...r.draft};
        delete r.draft.notes;
        delete r.draft.anydesk;
        delete r.draft.anydeskName;
      }
      return r;
    });
  return { me:u, settings:settings(u.id), users:roster.map(({ username, ...row }) => u.role === 'admin' ? { ...row,username } : row),
    accountRequests:u.role==='admin'?query('SELECT id,username,name,requested_at FROM account_requests ORDER BY requested_at'):[],
    categories:query('SELECT * FROM categories ORDER BY rowid').map(row => ({ id:row.id,...parse(row.data) })),
    appointments, requests,
    teamNotices:query('SELECT * FROM team_notices ORDER BY id DESC LIMIT 4'),
    kanbanArchived:query('SELECT appointment_id AS id FROM kanban_archives WHERE user_id=?',u.id).map(row=>row.id),
    customers:query('SELECT * FROM customers ORDER BY name COLLATE NOCASE').map(customer=>({
      ...customer,keys:query('SELECT company_key FROM customer_names WHERE customer_id=?',customer.id).map(row=>row.company_key),
    })),
    companyAccess:query(`SELECT c.name AS company,a.code,a.name FROM company_codes a
      JOIN customers c ON c.id=a.customer_id ORDER BY company COLLATE NOCASE,code COLLATE NOCASE`)
      .map(row=>({...row,companyKey:companyKey(row.company)})),
    notifications:query('SELECT id,at,message,seen,dedupe FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 100',u.id)
      .map(({dedupe,...notice})=>{
        const taskRequest=/^team-task:([0-9a-f-]{36})$/i.exec(dedupe||'')?.[1];
        return taskRequest?{...notice,taskRequest}:notice;
      }),
    history:query('SELECT * FROM activity_logs ORDER BY id DESC LIMIT 2000').filter(l => { const a = appointments.find(x => x.id === l.appointment); return a && !a.restricted; }).slice(0,300),
    statuses, taskStatuses:statuses, priorities };
}
const sys = (key) => one('SELECT value FROM system_settings WHERE key=?',key)?.value;
const setSys = (key,value) => run('INSERT INTO system_settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,value);
const customStatuses = () => parse(sys('taskStatuses') || '[]');
const appointmentStatuses = () => [...defaultStatuses.slice(0,-2), ...customStatuses(), ...defaultStatuses.slice(-2)];
const statusKey = name => name.normalize('NFKD').replace(/\p{Mark}/gu,'').toLocaleLowerCase('pt-BR');
function addAppointmentStatus(input) {
  const name=typeof input==='string'?input.normalize('NFKC').trim().replace(/\s+/g,' '):'';
  required(name.length>=2&&name.length<=48,'Informe um nome de coluna com 2 a 48 caracteres.');
  if (appointmentStatuses().some(status=>statusKey(status)===statusKey(name))) fail(409,'Já existe um status com esse nome.');
  setSys('taskStatuses',json([...customStatuses(),name]));
  return name;
}
function act(u,op) {
  const d = op.data || {};
  switch (op.type) {
    case 'create': return create(u,d);
    case 'recurrence': {
      const count = Number(d.count);
      required(Number.isInteger(count) && count >= 2 && count <= 24 && [1,7,14].includes(d.step),'Recorrência inválida.');
      const {start,end}=categoryStart(d);
      required(start,'Informe o horário da recorrência.');
      return Array.from({ length:count },(_,i) => {
        const days=i*d.step;
        const finish=end.length===10 ? shiftCivilDay(end+'T00:00',days).slice(0,10) : end && shiftCivilDay(end,days);
        return create(u,{ ...d,id:i ? undefined : d.id,start:shiftCivilDay(start,days),end:finish });
      });
    }
    case 'edit': return change(u,d);
    case 'publishTeamNotice': return publishTeamNotice(u,d);
    case 'archiveCompletedKanban': return archiveCompletedKanban(u.id);
    case 'customer': return saveCustomer(d);
    case 'taskStatus':
    case 'appointmentStatus': return addAppointmentStatus(d.name);
    case 'send': return send(u,d);
    case 'claimTask': return claimTeamTask(u,d);
    case 'reply': return reply(u,d);
    case 'requestNote': return requestNote(u,d);
    case 'seen':
      if (Object.hasOwn(d,'id')) {
        required(Number.isSafeInteger(d.id)&&d.id>0,'Notificação inválida.');
        run('UPDATE notifications SET seen=1 WHERE user_id=? AND id=?',u.id,d.id);
      } else run('UPDATE notifications SET seen=1 WHERE user_id=?',u.id);
      return true;
    case 'settings': {
      const p = { ...settings(u.id) };
      for (const k of ['start','end','lunchStart','lunchEnd']) if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(d[k])) p[k] = d[k];
      if (Object.hasOwn(d,'saturdayEnd')) {
        required(d.saturdayEnd===''||/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(d.saturdayEnd),'Informe um horário de saída válido para sábado.');
        p.saturdayEnd=d.saturdayEnd;
      }
      required(p.start < p.end && p.lunchStart <= p.lunchEnd,'Confira os horários da jornada.');
      required(!p.saturdayEnd||p.start<p.saturdayEnd,'A saída no sábado deve ser depois do início da jornada.');
      if (Number.isInteger(d.duration) && d.duration >= 5 && d.duration <= 480) p.duration = d.duration;
      if (Array.isArray(d.days) && d.days.every(x => Number.isInteger(x) && x >= 0 && x <= 6)) p.days = [...new Set(d.days)];
      for (const [k,values] of Object.entries({ view:['Dia','Semana','Mês','Lista'], theme:['Claro','Escuro'], presence:['Disponível','Ocupado','Ausente'] })) if (values.includes(d[k])) p[k] = d[k];
      for (const k of ['native','sounds','private']) if (typeof d[k] === 'boolean') p[k] = d[k];
      run('INSERT INTO user_settings VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data',u.id,json(p));
      return p;
    }
    case 'password': {
      const old = one('SELECT password FROM users WHERE id=?',u.id).password;
      const calculated = secret(clean(d.current,256),Buffer.from(old.split(':')[0],'hex'));
      required(timingSafeEqual(Buffer.from(old),Buffer.from(calculated)),'A senha atual está incorreta.');
      const next = clean(d.password,256);
      required(next.length >= 4,'A nova senha precisa ter pelo menos 4 caracteres.');
      required(d.password===d.confirmPassword,'As senhas não coincidem.');
      run('UPDATE users SET password=? WHERE id=?',secret(next),u.id);
      run('DELETE FROM sessions WHERE user_id=?',u.id);
      return true;
    }
    case 'user': admin(u); return saveUser(d,d.id);
    case 'reviewAccount': admin(u); return reviewAccount(d);
    case 'category': {
      admin(u);
      required(clean(d.name,60) && /^#[a-f0-9]{6}$/i.test(d.color),'Informe o nome e uma cor válida.');
      const id = d.id || randomUUID();
      const old = one('SELECT data FROM categories WHERE id=?',id);
      run('INSERT INTO categories VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',id,json({ name:clean(d.name,60),color:d.color,icon:old ? parse(old.data).icon : 'calendar' }));
      return id;
    }
    case 'backupSettings':
      admin(u);
      required(Number.isInteger(d.days) && d.days >= 1 && d.days <= 365,'Retenção inválida.');
      required(!d.directory || resolve(d.directory) === d.directory,'Informe o caminho absoluto no servidor.');
      setSys('backupDirectory',clean(d.directory,500)); setSys('backupDays',String(d.days)); return true;
    default: fail(400,'Operação desconhecida.');
  }
}
let backupInProgress;
function makeBackup() {
  if (backupInProgress) return backupInProgress;
  const folder = sys('backupDirectory') || join(dir,'backups');
  const name = 'agenda-' + now().replace(/[:.]/g,'-') + '-' + randomBytes(3).toString('hex') + '.sqlite';
  const path = join(folder,name);
  backupInProgress = (async () => {
    mkdirSync(folder,{recursive:true});
    await backup(db,path);
    for (const file of readdirSync(folder)) {
      const candidate = join(folder,file);
      if (file !== name && /^agenda-[\dTZ-]+[a-f0-9]+\.sqlite$/i.test(file) && Date.now() - statSync(candidate).mtimeMs > Number(sys('backupDays') || 30)*86400000) rmSync(candidate);
    }
    setSys('lastBackup',now().slice(0,10));
    return { path, name };
  })().finally(() => { backupInProgress = null; });
  return backupInProgress;
}
function remind() {
  const current = Date.now();
  const zone = config.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const formatter = new Intl.DateTimeFormat('sv-SE',{ timeZone:zone,dateStyle:'short', timeStyle:'medium',hourCycle:'h23' });
  const civil = Date.parse(formatter.format(new Date(current)).replace(' ','T')+'Z');
  let updated = false;
  for (const a of query("SELECT * FROM appointments WHERE start<>''").map(decode).filter(x => !terminal(x))) {
    const minutes = (Date.parse(a.start+'Z')-civil)/60000;
    let kind;
    if (a.reminder && minutes >= 0 && minutes <= a.reminder) kind = 'Próximo compromisso';
    if (a.category !== 'personal' && civil > Date.parse(a.end+'Z') && civil - Date.parse(a.end+'Z') < 14400000) kind = 'Atividade atrasada';
    if (kind) for (const id of [a.owner,...members(a.id)]) {
      const inserted = run('INSERT OR IGNORE INTO notifications(user_id,at,message,dedupe) VALUES (?,?,?,?)',id,now(),kind+' · '+a.title,kind+':'+a.id+':'+a.start);
      updated ||= Boolean(inserted.changes);
    }
  }
  if (updated) roomChanged();
}
const loop = setInterval(() => {
  for (const [res,req] of clients) { if (!auth(req)) res.end(); else res.write(': ping\n\n'); }
  run('DELETE FROM sessions WHERE expires<=?',Date.now());
  for (const [key,value] of registrationRates) if (value.until < Date.now()) registrationRates.delete(key);
  try { remind(); } catch (error) { console.error('Lembretes:',error.message); }
  if (config.autoBackup !== false && sys('lastBackup') !== now().slice(0,10)) makeBackup().catch(error => console.error('Backup:',error.message));
},30000);
loop.unref();
const mime = { html:'text/html; charset=utf-8', css:'text/css; charset=utf-8', js:'text/javascript; charset=utf-8', svg:'image/svg+xml', png:'image/png', webmanifest:'application/manifest+json' };
const assets = new Set(['index.html','style.css','app.js','calendar-core.js','icons.js','logo.svg','logo-branca.png','sw.js','manifest.webmanifest','app-icon.svg']);
const loopback = (ip) => ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(ip);
function out(res,body,status=200) { res.writeHead(status,{ 'Content-Type':'application/json; charset=utf-8' }); res.end(json(body)); }
async function body(req) {
  required(req.headers['content-type']?.split(';')[0] === 'application/json','Envie um corpo JSON.');
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 43 * 1024 ** 2) fail(413,'Arquivos muito grandes.');
    chunks.push(chunk);
  }
  try { const data = parse(Buffer.concat(chunks).toString()); required(data && !Array.isArray(data) && typeof data === 'object','Corpo inválido.'); return data; }
  catch { fail(400,'JSON inválido.'); }
}
function cookie(res,token,age) {
  res.setHeader('Set-Cookie','agenda='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(tls ? '; Secure' : ''));
}
const fake = secret(randomBytes(32).toString('hex'));
const serve = async(req,res) => {
  const url = new URL(req.url,'http://local');
  const path = url.pathname;
  const ip = req.socket.remoteAddress;
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader('Cache-Control','no-store');
  if (!['GET','POST'].includes(req.method)) fail(405,'Método não permitido.');
  if (req.method === 'POST' && (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== (tls?'https://':'http://')+req.headers.host))) fail(403,'Origem inválida.');
  if (path === '/api/health' && req.method === 'GET') return out(res,{ product:'Agenda Alldev',setup:!one('SELECT 1 FROM users LIMIT 1'), secure:Boolean(tls),connectionCode:loopback(ip)?connectionCode:undefined });
  if (path === '/api/setup' && req.method === 'POST') {
    if (!loopback(ip)) fail(403,'Crie o administrador no computador servidor.');
    const d = await body(req);
    transaction(() => {
      if (one('SELECT 1 FROM users LIMIT 1')) fail(409,'O servidor já foi configurado.');
      saveUser({ ...d,role:'admin',active:true });
    });
    return out(res,{ ok:true });
  }
  if (path === '/api/register' && req.method === 'POST') {
    const counter = registrationRates.get(ip) || { count:0,until:0 };
    if (counter.until < Date.now()) { counter.count=0; counter.until=Date.now()+60000; }
    if (++counter.count > 6) fail(429,'Aguarde um minuto para enviar outra solicitação de conta.');
    registrationRates.set(ip,counter);
    if (registerAccount(await body(req))) roomChanged();
    return out(res,{ ok:true },202);
  }
  if (path === '/api/login' && req.method === 'POST') {
    const d = await body(req);
    const row = one('SELECT * FROM users WHERE username=?',clean(d.username,40).toLowerCase());
    const stored = row?.password || fake;
    const calculated = secret(clean(d.password,256),Buffer.from(stored.split(':')[0],'hex'));
    if (!timingSafeEqual(Buffer.from(stored),Buffer.from(calculated)) || !row || !parse(row.data).active) {
      await delay(300);
      fail(401,'Usuário ou senha inválidos.');
    }
    const token = randomBytes(32).toString('hex');
    run('INSERT INTO sessions VALUES (?,?,?)',hid(token),row.id,Date.now()+7*86400000);
    cookie(res,token,604800);
    return out(res,{ ok:true });
  }
  if (path.startsWith('/api/')) {
    const u = auth(req);
    if (!u) fail(401,'Entre para continuar.');
    if (path === '/api/logout' && req.method === 'POST') {
      const token = /(?:^|; )agenda=([a-f0-9]{64})/.exec(req.headers.cookie)?.[1];
      run('DELETE FROM sessions WHERE id=?',hid(token));
      cookie(res,'',0); return out(res,{ ok:true });
    }
    if (path === '/api/state' && req.method === 'GET') {
      const localAdmin=u.role==='admin' && loopback(ip);
      return out(res,{ ...state(u),canShutdown:localAdmin,connectionCode:localAdmin?connectionCode:undefined });
    }
    if (path === '/api/team-notices' && req.method === 'GET') {
      return out(res,query('SELECT * FROM team_notices ORDER BY id DESC'));
    }
    if (path === '/api/shutdown' && req.method === 'POST') {
      admin(u);
      if (!loopback(ip)) fail(403,'Encerre a Agenda no computador servidor.');
      await body(req);
      out(res,{ ok:true });
      return shutdown();
    }
    if (path === '/api/events' && req.method === 'GET') {
      res.writeHead(200,{ 'Content-Type':'text/event-stream','Connection':'keep-alive','X-Accel-Buffering':'no' });
      res.write('event: ready\ndata: {}\n\n');
      clients.set(res,req);
      res.on('close',() => clients.delete(res));
      return;
    }
    if (path === '/api/operation' && req.method === 'POST') {
      const op = await body(req);
      required(typeof op.id === 'string' && /^[a-f0-9-]{36}$/i.test(op.id),'Operação sem identificador válido.');
      const result = transaction(() => {
        const done = one('SELECT result FROM operations WHERE actor=? AND id=?',u.id,op.id);
        if (done) return parse(done.result);
        const result = act(u,op);
        run('INSERT INTO operations VALUES (?,?,?)',u.id,op.id,json(result));
        return result;
      });
      roomChanged();
      return out(res,{ result });
    }
    if (path === '/api/backup' && req.method === 'POST') { admin(u); await body(req); return out(res,await makeBackup()); }
    if (path === '/api/system' && req.method === 'GET') {
      admin(u);
      return out(res,{ directory:sys('backupDirectory') || '',days:Number(sys('backupDays') || 30),last:sys('lastBackup'),host,port,tls:Boolean(tls),timezone:config.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone });
    }
    const detail = /^\/api\/appointment\/([a-f0-9-]+)$/.exec(path);
    if (detail && req.method === 'GET') {
      const a = get(detail[1]);
      if (!a || !involved(a,u.id)) fail(404,'Compromisso indisponível.');
      const files=query('SELECT id,name,length(content) AS size,substr(content,1,12) AS header FROM attachments WHERE appointment=?',a.id)
        .map(({header,...file})=>({...file,preview:Boolean(imagePreviewType(header))}));
      return out(res,{ logs:query('SELECT * FROM activity_logs WHERE appointment=? ORDER BY id DESC',a.id), files });
    }
    const attachment = /^\/api\/attachment\/([a-f0-9-]+)$/.exec(path);
    if (attachment && req.method === 'GET') {
      const file = one('SELECT * FROM attachments WHERE id=?',attachment[1]) ||
        one('SELECT * FROM request_attachments WHERE id=?',attachment[1]);
      if (!file) fail(404,'Anexo indisponível.');
      if (file.request) {
        const r=requestRecord(one('SELECT * FROM activity_requests WHERE id=?',file.request));
        const visibleToTeam=r.kind===teamDelegation&&!r.recipient&&r.status==='Pendente';
        if (!visibleToTeam&&r.sender!==u.id&&r.recipient!==u.id) fail(404,'Anexo indisponível.');
      } else {
        const shared = query("SELECT * FROM activity_requests WHERE appointment=? AND (sender=? OR recipient=?) AND status IN ('Pendente','Horário sugerido')",file.appointment,u.id,u.id)
          .map(requestRecord).some(r=>r.files?.some(f=>f.id===file.id));
        if (!shared && !involved(get(file.appointment),u.id)) fail(404,'Anexo indisponível.');
      }
      const preview=url.searchParams.get('preview')==='1';
      const type=preview?imagePreviewType(file.content):'application/octet-stream';
      if (!type) fail(415,'Este arquivo não tem prévia de imagem.');
      const name=encodeURIComponent(file.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
      res.writeHead(200,{ 'Content-Type':type,'Content-Disposition':(preview?'inline':'attachment')+"; filename*=UTF-8''"+name });
      return res.end(file.content);
    }
    fail(404,'Endpoint desconhecido.');
  }
  const name = path === '/' ? 'index.html' : path.slice(1);
  if (req.method !== 'GET' || !assets.has(name)) fail(404,'Página indisponível.');
  res.writeHead(200,{ 'Content-Type':mime[name.split('.').at(-1)] });
  res.end(readFileSync(join(root,'public',name)));
};
const host = process.env.ALLDEV_HOST || config.host || '127.0.0.1';
const port = Number(process.env.ALLDEV_PORT ?? config.port ?? 41777);
if (!tls && !loopback(host) && host !== 'localhost') throw new Error('Para acesso pela rede, configure um certificado no servidor.json.');
const handle = (req,res) => {
  if (stopping) return out(res,{ error:'O servidor da Agenda está encerrando.' },503);
  serve(req,res).catch(error => {
    if (!error.status) console.error(error);
    if (res.headersSent) return res.end();
    out(res,{ error:error.status ? error.message : 'Falha interna no servidor.', ...error.data },error.status || 500);
  });
};
const networkAddress = process.env.ALLDEV_HOST ? undefined : config.networkAddress;
if (networkAddress && (!tls || !isIPv4(networkAddress) || loopback(networkAddress))) throw new Error('A rede cabeada exige um IPv4 próprio e HTTPS.');
const hosts = networkAddress ? ['127.0.0.1',networkAddress] : [host];
const servers = hosts.map(() => tls ? https(tls,handle) : http(handle));
let releaseLocalControl;
function publishLocalControl() {
  const token = randomUUID();
  const metadata = join(dir,'server-control.json');
  const stopFile = join(dir,'stop-'+token+'.request');
  watchFile(stopFile,{ interval:400,persistent:false },current => {
    if (current.isFile()) void shutdown();
  });
  writeFileSync(metadata,json({ pid:process.pid, token }),{ mode:0o600 });
  releaseLocalControl = () => {
    unwatchFile(stopFile);
    rmSync(stopFile,{ force:true });
    if (existsSync(metadata) && parse(readFileSync(metadata,'utf8')).token===token) rmSync(metadata,{ force:true });
  };
}
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(loop);
  discovery?.close();
  for (const res of clients.keys()) res.end();
  try {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    await backupInProgress;
  } catch (error) {
    console.error('Encerramento:',error.message);
  } finally {
    try { db.close(); }
    finally {
      try { releaseLocalControl?.(); }
      catch (error) { console.error('Controle local:',error.message); }
    }
  }
}
process.on('SIGINT',shutdown);
process.on('SIGTERM',shutdown);
let listenersReady=0;
servers.forEach((server,index) => {
  const address=hosts[index];
  server.listen(port,address,()=>{
    if (++listenersReady===servers.length) {
      if (process.env.ALLDEV_LOCAL_CONTROL==='1') publishLocalControl();
      if (networkAddress) prepareDiscovery();
    }
    console.log('Agenda Alldev · '+(tls?'https':'http')+'://'+address+':'+server.address().port);
  });
});

function prepareDiscovery() {
  try {
    const id='lanConnectionPrivateKey';
    if (!sys(id)) run('INSERT OR IGNORE INTO system_settings VALUES (?,?)',id,createConnectionKey());
    const identity=connectionIdentity(sys(id));
    discovery=startNetworkDiscovery({
      identity,address:networkAddress,port:servers[1].address().port,
      certificate:readFileSync(join(dir,'agenda-publico.cer')),
      ready:()=>{
        connectionCode=identity.code;
        console.log('Código de conexão da Agenda Alldev: '+identity.code);
      },
      failed:error=>{
        connectionCode=undefined;
        discovery=undefined;
        console.error('Descoberta da Agenda:',error.message);
      },
    });
  } catch (error) {
    console.error('Descoberta da Agenda:',error.message);
  }
}
