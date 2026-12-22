import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root=fileURLToPath(new URL('..',import.meta.url));
const pass='Agendamento teste local 27';
const getId=randomUUID;
const at=(time)=>'2030-01-08T'+time;
const shape=(title,start='09:00',finish='10:00')=>({ id:getId(),title,start:at(start),end:at(finish),category:'service',status:'Agendado' });
async function launch(dir,port='0',localControl=false) {
  const instance=spawn(process.execPath,['server.mjs'],{ cwd:root,env:{ ...process.env,ALLDEV_DATA:dir,ALLDEV_HOST:'127.0.0.1',ALLDEV_PORT:String(port),ALLDEV_LOCAL_CONTROL:localControl?'1':'0' },stdio:['ignore','pipe','pipe'] });
  let stderr='';
  instance.stderr.on('data',data=>stderr+=data);
  const origin=await new Promise((resolve,reject)=>{
    instance.stdout.on('data',data=>{const match=String(data).match(/https?:\/\/127\.0\.0\.1:\d+/);if(match)resolve(match[0]);});
    instance.once('error',reject);
    instance.once('exit',()=>reject(new Error('Servidor encerrado: '+stderr)));
  });
  return { origin, exited:once(instance,'exit'), async stop(){ if(instance.exitCode!==null||instance.signalCode!==null)return;instance.kill();await once(instance,'exit'); } };
}
function client(origin) {
  let cookie='';
  const call=async(path,data)=>{
    const response=await fetch(origin+'/api/'+path,{ headers:{ ...cookie?{cookie}:{},...data?{'content-type':'application/json'}:{} },...data?{ method:'POST',body:JSON.stringify(data) }:{} });
    if(response.headers.has('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
    return { status:response.status, body:await response.json() };
  };
  const ok=async(path,data)=>{const r=await call(path,data);assert.equal(r.status,200,JSON.stringify(r.body));return r.body;};
  return {
    call,ok,
    async login(username){await ok('login',{username,password:pass});return (await ok('state')).me;},
    async action(type,data,id=getId()){return (await ok('operation',{ type,data,id })).result;},
    operation(type,data,id=getId()){return call('operation',{type,data,id});},
    async events(signal){return fetch(origin+'/api/events',{headers:{cookie},signal});},
    async attachment(id,preview=false){return fetch(origin+'/api/attachment/'+id+(preview?'?preview=1':''),{headers:{cookie}});}
  };
}
const appointment=(state,id)=>state.appointments.find(a=>a.id===id);

test('agenda local com duas sessões e persistência', { timeout:60000 },async t=>{
  const dir=mkdtempSync(join(tmpdir(),'agenda-alldev-test-'));
  let server=await launch(dir);
  t.after(async()=>{await server.stop();rmSync(dir,{recursive:true,force:true});});
  let fellipe=client(server.origin),joao=client(server.origin);
  let admin,member,transfer,original,invite,prepared,transferBefore,backupPath,attachmentId;

  await t.test('configuração inicial, sessões e permissões',async()=>{
    assert.equal((await fellipe.call('state')).status,401);
    await fellipe.ok('setup',{name:'Fellipe',username:'fellipe',password:pass});
    assert.equal((await fellipe.call('setup',{name:'Duplicado',username:'segunda',password:pass})).status,409);
    admin=await fellipe.login('fellipe');
    const id=await fellipe.action('user',{ name:'João',username:'joao',role:'member',password:pass });
    member=await joao.login('joao');
    assert.equal(member.id,id);
    assert.equal((await joao.operation('category',{name:'Admin apenas',color:'#0066ff'})).status,403);
    assert.equal((await joao.call('backup',{})).status,403);
    assert.equal((await joao.ok('state')).canShutdown,false);
    assert.equal((await joao.call('shutdown',{})).status,403);
  });

  await t.test('recados são compartilhados sem criar compromissos',async()=>{
    assert.equal((await client(server.origin).call('team-notices')).status,401);
    assert.equal((await joao.operation('publishTeamNotice',{message:'   '})).status,400);
    const key=getId();
    const input={message:'Materiais na recepção.\nRetirar com a equipe.'};
    const id=await joao.action('publishTeamNotice',input,key);
    assert.equal(await joao.action('publishTeamNotice',input,key),id);
    const shared=await fellipe.ok('state');
    assert.ok(!shared.appointments.some(item=>item.title===input.message));
    assert.equal(shared.teamNotices[0].body,input.message);
    assert.equal(shared.teamNotices[0].author,member.id);
    assert.equal((await fellipe.ok('team-notices')).filter(item=>item.id===id).length,1);
  });

  await t.test('criação de conta com aprovação e confirmação de senha',async()=>{
    const guest=client(server.origin);
    const request={name:'Marta Teste',username:'marta',password:pass,confirmPassword:pass,role:'admin'};
    assert.equal((await guest.call('register',{...request,confirmPassword:'diferente'})).status,400);
    assert.equal((await guest.call('register',request)).status,202);
    assert.equal((await guest.call('login',{username:'marta',password:pass})).status,401);
    assert.deepEqual((await joao.ok('state')).accountRequests,[]);
    const pending=(await fellipe.ok('state')).accountRequests.find(a=>a.username==='marta');
    assert.ok(pending);
    assert.equal(pending.password,undefined);
    assert.equal((await joao.operation('reviewAccount',{id:pending.id,decision:'approve'})).status,403);
    await fellipe.action('reviewAccount',{id:pending.id,decision:'approve'});
    const marta=await guest.login('marta');
    assert.equal(marta.role,'member');
    const changed='v2z4';
    assert.equal((await fellipe.operation('user',{id:marta.id,name:marta.name,role:'member',password:changed,confirmPassword:'errada'})).status,400);
    await fellipe.action('user',{id:marta.id,name:marta.name,role:'member',password:changed,confirmPassword:changed});
    assert.equal((await guest.call('login',{username:'marta',password:changed})).status,200);
    assert.equal((await guest.ok('state')).me.username,'marta');
    assert.equal((await guest.operation('password',{current:changed,password:'123',confirmPassword:'123'})).status,400);
    await guest.action('password',{current:changed,password:'w3x5',confirmPassword:'w3x5'});
    await guest.ok('login',{username:'marta',password:'w3x5'});
  });

  await t.test('tentativas incorretas não bloqueiam um login válido',async()=>{
    const guest=client(server.origin);
    const failed=await Promise.all(Array.from({length:13},()=>guest.call('login',{username:'joao',password:'senha errada'})));
    assert.ok(failed.every(r=>r.status===401));
    assert.equal((await guest.login('joao')).id,member.id);
  });

  await t.test('atividade com data e sem horário mantém a data ao editar',async()=>{
    const id=await fellipe.action('create',{id:getId(),title:'Atividade sem hora marcada',category:'task',dateOnly:'2030-01-08'});
    await fellipe.action('edit',{id,version:1,title:'Atividade revisada'});
    const a=appointment(await fellipe.ok('state'),id);
    assert.equal(a.dateOnly,'2030-01-08');
    assert.equal(a.start,'');
  });

  await t.test('prévia reconhece imagens pelo conteúdo e usa as permissões do anexo',async()=>{
    const png='iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNUyt3HwMDAxAAGAA8qAVHEnumcAAAAAElFTkSuQmCC';
    const id=await fellipe.action('create',{title:'Imagem nas observações',category:'task',files:[
      {name:'imagem-colada-1.png',content:png},
      {name:'sem-imagem.png',content:Buffer.from('<p>Arquivo de teste</p>').toString('base64')},
    ]});
    const {files}=await fellipe.ok('appointment/'+id);
    const image=files.find(file=>file.name==='imagem-colada-1.png');
    const disguised=files.find(file=>file.name==='sem-imagem.png');
    assert.equal(image.preview,true);
    assert.equal(disguised.preview,false);
    const preview=await fellipe.attachment(image.id,true);
    assert.equal(preview.headers.get('content-type'),'image/png');
    assert.match(preview.headers.get('content-disposition'),/^inline/);
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()),Buffer.from(png,'base64'));
    assert.match((await fellipe.attachment(image.id)).headers.get('content-disposition'),/^attachment/);
    assert.equal((await fellipe.attachment(disguised.id,true)).status,415);
    assert.equal((await joao.attachment(image.id,true)).status,404);
  });

  await t.test('delegação geral notifica a equipe e apenas uma pessoa assume a tarefa',async()=>{
    await fellipe.action('user',{name:'Rita',username:'rita',role:'admin',password:pass});
    const rita=client(server.origin);
    const secondAdmin=await rita.login('rita');
    const upload={name:'orientacoes.txt',content:Buffer.from('Instruções de teste').toString('base64')};
    const task={kind:'Delegação geral',category:'task',title:'Conferir os pedidos',description:'Validar as quantidades.',notes:'Detalhe interno.',anydesk:'loja-teste@ad',files:[upload]};
    assert.equal((await joao.operation('send',task)).status,403);
    const operationId=getId();
    const id=await fellipe.action('send',task,operationId);
    assert.equal(await fellipe.action('send',task,operationId),id);
    await fellipe.action('requestNote',{id,files:[{...upload,name:'adendo.txt'}]});
    assert.equal((await fellipe.operation('claimTask',{id})).status,403);
    for (const recipient of [joao,rita]) {
      const state=await recipient.ok('state');
      const entry=state.requests.find(r=>r.id===id);
      assert.equal(entry.recipient,null);
      assert.equal(entry.draft.description,'Validar as quantidades.');
      assert.equal(entry.draft.notes,undefined);
      assert.equal(entry.draft.anydesk,undefined);
      assert.deepEqual(entry.files.map(file=>file.name),['orientacoes.txt','adendo.txt']);
      assert.equal(await (await recipient.attachment(entry.files[0].id)).text(),'Instruções de teste');
      assert.equal(state.appointments.some(a=>a.title===task.title),false);
      const notices=state.notifications.filter(n=>n.taskRequest===id);
      assert.equal(notices.length,1);
      assert.equal(notices[0].message,'Fellipe criou uma tarefa para a equipe · Conferir os pedidos');
      await recipient.action('seen',{id:notices[0].id});
      assert.equal((await recipient.ok('state')).notifications.find(n=>n.id===notices[0].id).seen,1);
    }
    const results=await Promise.all([joao,rita].map(recipient=>recipient.operation('claimTask',{id})));
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    const winnerIndex=results.findIndex(r=>r.status===200);
    const winner=[joao,rita][winnerIndex], loser=[rita,joao][winnerIndex];
    const appointmentId=results[winnerIndex].body.result;
    const winnerId=[member.id,secondAdmin.id][winnerIndex];
    assert.equal(await winner.action('claimTask',{id}),appointmentId);
    const owned=appointment(await winner.ok('state'),appointmentId);
    assert.equal(owned.owner,winnerId);
    assert.equal(owned.start,'');
    assert.match(owned.dateOnly,/^\d{4}-\d{2}-\d{2}$/);
    assert.equal(owned.notes,'Detalhe interno.');
    assert.equal(owned.anydesk,'loja-teste@ad');
    const files=(await winner.ok('appointment/'+appointmentId)).files;
    assert.deepEqual(files.map(file=>file.name).sort(),['adendo.txt','orientacoes.txt']);
    assert.equal((await loser.attachment(files[0].id)).status,404);
    assert.equal((await loser.ok('state')).requests.some(r=>r.id===id),false);
    const creator=await fellipe.ok('state');
    assert.equal(creator.requests.find(r=>r.id===id).recipient,winnerId);
    assert.deepEqual(creator.requests.find(r=>r.id===id).decisions.map(decision=>decision.answer),['note','accept']);
    assert.equal(creator.appointments.filter(a=>a.title===task.title).length,1);
    assert.ok(creator.notifications.some(n=>n.message.includes('assumiu a tarefa · Conferir os pedidos')));
  });

  await t.test('anexos compartilhados antigos ganham prévia sem alterar o download',async()=>{
    const file={name:'imagem-colada.png',content:'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNUyt3HwMDAxAAGAA8qAVHEnumcAAAAAElFTkSuQmCC'};
    const id=await fellipe.action('send',{kind:'Atribuição',recipient:member.id,category:'task',title:'Atribuição com imagem',files:[file],due:'2030-01-08'});
    const db=new DatabaseSync(join(dir,'agenda.sqlite'));
    try {
      db.prepare("UPDATE activity_requests SET data=json_remove(data,'$.files[0].preview') WHERE id=?").run(id);
    } finally { db.close(); }
    const request=(await joao.ok('state')).requests.find(r=>r.id===id);
    assert.equal(request.due,'');
    const [image]=request.files;
    assert.equal(image.preview,true);
    assert.equal((await joao.attachment(image.id,true)).headers.get('content-type'),'image/png');
    assert.match((await joao.attachment(image.id)).headers.get('content-disposition'),/^attachment/);
    await joao.action('reply',{id,answer:'decline'});
  });

  await t.test('colunas do Kanban são status compartilhados entre todos os tipos de agendamento',async()=>{
    const first=await fellipe.action('taskStatus',{name:'  Em   revisão '});
    const second=await joao.action('appointmentStatus',{name:'Bloqueada'});
    assert.equal(first,'Em revisão');
    assert.equal(second,'Bloqueada');
    assert.equal((await joao.operation('taskStatus',{name:'em revisao'})).status,409);
    assert.equal((await joao.operation('taskStatus',{name:'concluido'})).status,409);
    const state=await fellipe.ok('state');
    assert.deepEqual(state.statuses.slice(-4),[first,second,'Concluído','Cancelado']);
    assert.deepEqual(state.taskStatuses,state.statuses);
    assert.ok((await joao.ok('state')).statuses.includes(first));
    const id=await fellipe.action('create',{title:'Revisar o cronograma',category:'task',status:first});
    assert.equal((await joao.operation('edit',{id,version:1,status:second})).status,403);
    await fellipe.action('edit',{id,version:1,status:second});
    assert.equal(appointment(await fellipe.ok('state'),id).status,second);
    const meeting=await fellipe.action('create',{title:'Reunião de teste',category:'meeting',status:first});
    await fellipe.action('edit',{id:meeting,version:1,status:second});
    assert.equal(appointment(await fellipe.ok('state'),meeting).status,second);
  });

  await t.test('término opcional é preservado na agenda, na recorrência e no aceite',async()=>{
    const start='2030-02-01T09:00';
    const data={title:'Compromisso com término opcional',category:'task',start};
    const id=await fellipe.action('create',data);
    const interval=await fellipe.action('create',{...data,start:'2030-02-01T08:00',end:'2030-02-01T10:00'});
    assert.equal(appointment(await fellipe.ok('state'),id).end,'');
    const earlier=await fellipe.operation('edit',{id,version:1,start,end:'2030-01-31'});
    assert.equal(earlier.status,400);
    assert.equal(earlier.body.error,'A data de término não pode ser anterior à data de início.');
    const sameTime=await fellipe.operation('edit',{id,version:1,start,end:start});
    assert.equal(sameTime.status,400);
    assert.equal(sameTime.body.error,'A hora de término deve ser posterior à hora de início.');
    assert.equal((await fellipe.operation('edit',{id,version:1,start,end:'2030-02-01'})).body.overlap,true);
    await fellipe.action('edit',{id:interval,version:1,status:'Cancelado'});
    await fellipe.action('edit',{id,version:1,start,end:'2030-02-01'});
    assert.equal((await fellipe.operation('create',{...data,start:'2030-02-01T23:00',end:'2030-02-02T00:00'})).body.overlap,true);
    await fellipe.action('edit',{id,version:2,start,end:''});
    const request=await fellipe.action('send',{kind:'Transferência',recipient:member.id,appointment:id,version:3,start,remaining:'Finalizar a tarefa'});
    await joao.action('reply',{id:request,answer:'accept'});
    assert.equal(appointment(await joao.ok('state'),id).end,'');
    for (const [end,expected] of [['',''],['2030-03-01','2030-03-08']]) {
      const ids=await fellipe.action('recurrence',{...data,start:'2030-03-01T09:00',end,step:7,count:2});
      assert.equal(appointment(await fellipe.ok('state'),ids[1]).end,expected);
    }
  });

  await t.test('separação das agendas, privacidade e conflito',async()=>{
    const a={ ...shape('Atendimento inicial'),client:'Cliente A',anydesk:'  123 456 789  ',description:'Contexto preservado',files:[{name:'contexto.txt',content:Buffer.from('registro interno').toString('base64')}] };
    original=await fellipe.action('create',a);
    const own=await joao.action('create',shape('Agenda do João'));
    const view=await joao.ok('state');
    assert.equal(appointment(view,own).owner,member.id);
    assert.equal(appointment(view,original).restricted,true);
    assert.equal(appointment(view,original).description,undefined);
    assert.equal(appointment(view,original).anydesk,undefined);
    assert.equal((await joao.call('appointment/'+original)).status,404);
    assert.equal((await joao.operation('edit',{id:original,version:1,title:'Edição alheia'})).status,403);
    assert.equal((await fellipe.operation('create',shape('Conflito','09:30','10:30'))).body.overlap,true);
    const detail=await fellipe.ok('appointment/'+original);
    attachmentId=detail.files[0].id;
    assert.equal((await joao.attachment(attachmentId)).status,404);
    assert.equal(await (await fellipe.attachment(attachmentId)).text(),'registro interno');
    await fellipe.action('settings',{private:true});
    assert.equal(appointment(await joao.ok('state'),original).title,'Ocupado');
    await fellipe.action('settings',{private:false});
  });

  await t.test('agendamentos cadastram a empresa e compartilham os códigos AnyDesk com todos',async()=>{
    const common={category:'task',title:'Acesso da loja',client:'Padaria Aurora'};
    const first=await fellipe.action('create',{...common,anydesk:'123 456 789',anydeskName:'Servidor'});
    await fellipe.action('create',{...common,client:'  PADARIA  AURORA ',anydesk:'123456789'});
    await fellipe.action('edit',{id:first,version:1,anydesk:'loja@ad'});
    const codes=state=>state.companyAccess.filter(entry=>entry.companyKey==='padaria aurora').map(entry=>entry.code).sort();
    assert.deepEqual(codes(await fellipe.ok('state')),['123 456 789','loja@ad']);
    assert.deepEqual(codes(await joao.ok('state')),['123 456 789','loja@ad']);
    const registered=(await joao.ok('state')).customers.find(item=>item.name==='Padaria Aurora');
    assert.ok(registered);
    assert.equal(registered.contact,'');
    assert.equal((await joao.ok('state')).companyAccess.find(entry=>entry.companyKey==='padaria aurora'&&entry.code==='123 456 789').name,'Servidor');
    await fellipe.action('create',{...common,client:'Cliente sem código'});
    assert.ok((await joao.ok('state')).customers.some(item=>item.name==='Cliente sem código'));
    const request=await fellipe.action('send',{...common,kind:'Atribuição',recipient:member.id,anydesk:'loja@ad'});
    await joao.action('reply',{id:request,answer:'accept'});
    assert.deepEqual(codes(await joao.ok('state')),['123 456 789','loja@ad']);
    const customer=await fellipe.action('customer',{id:registered.id,version:registered.version,name:registered.name,contact:'Ana',codes:'balcao@ad',
      accessNames:[{code:'123456789',name:'Servidor principal'}]});
    assert.equal((await joao.ok('state')).customers.find(item=>item.id===customer).contact,'Ana');
    assert.equal((await joao.operation('customer',{name:'PADARIA AURORA'})).status,409);
    await fellipe.action('customer',{id:customer,version:2,name:'Aurora Alimentos',contact:'Ana'});
    const renamed=await fellipe.ok('state');
    assert.equal(renamed.companyAccess.find(entry=>entry.companyKey==='aurora alimentos'&&entry.code==='123 456 789').name,'Servidor principal');
    assert.ok(renamed.customers.find(item=>item.id===customer).keys.includes('padaria aurora'));
    assert.deepEqual(renamed.companyAccess.filter(entry=>entry.companyKey==='aurora alimentos').map(entry=>entry.code).sort(),
      ['123 456 789','balcao@ad','loja@ad']);
    assert.deepEqual((await joao.ok('state')).companyAccess.filter(entry=>entry.companyKey==='aurora alimentos').map(entry=>entry.code).sort(),
      ['123 456 789','balcao@ad','loja@ad']);
    await fellipe.action('user',{name:'Consulta restrita',username:'restrita',password:pass,role:'member',teamAccess:false});
    const restricted=client(server.origin);
    await restricted.login('restrita');
    assert.ok((await restricted.ok('state')).companyAccess.some(entry=>entry.companyKey==='aurora alimentos'));
  });

  await t.test('atribuição com aceite e entrega em tempo real',async()=>{
    const abort=new AbortController();
    try {
      const events=await joao.events(abort.signal);
      const reader=events.body.getReader();
      assert.match(String(Buffer.from((await reader.read()).value)),/event: ready/);
      const id=await fellipe.action('send',{ ...shape('Atividade atribuída','11:00','12:00'),kind:'Atribuição',recipient:member.id });
      assert.match(String(Buffer.from((await reader.read()).value)),/event: change/);
      const created=await joao.action('reply',{id,answer:'accept'});
      const a=appointment(await joao.ok('state'),created);
      assert.equal(a.owner,member.id);
      assert.equal(appointment(await fellipe.ok('state'),created).writable,false);
    } finally {abort.abort();}
  });

  await t.test('transferência aceita com histórico, anexo e mesmo identificador',async()=>{
    await fellipe.action('edit',{id:original,version:1,status:'Em andamento',log:'Configuração inicial concluída'});
    transfer=await fellipe.action('send',{appointment:original,version:2,kind:'Transferência',recipient:member.id,done:'Etapa inicial pronta',remaining:'Etapa final',start:at('14:00'),end:at('15:00')});
    transferBefore=appointment(await fellipe.ok('state'),original);
    assert.equal(transferBefore.owner,admin.id);
    assert.equal(transferBefore.status,'Aguardando transferência');
    assert.equal(await joao.action('reply',{id:transfer,answer:'accept'}),original);
    const after=appointment(await joao.ok('state'),original);
    assert.equal(after.owner,member.id);
    assert.equal(after.client,'Cliente A');
    assert.equal(after.anydesk,'123 456 789');
    assert.equal(after.start,at('14:00'));
    assert.equal(after.description,'Contexto preservado');
    const trail=await joao.ok('appointment/'+original);
    assert.ok(trail.logs.some(l=>l.message.includes('Configuração inicial')));
    assert.ok(trail.logs.some(l=>l.message.includes('Transferência aceita')));
    assert.equal(trail.files[0].id,attachmentId);
    await joao.action('edit',{id:original,version:after.version,status:'Concluído'});
    assert.ok((await fellipe.ok('state')).notifications.some(n=>n.message.includes('Concluído por João')));
  });

  await t.test('recusa e proposta de horário mantêm o responsável até a confirmação',async()=>{
    const id=await fellipe.action('create',shape('Atendimento para recusa','15:00','16:00'));
    const request=await fellipe.action('send',{appointment:id,version:1,kind:'Transferência',recipient:member.id,remaining:'Revisar',start:at('15:00'),end:at('16:00')});
    await joao.action('reply',{id:request,answer:'propose',note:'Tenho disponibilidade às 16h',start:at('16:00'),end:at('17:00')});
    assert.equal(appointment(await fellipe.ok('state'),id).owner,admin.id);
    await fellipe.action('reply',{id:request,answer:'decline',note:'O cliente precisou manter o horário.'});
    const a=appointment(await fellipe.ok('state'),id);
    assert.equal(a.owner,admin.id);
    assert.equal(a.status,'Agendado');
    assert.equal(a.start,at('15:00'));
    await joao.action('requestNote',{id:request,note:'Confirmo a recusa da transferência.'});
    assert.equal((await joao.call('appointment/'+id)).status,404);
    assert.equal((await fellipe.ok('state')).requests.find(r=>r.id===request).decisions.at(-1).answer,'note');
  });

  await t.test('convite confirmado referencia uma reunião compartilhada',async()=>{
    invite=await fellipe.action('create',{...shape('Reunião conjunta','16:00','17:00'),category:'meeting'});
    const request=await fellipe.action('send',{appointment:invite,version:1,kind:'Convite',recipient:member.id});
    assert.equal(await joao.action('reply',{id:request,answer:'accept'}),invite);
    assert.ok(appointment(await fellipe.ok('state'),invite).participants.includes(member.id));
    assert.equal(appointment(await joao.ok('state'),invite).writable,false);
    assert.equal((await joao.operation('edit',{id:invite,version:1,status:'Concluído'})).status,403);
    await fellipe.action('edit',{id:invite,version:1,start:at('17:00'),end:at('18:00')});
    assert.ok((await joao.ok('state')).notifications.some(n=>n.message.includes('Compromisso atualizado')));
  });

  await t.test('limpar concluídos arquiva cartões apenas no Kanban de quem clicou',async()=>{
    const shared=await fellipe.action('create',{title:'Reunião compartilhada',category:'meeting',start:'2030-05-08T09:00'});
    const invitation=await fellipe.action('send',{kind:'Convite',appointment:shared,version:1,recipient:member.id});
    await joao.action('reply',{id:invitation,answer:'accept'});
    await fellipe.action('edit',{id:shared,version:1,status:'Concluído'});
    const stillOpen=await fellipe.action('create',{title:'Atividade em aberto',category:'task'});
    const unrelated=await joao.action('create',{title:'Conclusão do colega',category:'task',status:'Concluído'});
    assert.ok(await fellipe.action('archiveCompletedKanban',{})>=1);
    assert.equal(await fellipe.action('archiveCompletedKanban',{}),0);
    const board=await fellipe.ok('state');
    assert.ok(board.kanbanArchived.includes(shared));
    assert.ok(!board.kanbanArchived.includes(stillOpen));
    assert.ok(!board.kanbanArchived.includes(unrelated));
    assert.equal(appointment(board,shared).status,'Concluído');
    assert.ok((await fellipe.ok('appointment/'+shared)).logs.length>0);
    assert.ok(!(await joao.ok('state')).kanbanArchived.includes(shared));
    await fellipe.action('edit',{id:shared,version:2,status:'Agendado'});
    await fellipe.action('edit',{id:shared,version:3,status:'Concluído'});
    assert.ok(!(await fellipe.ok('state')).kanbanArchived.includes(shared));
  });

  await t.test('gravação idempotente, concorrência e recorrência atômica',async()=>{
    const op=getId();
    prepared=shape('Operação vinda do cache','13:00','13:30');
    assert.equal(await fellipe.action('create',prepared,op),prepared.id);
    assert.equal(await fellipe.action('create',prepared,op),prepared.id);
    assert.equal((await fellipe.ok('state')).appointments.filter(x=>x.id===prepared.id).length,1);
    const updates=await Promise.all(['A','B'].map(title=>fellipe.operation('edit',{id:prepared.id,version:1,title})));
    assert.deepEqual(updates.map(x=>x.status).sort(),[200,409]);
    assert.ok(updates.some(x=>x.body.syncConflict));
    const recurrence={...shape('Ocorrência recorrente','15:30','16:30'),count:3,step:7};
    assert.equal((await fellipe.operation('recurrence',recurrence)).body.overlap,true);
    assert.ok(!appointment(await fellipe.ok('state'),recurrence.id));
    const created=await fellipe.action('recurrence',{...recurrence,confirm:true});
    assert.equal(created.length,3);
  });

  await t.test('backup consistente, reinício e restauração com invalidação de sessão',async()=>{
    backupPath=(await fellipe.ok('backup',{})).path;
    const snapshot=new DatabaseSync(backupPath,{readOnly:true});
    assert.equal(snapshot.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(snapshot.prepare('SELECT name FROM attachments WHERE id=?').get(attachmentId).name,'contexto.txt');
    snapshot.close();
    const later=await fellipe.action('create',shape('Criado depois do backup','19:00','20:00'));
    const port=new URL(server.origin).port;
    await server.stop();
    server=await launch(dir,port);
    assert.ok(appointment(await fellipe.ok('state'),later));
    await server.stop();
    execFileSync(process.execPath,['maintenance.mjs','restore',backupPath,'--servidor-parado'],{cwd:root,env:{...process.env,ALLDEV_DATA:dir,ALLDEV_PORT:port}});
    server=await launch(dir,port);
    assert.equal((await fellipe.call('state')).status,401);
    await fellipe.login('fellipe');
    assert.equal(appointment(await fellipe.ok('state'),later),undefined);
    assert.ok(appointment(await fellipe.ok('state'),prepared.id));
  });

  await t.test('administrador local encerra o servidor sem perder os registros',async()=>{
    assert.equal((await fellipe.ok('state')).canShutdown,true);
    await joao.login('joao');
    const events=await joao.events();
    await fellipe.ok('shutdown',{});
    assert.match(await events.text(),/event: ready/);
    assert.deepEqual(await server.exited,[0,null]);
    const saved=new DatabaseSync(join(dir,'agenda.sqlite'),{readOnly:true});
    try { assert.ok(saved.prepare('SELECT 1 FROM appointments WHERE id=?').get(prepared.id)); }
    finally { saved.close(); }
  });

  await t.test('o instalador pode solicitar o encerramento pela instalação local',async()=>{
    server=await launch(dir,'0',true);
    const metadata=join(dir,'server-control.json');
    const control=JSON.parse(readFileSync(metadata,'utf8'));
    assert.match(control.token,/^[0-9a-f-]{36}$/);
    const signal=join(dir,'stop-'+control.token+'.request');
    writeFileSync(signal,'');
    assert.deepEqual(await server.exited,[0,null]);
    assert.equal(existsSync(metadata),false);
    assert.equal(existsSync(signal),false);
  });
});
