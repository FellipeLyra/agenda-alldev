import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const browserPath=process.env.ALLDEV_CHROME || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(existsSync);
const require=createRequire(import.meta.url);
const { chromium }=require(process.env.ALLDEV_PLAYWRIGHT || 'playwright');
const root=fileURLToPath(new URL('..',import.meta.url));
const work=mkdtempSync(join(tmpdir(),'agenda-alldev-browser-'));
const errors=[];
const password='Agenda local teste browser 1';
let server,browser,page,origin;

async function start(port='0'){
  const dataDir=join(work,'data');mkdirSync(dataDir,{recursive:true});
  const proc=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,ALLDEV_HOST:'127.0.0.1',ALLDEV_DATA:dataDir,ALLDEV_PORT:String(port)},stdio:['ignore','pipe','pipe']});
  proc.stderr.on('data',d=>errors.push(String(d)));
  origin=await new Promise((resolve,reject)=>{
    proc.stdout.on('data',d=>{const url=String(d).match(/http:\/\/127\.0\.0\.1:\d+/);if(url)resolve(url[0]);});
    proc.once('exit',()=>reject(new Error(errors.join('\n'))));
  });
  return proc;
}
async function stop(proc){
  if(!proc||proc.exitCode!==null||proc.signalCode!==null)return;
  const exited=once(proc,'exit');proc.kill();await Promise.race([exited,delay(3000,undefined,{ref:false})]);
}
async function until(check,message,ms=18000){
  const end=Date.now()+ms;
  while(Date.now()<end){
    try{const value=await check();if(value)return value;}catch(error){if(error.message!=='Inspected target navigated or closed')throw error;}
    await delay(160);
  }
  const visible=await page?.locator('body').innerText({timeout:1000}).catch(()=>'');
  throw new Error([message,visible,...errors].filter(Boolean).join('\n'));
}
const evaluate=(expression)=>page.evaluate(expression);
const wait=(selector)=>until(()=>evaluate('Boolean(document.querySelector('+JSON.stringify(selector)+'))'),'Elemento ausente: '+selector);
const click=async selector=>{await wait(selector);await evaluate('document.querySelector('+JSON.stringify(selector)+').click()');};
function fill(values, formSelector='dialog form'){
  return evaluate('(()=>{const form=document.querySelector('+JSON.stringify(formSelector)+'); for(const [key,value] of Object.entries('+JSON.stringify(values)+'))form.elements[key].value=value;})()');
}
async function submit(selector='dialog form'){
  await wait(selector);
  const form=page.locator(selector);
  const invalid=await form.locator(':invalid').evaluateAll(nodes=>nodes.filter(el=>el.name).map(el=>el.name+': '+el.validationMessage));
  assert.deepEqual(invalid,[]);
  await form.locator('[type="submit"]').click();
}
const text=(selector)=>evaluate('document.querySelector('+JSON.stringify(selector)+')?.innerText');
async function call(path,data,cookie=''){
  const res=await fetch(origin+'/api/'+path,{headers:{...(data?{'content-type':'application/json'}:{}),...(cookie?{cookie}:{})},...(data?{method:'POST',body:JSON.stringify(data)}:{})});
  const body=await res.json();
  assert.equal(res.status,200,JSON.stringify(body));
  return {body,cookie:res.headers.get('set-cookie')?.split(';')[0]};
}

try{
  server=await start();
  browser=await chromium.launch({executablePath:browserPath,headless:true,timeout:15000});
  page=await browser.newPage({viewport:{width:1510,height:900},locale:'pt-BR',timezoneId:'America/Sao_Paulo'});
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin);
  await wait('[data-form="setup"]');
  await fill({ name:'Fellipe',username:'fellipe',password },'#auth-form');
  await submit('#auth-form');
  await wait('[data-action="new"]');
  console.log('✓ Assistente, autenticação e agenda inicial no navegador');

  const guest=await browser.newPage();
  try {
    await guest.goto(origin);
    await guest.getByRole('button',{name:'Criar conta',exact:true}).click();
    await guest.getByLabel('Seu nome').fill('Marta Navegador');
    await guest.getByLabel('Usuário').fill('marta.navegador');
    await guest.getByLabel('Senha',{exact:true}).fill(password);
    await guest.getByLabel('Confirmar senha').fill(password);
    await guest.getByRole('button',{name:'Solicitar acesso'}).click();
    await guest.getByRole('status').getByText('Solicitação recebida.',{exact:false}).waitFor();
    await click('[data-action="nav"][data-id="settings"]');
    await page.locator('.account-request').filter({hasText:'Marta Navegador'}).getByRole('button',{name:'Aprovar'}).click();
    await page.locator('.setting-row').filter({hasText:'Marta Navegador'}).click();
    assert.equal(await text('dialog .identity-current strong'),'marta.navegador');
    await page.getByLabel('Nova senha (opcional)').fill(password);
    await page.getByLabel('Confirmar senha').fill('Senha descartável diferente');
    await page.getByRole('button',{name:'Salvar',exact:true}).click();
    await page.getByText('As senhas não coincidem.',{exact:true}).waitFor();
    await click('dialog [data-action="close"]');
    await guest.getByLabel('Usuário').fill('marta.navegador');
    await guest.getByLabel('Senha',{exact:true}).fill(password);
    await guest.getByRole('button',{name:'Entrar',exact:true}).click();
    await guest.getByRole('button',{name:'Novo agendamento'}).waitFor();
    console.log('✓ Solicitação, aprovação, usuário cadastrado e confirmação de senha');
  } finally { await guest.close(); }
  await click('[data-action="nav"][data-id="agenda"]');

  const auth=await call('login',{username:'fellipe',password});
  const make=(type,data)=>call('operation',{id:randomUUID(),type,data},auth.cookie);
  const joao=(await make('user',{name:'João',username:'joao',password,role:'member'})).body.result;
  await click('[data-action="new"]');
  await fill({title:'Atendimento – Cliente A',client:'Cliente A',start:'2030-01-08T09:00',endTime:'10:00'});
  await submit();
  await until(()=>evaluate('!document.querySelector("dialog").open'),'O compromisso não foi salvo.');
  await click('[data-action="date"]');
  await fill({date:'2030-01-08'});
  await submit();
  await wait('.event-card');
  assert.match(await text('.event-open'),/Cliente A[\s\S]*09:00 – 10:00/);
  await click('.event-open');
  await wait('[data-action="transfer"]');
  await click('[data-action="transfer"]');
  await fill({remaining:'Confirmar a atualização com o cliente',done:'Configuração inicial feita'});
  await submit();
  await until(()=>evaluate('!document.querySelector("dialog").open'),'Solicitação de transferência não foi enviada.');
  const peer=await call('login',{username:'joao',password});
  const request=(await call('state',undefined,peer.cookie)).body.requests[0];
  assert.equal(request.recipient,joao);
  await call('operation',{id:randomUUID(),type:'reply',data:{id:request.id,answer:'accept'}},peer.cookie);
  await until(()=>evaluate('!document.querySelector(".event-card")'),'A transferência não atualizou a agenda do remetente.');
  console.log('✓ Criação, solicitação de transferência e atualização ao vivo');

  await click('[data-action="nav"][data-id="team"]');
  await wait('.event-card');
  assert.match(await text('.team-bar'),/Somente leitura/);
  await click('.event-open');
  await wait('#dialog-title');
  assert.match(await text('#dialog-title'),/Cliente A/);
  assert.equal(await evaluate('Boolean(document.querySelector("dialog [data-action=edit]"))'),false);
  await click('dialog [data-action="close"]');
  await click('[data-action="nav"][data-id="agenda"]');
  console.log('✓ Agenda de colega aparece no painel de equipe e é somente leitura');

  for (const [title,start,endDate,expected] of [
    ['Compromisso sem término','2030-01-08T12:00','',''],
    ['Compromisso com data de término','2030-01-09T12:00','2030-01-10','2030-01-10'],
  ]) {
    await click('[data-action="new"]');
    await fill({title,start,endDate});
    await submit();
    await until(()=>evaluate('!document.querySelector("dialog").open'),'Compromisso com término opcional não foi salvo.');
    const data=(await call('state',undefined,auth.cookie)).body;
    assert.equal(data.appointments.find(a=>a.title===title)?.end,expected);
  }
  await page.locator('.event-open').filter({hasText:'Compromisso sem término'}).click();
  await click('dialog [data-action="edit"]');
  assert.equal(await page.getByLabel('Data de término (opcional)').inputValue(),'');
  assert.equal(await page.getByLabel('Hora de término (opcional)').inputValue(),'');
  await click('dialog [data-action="close"]');
  console.log('✓ Agendamento sem término, com só a hora ou só a data');

  await until(()=>evaluate('Boolean(navigator.serviceWorker.controller)'),'Service worker não assumiu o controle.');
  const port=new URL(origin).port;
  await stop(server);
  server=null;
  await page.goto(origin+'/?offline=1');
  await until(()=>evaluate('document.querySelector("#network")?.innerText.includes("Offline")'),'A agenda em cache não abriu sem servidor.');
  await click('[data-action="new"]');
  await fill({title:'Compromisso offline',start:'2030-01-08T11:00'});
  await submit();
  await until(()=>evaluate('!document.querySelector("dialog").open'),'A alteração offline não entrou na fila.');
  await page.goto(origin+'/?offline=2');
  await until(()=>evaluate('document.querySelector("#network")?.innerText.includes("Offline") && Object.keys(localStorage).some(k=>k.startsWith("agenda-alldev:queue:") && localStorage[k].includes("Compromisso offline"))'),'A fila offline não sobreviveu à recarga.');
  server=await start(port);
  await until(async()=>{const data=(await call('state',undefined,auth.cookie)).body;return data.appointments.filter(a=>a.title==='Compromisso offline').length===1;},'Não houve sincronização automática após o retorno do servidor.',22000);
  console.log('✓ Cache e fila persistente sem servidor, com sincronização após reconexão');

  if(process.env.ALLDEV_SCREENSHOT){
    const day=new Date().toISOString().slice(0,10);
    for(const [title,start,end,category] of [['Atendimento – Cliente A','09:00','10:00','service'],['Reunião interna – Alinhamento de demandas','10:30','11:30','meeting'],['Almoço','12:00','13:00','personal'],['Continuidade – Cliente B','14:00','15:00','return'],['Atendimento – Cliente C','15:30','16:30','support']]){
      await make('create',{id:randomUUID(),title,start:day+'T'+start,end:day+'T'+end,category});
    }
    await click('[data-action="today"]');
    await until(()=>evaluate('document.querySelectorAll(".event-card").length>=5'),'Dados da captura não apareceram.');
    await page.screenshot({path:process.env.ALLDEV_SCREENSHOT});
  }
  await click('[data-action="nav"][data-id="settings"]');
  await click('[data-action="shutdown"]');
  await click('dialog .button-row [data-action="close"]');
  assert.equal((await call('health')).body.product,'Agenda Alldev');
  await click('[data-action="shutdown"]');
  const exited=once(server,'exit');
  await click('[data-action="confirm-shutdown"]');
  await until(async()=>await text('#dialog-title')==='Servidor encerrado','A confirmação de encerramento não apareceu.');
  assert.deepEqual(await exited,[0,null]);
  console.log('✓ O administrador pode cancelar ou confirmar o encerramento da Agenda');
  assert.deepEqual(errors.filter(e=>!e.includes('Failed to fetch')),[]);
} finally {
  await browser?.close();
  await stop(server);
  for(let i=0;i<5;i++){
    try{rmSync(work,{recursive:true,force:true});break;}
    catch(error){if(i===4)throw error;await delay(350);}
  }
}
