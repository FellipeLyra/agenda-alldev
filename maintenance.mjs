import { backup, DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , command, sourceArg, flag] = process.argv;
const root = fileURLToPath(new URL('.', import.meta.url));
const dir = resolve(process.env.ALLDEV_DATA || join(root,'dados'));
const target = join(dir,'agenda.sqlite');
if (command !== 'restore' || !sourceArg || flag !== '--servidor-parado') {
  console.error('Uso: node maintenance.mjs restore <arquivo.sqlite> --servidor-parado');
  process.exit(2);
}
const source = resolve(sourceArg);
const staging = join(dir,'agenda-restaurando.sqlite');
const previous = join(dir,'agenda-anterior-'+Date.now()+'.sqlite');
let old;
let checked;
try {
  if (source === target || source === staging || !existsSync(source)) throw new Error('Escolha um arquivo de backup existente.');
  const configPath=join(dir,'servidor.json');
  const config=existsSync(configPath)?JSON.parse(readFileSync(configPath,'utf8').replace(/^\uFEFF/,'')):{};
  const host=process.env.ALLDEV_HOST || config.host || '127.0.0.1';
  const port=Number(process.env.ALLDEV_PORT || config.port || 41777);
  const { createServer }=await import('node:net');
  const guard=createServer();
  await new Promise((res,rej)=>{guard.once('error',()=>rej(new Error('A porta do servidor está em uso. Encerre a Agenda Alldev antes de restaurar.')));guard.listen(port,host,res);});
  guard.unref();
  mkdirSync(dir,{recursive:true});
  if (existsSync(staging)) throw new Error('Existe uma restauração anterior em andamento ou interrompida.');
  checked=new DatabaseSync(source,{ readOnly:true });
  const version=checked.prepare('PRAGMA user_version').get().user_version;
  if (checked.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      ![1,2,3,4,5,6,7,8].includes(version) ||
      (version>=2 && !checked.prepare("SELECT 1 FROM sqlite_schema WHERE name='account_requests'").get()) ||
      (version>=3 && !checked.prepare("SELECT 1 FROM sqlite_schema WHERE name='request_attachments'").get()) ||
      (version>=4 && checked.prepare("SELECT count(*) AS total FROM sqlite_schema WHERE type='table' AND name IN ('customers','customer_names',?)")
        .get(version===4?'company_access':'company_codes').total!==3) ||
      (version>=6 && !checked.prepare('PRAGMA table_info(company_codes)').all().some(column=>column.name==='name')) ||
      (version>=7 && !checked.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='kanban_archives'").get()) ||
      (version>=8 && !checked.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='team_notices'").get()) ||
      !checked.prepare("SELECT 1 FROM sqlite_schema WHERE name='appointments'").get() ||
      !checked.prepare("SELECT 1 FROM sqlite_schema WHERE name='attachments'").get() ||
      checked.prepare('PRAGMA foreign_key_check').get()) throw new Error('O arquivo não é um backup íntegro desta versão da Agenda Alldev.');
  await backup(checked,staging);
  checked.close();checked=undefined;
  const restored = new DatabaseSync(staging);
  try { restored.exec('DELETE FROM sessions; PRAGMA journal_mode=DELETE'); }
  finally { restored.close(); }
  if (existsSync(target)) {
    old=new DatabaseSync(target);
    await backup(old,previous);
    old.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE');
    old.close();old=undefined;
  }
  renameSync(staging,target);
  console.log('Backup restaurado. Entre novamente após iniciar o servidor.');
  if (existsSync(previous)) console.log('Cópia pré-restauração: '+previous);
} catch (error) {
  console.error(error.message);
  old?.close();
  checked?.close();
  process.exitCode=1;
}
