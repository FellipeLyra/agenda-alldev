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
    await click('[data-action="nav"][data-id="agenda"]');
    await page.getByRole('button',{name:'Novo recado',exact:true}).click();
    const note='Retirar os materiais com a equipe.';
    await page.getByRole('textbox',{name:'Recado',exact:true}).fill(note);
    await page.getByRole('button',{name:'Publicar recado',exact:true}).click();
    const notices=guest.getByRole('region',{name:'Recados'});
    await notices.getByRole('button',{name:new RegExp(note)}).click();
    await guest.getByRole('dialog').getByText(note,{exact:true}).waitFor();
    assert.equal(await notices.evaluate(panel=>panel.previousElementSibling.querySelector('h2').textContent),'Próximo compromisso');
    assert.equal(await guest.locator('.calendar-content').getByText(note,{exact:true}).count(),0);
    console.log('✓ Recados aparecem em tempo real abaixo de Próximo compromisso');
  } finally { await guest.close(); }
  await click('[data-action="nav"][data-id="agenda"]');

  const auth=await call('login',{username:'fellipe',password});
  const make=(type,data)=>call('operation',{id:randomUUID(),type,data},auth.cookie);
  const adminId=(await call('state',undefined,auth.cookie)).body.me.id;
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
    await fill({title,start,endDate,client:title==='Compromisso sem término'?'Empresa Horizonte':'',anydesk:title==='Compromisso sem término'?'123 456 789':''});
    await submit();
    await until(()=>evaluate('!document.querySelector("dialog").open'),'Compromisso com término opcional não foi salvo.');
    const data=(await call('state',undefined,auth.cookie)).body;
    assert.equal(data.appointments.find(a=>a.title===title)?.end,expected);
  }
  await click('[data-action="new"]');
  const startField=page.getByLabel('Início',{exact:true});
  const endDateField=page.getByLabel('Data de término (opcional)');
  const endTimeField=page.getByLabel('Hora de término (opcional)');
  await startField.fill('2030-01-09T12:00');
  assert.equal(await endDateField.getAttribute('min'),'2030-01-09');
  await endDateField.fill('2030-01-08');
  await page.getByText('A data de término não pode ser anterior à data de início.',{exact:true}).waitFor();
  assert.equal(await endDateField.evaluate(field=>field.validity.valid),false);
  await endDateField.fill('2030-01-09');
  assert.equal(await endDateField.evaluate(field=>field.validity.valid),true);
  await endTimeField.fill('11:59');
  await page.getByText('A hora de término deve ser posterior à hora de início.',{exact:true}).waitFor();
  assert.equal(await endTimeField.evaluate(field=>field.validity.valid),false);
  await endTimeField.fill('12:01');
  assert.equal(await endTimeField.evaluate(field=>field.validity.valid),true);
  await endDateField.fill('');
  await endTimeField.fill('');
  await click('dialog [data-action="close"]');
  const noEndCard=page.locator('.event-card').filter({hasText:'Compromisso sem término'});
  assert.ok((await noEndCard.boundingBox()).height>=32);
  const contextAction=noEndCard.getByRole('button',{name:'Ações do compromisso'});
  await contextAction.click();
  const contextBackdrop=page.locator('.event-menu-backdrop');
  await contextBackdrop.waitFor();
  assert.equal(await contextBackdrop.evaluate(el=>getComputedStyle(el).backdropFilter),'blur(12px)');
  await page.keyboard.press('Escape');
  await contextBackdrop.waitFor({state:'detached'});
  assert.equal(await contextAction.evaluate(el=>document.activeElement===el),true);
  await noEndCard.getByText('Empresa Horizonte',{exact:true}).waitFor();
  await noEndCard.getByText('AnyDesk 123 456 789',{exact:true}).waitFor();
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await noEndCard.getByRole('button',{name:'Copiar código AnyDesk 123 456 789'}).click();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'123 456 789');
  assert.equal(await page.locator('dialog').evaluate(dialog=>dialog.open),false);
  await click('[data-action="view"][data-id="Semana"]');
  await noEndCard.getByText('Empresa Horizonte',{exact:true}).waitFor();
  await click('[data-action="view"][data-id="Mês"]');
  await page.locator('.month-event').filter({hasText:'Compromisso sem término'}).getByText('Empresa Horizonte',{exact:true}).waitFor();
  await page.locator('.month-event').filter({hasText:'Compromisso sem término'}).getByText('AnyDesk 123 456 789',{exact:true}).waitFor();
  await click('[data-action="view"][data-id="Dia"]');
  await noEndCard.locator('.event-open').click();
  await page.getByRole('dialog').getByText('123 456 789',{exact:true}).waitFor();
  await click('dialog [data-action="edit"]');
  assert.equal(await page.getByLabel('Acesso AnyDesk (opcional)',{exact:true}).inputValue(),'123 456 789');
  assert.equal(await page.getByLabel('Data de término (opcional)').inputValue(),'');
  assert.equal(await page.getByLabel('Hora de término (opcional)').inputValue(),'');
  await click('dialog [data-action="close"]');
  console.log('✓ Agendamento sem término, com só a hora ou só a data');

  await make('create',{title:'Acesso filial',category:'task',client:'empresa horizonte',anydesk:'filial@ad'});
  await click('[data-action="new"]');
  await page.getByLabel('Cliente ou empresa').fill('EMPRESA HORIZONTE');
  const savedCodes=page.getByLabel('Códigos desta empresa');
  await savedCodes.getByRole('option',{name:'filial@ad'}).waitFor({state:'attached'});
  await savedCodes.selectOption('123 456 789');
  assert.equal(await page.getByLabel('Acesso AnyDesk (opcional)',{exact:true}).inputValue(),'123 456 789');
  await page.getByLabel('Cliente ou empresa').fill('Outra empresa');
  assert.equal(await page.getByLabel('Acesso AnyDesk (opcional)',{exact:true}).inputValue(),'');
  await click('dialog [data-action="close"]');
  console.log('✓ Um clique copia o AnyDesk e a empresa oferece os códigos já vinculados');

  await click('[data-action="nav"][data-id="customers"]');
  const autoCustomer=page.locator('.customer-row').filter({hasText:'Empresa Horizonte'});
  await autoCustomer.getByRole('button',{name:'Copiar código AnyDesk 123 456 789'}).waitFor();
  await page.getByRole('button',{name:'Novo cliente'}).click();
  await fill({name:'Mercado Aurora',contact:'Ana',phone:'(11) 5555-0100',email:'contato@example.com',codes:'caixa@ad\nretaguarda@ad'});
  await submit();
  const customer=page.locator('.customer-row').filter({hasText:'Mercado Aurora'});
  await customer.getByText('contato@example.com',{exact:false}).waitFor();
  await customer.getByRole('button',{name:'Copiar código AnyDesk retaguarda@ad'}).click();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'retaguarda@ad');
  await page.getByRole('searchbox',{name:'Buscar cliente'}).fill('não encontrado');
  await page.getByText('Nenhum cliente encontrado',{exact:true}).waitFor();
  await page.getByRole('searchbox',{name:'Buscar cliente'}).fill('Ana');
  await customer.getByRole('button',{name:'Editar Mercado Aurora'}).click();
  await fill({name:'Mercado Aurora Centro'});
  await page.getByLabel('Nome de caixa@ad',{exact:true}).fill('Caixa 1');
  await submit();
  await page.getByRole('heading',{name:'Mercado Aurora Centro'}).waitFor();
  const namedAccess=page.getByRole('button',{name:'Copiar código AnyDesk caixa@ad',exact:true});
  assert.match(await namedAccess.innerText(),/Caixa 1/);
  await namedAccess.click();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'caixa@ad');
  await click('[data-action="nav"][data-id="agenda"]');
  await click('[data-action="new"]');
  const company=page.getByRole('combobox',{name:'Cliente ou empresa'});
  const dropdown=page.getByRole('listbox',{name:'Empresas cadastradas'});
  assert.equal(await page.getByRole('dialog').evaluate(el=>getComputedStyle(el,'::backdrop').backdropFilter),'blur(12px)');
  await page.getByRole('button',{name:'Mostrar empresas'}).click();
  await dropdown.getByRole('option',{name:'Mercado Aurora Centro'}).waitFor();
  await company.press('Escape');
  await dropdown.waitFor({state:'hidden'});
  assert.equal(await page.getByRole('dialog').evaluate(el=>el.open),true);
  await company.fill('mercado aur');
  await company.press('ArrowDown');
  await company.press('Enter');
  assert.equal(await company.inputValue(),'Mercado Aurora Centro');
  await dropdown.waitFor({state:'hidden'});
  await page.getByLabel('Códigos desta empresa').selectOption('caixa@ad');
  assert.equal(await page.getByLabel('Acesso AnyDesk (opcional)',{exact:true}).inputValue(),'caixa@ad');
  assert.equal(await page.getByLabel('Nome do acesso AnyDesk (opcional)').inputValue(),'Caixa 1');
  await company.fill('Empresa nova para digitar');
  await dropdown.waitFor({state:'hidden'});
  assert.equal(await company.inputValue(),'Empresa nova para digitar');
  await click('dialog [data-action="close"]');
  console.log('✓ Cadastro, busca e edição de clientes, com códigos disponíveis na Agenda');

  const image={name:'imagem-colada.png',content:'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNUyt3HwMDAxAAGAA8qAVHEnumcAAAAAElFTkSuQmCC'};
  const delegated=(await make('send',{kind:'Delegação geral',category:'task',title:'Revisar imagem',files:[image]})).body.result;
  const coworker=await browser.newPage({timezoneId:'America/Sao_Paulo'});
  coworker.on('pageerror',error=>errors.push(error.message));
  try {
    await coworker.goto(origin+'/#tarefa='+delegated);
    await coworker.getByLabel('Usuário').fill('joao');
    await coworker.getByLabel('Senha',{exact:true}).fill(password);
    await coworker.getByRole('button',{name:'Entrar',exact:true}).click();
    const panel=coworker.getByRole('dialog');
    await panel.getByRole('heading',{name:/Revisar imagem/}).waitFor();
    const preview=panel.getByRole('img',{name:'imagem-colada.png'});
    await preview.waitFor();
    await preview.evaluate(img=>img.decode());
    assert.equal(await preview.evaluate(img=>img.naturalWidth),2);
    assert.match(await panel.getByRole('link',{name:'imagem-colada.png',exact:true}).last().getAttribute('href'),/^\/api\/attachment\/[a-f0-9-]+$/);
    await panel.getByRole('button',{name:'Fechar'}).click();
    await coworker.locator('[data-action="notifications"]').click();
    await panel.getByRole('button',{name:/Fellipe criou uma tarefa para a equipe · Revisar imagem/}).click();
    await panel.getByRole('button',{name:'Assumir tarefa'}).click();
    await until(async()=>Boolean((await call('state',undefined,peer.cookie)).body.appointments.find(a=>a.title==='Revisar imagem'&&a.owner===joao)),'A tarefa não entrou na agenda pelo clique na notificação.');
    console.log('✓ Notificação abre a tarefa, mostra a imagem e permite assumir nos detalhes');
    await coworker.locator('[data-action="nav"][data-id="customers"]').click();
    await coworker.locator('.customer-row').filter({hasText:'Empresa Horizonte'}).getByRole('button',{name:'Copiar código AnyDesk 123 456 789'}).waitFor();

    await make('settings',{days:[1,2,3,4,5,6],saturdayEnd:'16:00',lunchStart:'12:00',lunchEnd:'13:00'});
    await call('operation',{id:randomUUID(),type:'settings',data:{days:[1,2,3,4,5,6],saturdayEnd:'14:00',lunchStart:'11:00',lunchEnd:'12:00'}},peer.cookie);
    await make('create',{title:'Tarefa de sexta',client:'Empresa Horizonte',category:'task',dateOnly:'2030-01-11'});
    await make('create',{title:'Tarefa priorizada',category:'task',dateOnly:'2030-01-11',priority:'Urgente'});
    await make('create',{title:'Reunião de sexta',category:'meeting',start:'2030-01-11T10:00'});
    await make('create',{title:'Reunião concluída de sexta',category:'meeting',start:'2030-01-11T13:00',status:'Concluído'});
    await page.clock.setFixedTime(new Date('2030-01-12T12:00:00-03:00'));
    await click('[data-action="today"]');
    const pending=page.locator('.timeline-pending');
    const task=pending.getByRole('button',{name:'Tarefa de sexta, Empresa Horizonte, Agendado'});
    await task.waitFor();
    await task.getByText('Empresa Horizonte',{exact:true}).waitFor();
    await pending.getByRole('button',{name:'Tarefa priorizada, Urgente'}).waitFor();
    await pending.getByRole('button',{name:'Reunião de sexta, Urgente'}).waitFor();
    assert.equal(await pending.getByText('Reunião concluída de sexta').count(),0);
    assert.equal(await page.locator('.event-open').getByText('Reunião de sexta').count(),0);
    await task.click();
    assert.equal(await page.getByRole('dialog').getByText('Normal',{exact:true}).count(),1);
    await page.getByRole('dialog').getByRole('button',{name:'Concluir',exact:true}).click();
    await task.waitFor({state:'detached'});
    console.log('✓ Pendências reaparecem, preservando a prioridade das tarefas internas');

    await click('[data-action="nav"][data-id="team"]');
    await page.getByLabel('Colaborador',{exact:true}).selectOption('all');
    const ownColumn=page.locator('.day-column[aria-label="Minha agenda"]');
    const peerColumn=page.locator('.day-column[aria-label="João"]');
    await ownColumn.getByText('Almoço · 12:00–13:00').waitFor();
    await peerColumn.getByText('Almoço · 11:00–12:00').waitFor();
    await peerColumn.getByText('Fora da jornada · 14:00').waitFor();
    await click('[data-action="new"]');
    await page.locator('dialog select[name="owner"]').selectOption(joao);
    await fill({start:'2030-01-12T09:00'});
    await click('dialog [data-action="suggest"]');
    assert.equal(await page.locator('dialog input[name="start"]').inputValue(),'2030-01-12T12:00');
    await click('dialog [data-action="close"]');
    await click('[data-action="nav"][data-id="agenda"]');
    await page.clock.setFixedTime(new Date());
    console.log('✓ Cada coluna usa o almoço e a saída de sábado do próprio colaborador');
  } finally { await coworker.close(); }

  const archivedCard=(await make('create',{title:'Cartão concluído para limpar',category:'task',status:'Concluído',dateOnly:'2030-01-08'})).body.result;
  const openCard=(await make('create',{title:'Cartão ainda aberto',category:'task'})).body.result;
  await make('appointmentStatus',{name:'Revisão visual'});
  await click('[data-action="nav"][data-id="kanban"]');
  const completedColumn=page.locator('[data-kanban-status="Concluído"]');
  await completedColumn.getByText('Cartão concluído para limpar',{exact:true}).waitFor();
  const board=page.getByRole('region',{name:'Quadro de agendamentos'});
  const scheduledColumn=board.locator('[data-kanban-status="Agendado"]');
  const colorPicker=board.getByLabel('Alterar cor do indicador de Revisão visual');
  await colorPicker.fill('#a04084');
  await colorPicker.blur();
  assert.equal(await board.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 255, 255)');
  assert.equal(await scheduledColumn.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(247, 248, 250)');
  assert.equal(await scheduledColumn.evaluate(el=>getComputedStyle(el).borderColor),'rgb(229, 231, 235)');
  assert.equal(await scheduledColumn.locator('h2').evaluate(el=>getComputedStyle(el).color),'rgb(30, 41, 59)');
  assert.equal(await scheduledColumn.locator('.pill').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(233, 237, 242)');
  for (const [status,color] of [['Agendado','neutral'],['Em andamento','blue'],['Aguardando retorno','amber'],['Concluído','green']]) {
    assert.equal(await board.locator('[data-kanban-status="'+status+'"] .kanban-status-indicator').getAttribute('data-color'),color);
  }
  const target=board.locator('[data-kanban-status="Em andamento"]');
  const drag=await page.evaluateHandle(id=>{
    const data=new DataTransfer();
    data.setData('application/x-agenda-alldev-appointment',id);
    return data;
  },openCard);
  await target.dispatchEvent('dragover',{dataTransfer:drag});
  assert.match(await target.getAttribute('class'),/drop-ready/);
  await target.dispatchEvent('drop',{dataTransfer:drag});
  await drag.dispose();
  await target.getByText('Cartão ainda aberto',{exact:true}).waitFor();
  await make('settings',{theme:'Escuro'});
  await page.locator('html[data-theme="dark"]').waitFor();
  assert.notEqual(await scheduledColumn.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(247, 248, 250)');
  await make('settings',{theme:'Claro'});
  await page.locator('html[data-theme="light"]').waitFor();
  console.log('✓ Kanban neutro nos dois temas, com indicador configurável e arraste funcional');
  assert.equal(await page.getByRole('button',{name:'Limpar tudo',exact:true}).count(),1);
  await completedColumn.getByRole('button',{name:'Limpar tudo',exact:true}).click();
  await completedColumn.getByText('Nenhum agendamento',{exact:true}).waitFor();
  await target.getByText('Cartão ainda aberto',{exact:true}).waitFor();
  await page.reload();
  await click('[data-action="nav"][data-id="kanban"]');
  await completedColumn.getByText('Nenhum agendamento',{exact:true}).waitFor();
  assert.equal(await colorPicker.inputValue(),'#a04084');
  assert.equal((await call('state',undefined,auth.cookie)).body.appointments.find(a=>a.id===archivedCard).status,'Concluído');
  await click('[data-action="nav"][data-id="agenda"]');
  console.log('✓ Limpar tudo atua apenas na coluna Concluído e preserva os registros');

  await until(()=>evaluate('Boolean(navigator.serviceWorker.controller)'),'Service worker não assumiu o controle.');
  const port=new URL(origin).port;
  await stop(server);
  server=null;
  await page.goto(origin+'/?offline=1');
  await until(()=>evaluate('document.querySelector("#network")?.innerText.includes("Offline")'),'A agenda em cache não abriu sem servidor.');
  await click('[data-action="new"]');
  await fill({title:'Compromisso offline',start:'2030-01-08T11:00',owner:adminId});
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
