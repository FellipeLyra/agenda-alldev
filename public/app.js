import { icon } from './icons.js';
import { anyDeskKey, companyKey, minutesAvailable, scheduleOrderError } from './calendar-core.js';

const root = document.querySelector('#root');
const modal = document.querySelector('#dialog');
const toasts = document.querySelector('#toasts');
const navHint = document.createElement('div');
navHint.className='nav-hint';
navHint.setAttribute('aria-hidden','true');
document.body.append(navHint);
const storage = 'agenda-alldev:';
const kanbanDragType = 'application/x-agenda-alldev-appointment';
const imageExtensions = {'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif','image/bmp':'bmp'};
const teamDelegation = 'Delegação geral';
const teamOwner = 'team-delegation';
const teamTaskStatus = status => !['Concluído','Cancelado','Transferido','Aguardando transferência'].includes(status);
const everyCollaborator = 'all';
const local = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(storage+key)) ?? fallback; } catch { return fallback; } },
  set(key,value) { localStorage.setItem(storage+key,JSON.stringify(value)); },
  remove(key) { localStorage.removeItem(storage+key); },
};
const empty = { users:[], appointments:[], categories:[], requests:[], notifications:[], history:[], statuses:[], priorities:[], settings:{} };
let state = empty, net = 'Carregando', stream, polling, loginView = '', registrationSent = false, view = 'Dia', page = 'agenda';
let date = new Date(), mini = new Date(), team = '', compare = false, hideSide = false, inbox = 'Recebidas';
let filter = {}, customerSearch='', sidebarOpen = false, lastNotice, refreshing, syncing = false, activeMenu, menuAnchor, resize, clockDay;
const menuBackdrop=document.createElement('div');
menuBackdrop.className='event-menu-backdrop';
menuBackdrop.setAttribute('aria-hidden','true');
let queue = [], draftKey, modalMotion;
const compactSidebarViewport=matchMedia('(min-width:761px) and (max-width:1000px)');
let sidebarPreference=local.get('sidebar-compact',null);
const sidebarIsCompact = () => sidebarPreference ?? compactSidebarViewport.matches;
const sidebarSizeLabel = compact => compact?'Expandir barra lateral':'Recolher barra lateral';
const pages = [
  ['agenda','Minha Agenda','calendar','Organize seus atendimentos, reuniões e compromissos.'],
  ['team','Agenda da Equipe','users','Consulte a disponibilidade e os horários da equipe.'],
  ['inbox','Caixa de Entrada','inbox','Acompanhe solicitações, transferências e convites.'],
  ['kanban','Kanban','kanban','Organize seus agendamentos por status e mova os cartões entre as colunas.'],
  ['work','Atendimentos','headset','Gerencie seus atendimentos agendados e sem horário.'],
  ['customers','Clientes','users','Cadastre empresas, contatos e códigos do AnyDesk.'],
  ['history','Histórico','history','Consulte o registro de alterações e o andamento dos atendimentos.'],
  ['settings','Configurações','settings','Personalize sua agenda e administre o ambiente local.'],
];
const weekday = new Intl.DateTimeFormat('pt-BR',{ weekday:'short' });
const months = new Intl.DateTimeFormat('pt-BR',{ month:'long',year:'numeric' });
const dayMonth = new Intl.DateTimeFormat('pt-BR',{ day:'numeric',month:'short' });
const pretty = new Intl.DateTimeFormat('pt-BR',{ dateStyle:'short',timeStyle:'short' });
const cap = s => s ? s[0].toUpperCase()+s.slice(1) : '';
const pad = n => String(n).padStart(2,'0');
function civil(d) { return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate()); }
function clock(d) { return pad(d.getHours())+':'+pad(d.getMinutes()); }
function localTime(d) { return civil(d)+'T'+clock(d); }
function addDay(d,n) { return new Date(d.getFullYear(),d.getMonth(),d.getDate()+n,12); }
function monthAt(d,n=0) { return new Date(d.getFullYear(),d.getMonth()+n,1,12); }
function minute(s='') { const [h=0,m=0] = s.split(':').map(Number); return h*60+m; }
function hm(n) { return pad(Math.floor(n/60))+':'+pad(n%60); }
const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[c]);
const uid = () => crypto.randomUUID?.() || '10000000-1000-4000-8000-100000000000'.replace(/[018]/g,c=>(Number(c)^crypto.getRandomValues(new Uint8Array(1))[0]&15>>Number(c)/4).toString(16));
const checked = v => v ? ' checked' : '';
const selected = (v,x) => v === x ? ' selected' : '';
const person = id => state.users.find(u=>u.id===id)?.name || 'Colaborador';
const category = id => state.categories.find(c=>c.id===id) || { name:'Compromisso',color:'#64748b',icon:'calendar' };
const initials = name => name.trim().split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase();
const dateLabel = value => value ? pretty.format(new Date(value)) : 'Sem horário definido';
const finishLabel = a => a.end.length===10 ? a.end.split('-').reverse().join('/') :
  a.end.slice(0,10)===a.start.slice(0,10) ? a.end.slice(11) : dateLabel(a.end);
const appointmentDateLabel = a => a.start ? dateLabel(a.start) : a.dateOnly ? dayMonth.format(new Date(a.dateOnly+'T12:00'))+' · Sem horário' : dateLabel('');
const appointmentDate = a => a.start?.slice(0,10) || a.dateOnly || '';
const compactTime = a => a.start ? a.start.slice(11,16)+(a.end?' – '+finishLabel(a):'') : 'Sem horário';
function companyCodes(client) {
  const key=companyKey(client);
  const registered=(state.customers||[]).find(customer=>customer.keys.includes(key));
  const registeredKey=registered?companyKey(registered.name):key;
  return (state.companyAccess||[]).filter(entry=>entry.companyKey===registeredKey);
}
const accessLabel = (code,name) => name?name+' · '+code:code;
const anyDeskName = a => companyCodes(a.client).find(entry=>anyDeskKey(entry.code)===anyDeskKey(a.anydesk))?.name??a.anydeskName;
const anyDeskLabel = a => !a.restricted&&a.anydesk?'AnyDesk '+accessLabel(a.anydesk,anyDeskName(a)):'';
const anyDeskCopy = (a,label=anyDeskLabel(a)) => anyDeskLabel(a)?
  '<button type="button" class="anydesk-copy" data-action="copy-anydesk"'+idAttr(a.id)+' aria-label="'+esc('Copiar código AnyDesk '+a.anydesk)+
  '" title="'+esc('Copiar '+a.anydesk)+'">'+icon('copy',13)+'<span>'+esc(label)+'</span></button>':'';
const completed = a => a?.status==='Concluído';
const ended = a => a.status==='Cancelado'||completed(a);
const completionLabel = a => a.category==='task'?'Concluída':'Concluído';
const completionStatus = a => completionLabel(a)+(a.pending?' · sincronização pendente':'');
const completionBadge = a => '<span class="completion-badge" title="'+esc(completionStatus(a))+'">'+icon('check',14)+
  '<span>'+esc(completionLabel(a))+'</span>'+(a.pending?'<small class="completion-pending">Sincronização pendente</small>':'')+'</span>';
const urgentBadge = '<span class="urgent-badge">Urgente</span>';
function lastScheduledDay(a) {
  if (a.end?.endsWith('T00:00')) return civil(addDay(new Date(a.end),-1));
  return a.end?.slice(0,10)||appointmentDate(a);
}
function pendingDay(a) {
  if (ended(a)||a.restricted&&!a.status) return '';
  return lastScheduledDay(a)||(a.category==='task'&&a.created?civil(new Date(a.created)):'');
}
function carriedItems(list,d) {
  const day=civil(d), today=civil(new Date());
  return list.filter(a=>{
    const since=pendingDay(a);
    if (!since) return false;
    if (a.category==='task') return since<day||since===day&&!appointmentDate(a);
    return since<day&&day===today;
  });
}
const isUrgent = (a,d=new Date()) => {
  if (ended(a)) return false;
  if (a.priority==='Urgente') return true;
  const since=a.category!=='task'&&pendingDay(a);
  return Boolean(since&&since<civil(d));
};
const statusOptions = current => state.statuses
  .filter(status=>status!=='Aguardando transferência'||status===current);
const canChangeStatus = a => a?.writable&&a.status!=='Aguardando transferência';
const idAttr = id => ' data-id="'+esc(id)+'"';
const symbol = (name,size) => icon(name,size);
const iconButton = (action,i,label,extra='') => '<button class="icon-btn" type="button" data-action="'+action+'" title="'+esc(label)+'" aria-label="'+esc(label)+'" '+extra+'>'+icon(i,19)+'</button>';
const blank = (i,title,text='',button='') => '<div class="empty-state"><span>'+icon(i,24)+'</span><h3>'+esc(title)+'</h3>'+(text ? '<p>'+esc(text)+'</p>' : '')+button+'</div>';
const button = (action, label, i='',kind='secondary',extra='') => '<button class="'+kind+'" type="button" data-action="'+action+'" '+extra+'>'+(i?icon(i,18):'')+esc(label)+'</button>';
const options = (values,current) => values.map(value=>{
  const [id,label] = Array.isArray(value) ? value : [value,value];
  return '<option value="'+esc(id)+'"'+selected(current,id)+'>'+esc(label)+'</option>';
}).join('');
const people = (exclude='') => state.users.filter(u=>u.active && u.id!==exclude).map(u=>[u.id,u.name]);
const own = () => state.me?.id;
const wholeTeam = () => page==='team'&&team===everyCollaborator;
const teamDayView = () => wholeTeam()||(page==='team'&&compare&&team!==own());
function motionTiming() {
  if (matchMedia('(prefers-reduced-motion:reduce)').matches) return null;
  const style=getComputedStyle(document.documentElement);
  return {duration:parseFloat(style.getPropertyValue('--motion-duration')),easing:style.getPropertyValue('--motion-ease').trim()};
}
function enterContent(element,timing=motionTiming(),offset='translateY(8px)') {
  if (!element || !timing) return;
  return element.animate([{opacity:.72,transform:offset},{opacity:1,transform:'none'}],timing);
}
function moveSelection(selection,previous,timing) {
  if (!previous?.height) return;
  const target=selection.getBoundingClientRect();
  selection.animate([
    {transform:'translate('+(previous.left-target.left)+'px,'+(previous.top-target.top)+'px) scale('+
      (previous.width/target.width)+','+(previous.height/target.height)+')'},
    {transform:'none'},
  ],timing);
}
function tabButton(action,label,active) {
  return '<button type="button" data-action="'+action+'"'+idAttr(label)+' aria-pressed="'+active+'">'+
    (active?'<i class="tab-selection" aria-hidden="true"></i>':'')+label+'</button>';
}
function announce(message, kind='ok', action) {
  const toast = document.createElement('div');
  toast.className = 'toast '+kind;
  toast.innerHTML = icon(kind === 'error' ? 'warning' : 'check',18)+'<span>'+esc(message)+'</span>'+(action ? '<button type="button">'+esc(action.label)+'</button>' : '');
  if (action) toast.querySelector('button').addEventListener('click',()=>{ toast.remove(); action.run(); });
  toasts.append(toast);
  setTimeout(()=>toast.remove(),action?12000:5200);
}
function showCompletion(a,undo) {
  const message=a.category==='task'?'Tarefa concluída':'Compromisso concluído';
  announce(message+(a.pending?' neste dispositivo.':'.'),'completion',undo);
  const timing=motionTiming();
  if (!timing) return;
  const selector='[data-action="detail"][data-id="'+CSS.escape(a.id)+'"] .completion-badge';
  for (const badge of root.querySelectorAll(selector)) {
    badge.animate([{transform:'scale(.86)',opacity:.55},{transform:'scale(1.08)',offset:.58},{transform:'none',opacity:1}],timing);
  }
}
async function api(path, data, options={}) {
  let res;
  try {
    res = await fetch('/api/'+path,{ credentials:'same-origin',signal:AbortSignal.timeout(options.long ? 120000 : 8000),
      ...(data===undefined ? {} : { method:'POST',headers:{ 'Content-Type':'application/json' },body:JSON.stringify(data) }) });
  } catch (error) { throw Object.assign(new Error('Servidor local indisponível.'),{ offline:true,cause:error }); }
  const body = await res.json();
  if (!res.ok) throw Object.assign(new Error(body.error || 'Não foi possível concluir a operação.'),body,{ status:res.status });
  return body;
}
const saveQueue = () => local.set('queue:'+own(),queue);
function connect() {
  stream?.close();
  stream = new EventSource('/api/events');
  stream.addEventListener('ready',()=>refresh());
  stream.addEventListener('change',()=>refresh());
  stream.onerror = () => { if (own()) refresh(); };
  clearInterval(polling);
  polling = setInterval(() => { if (own()) refresh(); },10000);
}
function showNative(list) {
  if (lastNotice === undefined) {
    lastNotice = list[0]?.id || 0;
    return;
  }
  for (const n of [...list].reverse().filter(x=>x.id>lastNotice && !x.seen)) {
    const openTask=n.taskRequest?()=>void openNotifiedTask(n.taskRequest).catch(error=>announce(error.message,'error')):null;
    announce(n.message,'ok',openTask?{label:'Abrir tarefa',run:openTask}:undefined);
    if (state.settings.native && window.Notification?.permission === 'granted') {
      const options={body:n.message,icon:'/app-icon.svg',tag:'agenda-'+n.id,data:{taskRequest:n.taskRequest}};
      if (navigator.serviceWorker?.controller) navigator.serviceWorker.ready.then(r=>r.showNotification('Agenda Alldev',options)).catch(()=>{});
      else try {
        const notification=new Notification('Agenda Alldev',options);
        if (openTask) notification.onclick=()=>{window.focus();notification.close();openTask();};
      } catch {}
    }
    if (state.settings.sounds) try {
      const context = new AudioContext();
      const oscillator = context.createOscillator(), gain = context.createGain();
      oscillator.connect(gain).connect(context.destination);
      oscillator.frequency.value=660; gain.gain.value=0.065;
      oscillator.start(); oscillator.stop(context.currentTime+0.11);
      oscillator.onended=()=>context.close();
    } catch {}
  }
  lastNotice = Math.max(lastNotice,list[0]?.id || 0);
}
async function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async() => {
    const wasSignedIn=Boolean(own());
    try {
      const data = await api('state');
      const changedUser = own() !== data.me.id;
      if (changedUser) {
        page='agenda'; view=data.settings.view; team=data.me.id; customerSearch='';
        lastNotice=undefined; queue=local.get('queue:'+data.me.id,[]);
      }
      state = data; net = 'Conectado';
      try { local.set('state',state); } catch { /* The live view remains available when the local quota is exceeded. */ }
      showNative(state.notifications);
    } catch (error) {
      if (error.offline) {
        if (own() && net === 'Conectado') announce('Conexão com o servidor local interrompida.','error');
        net='Offline';
        if (!own()) {
          state=local.get('state',empty);
          if (!own()) loginView='connect';
          else { view=state.settings.view; team=own(); queue=local.get('queue:'+own(),[]); }
        }
      } else if (error.status === 401) {
        local.remove('state');
        stream?.close(); clearInterval(polling);
        state=empty; lastNotice=undefined; loginView='login'; net='Conectado';
      } else { announce(error.message,'error'); }
    }
    if (!resize && !document.querySelector('.event-card.dragging,.kanban-card.dragging') && !document.activeElement?.matches('#root form input, #root form select, #root form textarea, .kanban-status-indicator input')) {
      const target=own()?'.app-main > :is(.workspace,.page-surface)':'.auth-card';
      render(wasSignedIn!==Boolean(own())?target:undefined);
    }
  })();
  try { await refreshing; } finally { refreshing = null; }
  if (own() && net === 'Conectado' && queue.some(x=>!x.error && !queue.some(y=>y.error && y.target===x.target)) && !syncing) void flush();
}
async function flush() {
  syncing=true; renderConnection();
  try {
    for (const item of [...queue]) {
      if (item.error) continue;
      if (queue.some(x=>x.error && x.target===item.target)) continue;
      try {
        await api('operation',item.op);
        queue=queue.filter(x=>x.op.id!==item.op.id);
        saveQueue();
      } catch (error) {
        if (error.offline || error.status===401) break;
        item.error=error.message;
        item.overlap=Boolean(error.overlap);
        saveQueue();
      }
    }
    if (!queue.length) announce('Alterações sincronizadas.');
  } finally {
    syncing=false;
    await refresh();
    renderConnection();
  }
}
async function operation(type,data,{ offline=false,confirmable=false }={}) {
  const op={ id:uid(),type,data };
  function enqueue() {
    if (!offline || !['create','edit'].includes(type) || data.files?.length) throw new Error('Esta ação precisa de conexão com o servidor local.');
    const target = data.id;
    const item = { op,target,queuedAt:new Date().toISOString() };
    queue.push(item);
    try { saveQueue(); } catch { queue.pop(); throw new Error('Não há espaço para guardar a alteração neste computador.'); }
    announce('Alteração guardada para sincronização.');
    render();
    return target;
  }
  if (net==='Offline') return enqueue();
  try {
    const result=(await api('operation',op)).result;
    if (type!=='password') await refresh();
    return result;
  } catch (error) {
    if (error.offline) { net='Offline'; renderConnection(); return enqueue(); }
    if (error.overlap && confirmable && window.confirm(error.message+' Confirma a sobreposição?')) return operation(type,{ ...data,confirm:true },{ offline,confirmable:false });
    throw error;
  }
}
function appointments() {
  const map = new Map(state.appointments.map(a=>[a.id,a]));
  for (const item of queue.filter(x=>!x.error)) {
    const d = item.op.data, old = map.get(d.id);
    if (item.op.type === 'edit' && !old) continue;
    if (old && d.version !== old.version) continue;
    map.set(d.id,{ ...old,...d,id:d.id,owner:own(),created:old?.created||item.queuedAt,writable:true,pending:true,version:(old?.version || 0)+1 });
  }
  return [...map.values()];
}
function taskSet(owner,collection) {
  return collection.filter(a=>a.owner===owner || a.participants?.includes(owner));
}
const openDelegation = r => r.kind===teamDelegation&&!r.recipient&&r.status==='Pendente';
const canClaim = r => openDelegation(r)&&r.sender!==own();
const requestRecipient = r => openDelegation(r)?'Toda a equipe':person(r.recipient);
const requestStatus = r => openDelegation(r)?'Disponível':r.kind===teamDelegation&&r.status==='Aceita'?'Assumida':r.status;
const currentPending = () => state.requests.filter(r=>canClaim(r)||r.recipient===own()&&r.status==='Pendente'||r.sender===own()&&r.status==='Horário sugerido');
function renderConnection() {
  const node=document.querySelector('#network');
  if (!node) return;
  const label = syncing ? 'Sincronizando' : queue.some(x=>x.error) ? 'Conflito de sincronização' : net==='Offline' ? 'Offline' : queue.length ? 'Alterações pendentes' : 'Conectado';
  node.className = 'network '+(label==='Conectado'?'online':'degraded');
  node.title=label;
  node.setAttribute('aria-label',label);
  node.innerHTML = icon('network',16)+'<span>'+label+'</span>'+(label==='Conectado'?' <small>Rede local</small>':queue.length?' <small>'+queue.length+'</small>':'');
}
function navigation() {
  const u=state.me;
  const badges=currentPending().length;
  const waveDelay=-Math.round(performance.now());
  return '<aside id="sidebar" class="sidebar '+(sidebarOpen?'expanded':'')+'"><button class="brand" data-action="nav" data-id="agenda" aria-label="Agenda Alldev">'+
    '<span class="brand-icon">'+icon('calendar',27)+'</span><span><img alt="Alldev" src="/logo-branca.png"><small>Agenda</small></span></button>'+
    '<button class="sidebar-close" type="button" data-action="mobile" aria-label="Fechar menu">'+icon('close',18)+'</button>'+
    '<nav aria-label="Menu principal">'+pages.map(([id,label,i,description])=>{
      const count=id==='inbox'?badges:0;
      const accessibleLabel=label+(count?' ('+count+(count===1?' pendência)':' pendências)'):'');
      return '<button class="nav-link" type="button" data-action="nav"'+idAttr(id)+(page===id?' aria-current="page"':'')+
        ' aria-label="'+esc(accessibleLabel)+'" aria-describedby="nav-description-'+id+'">'+(page===id?'<i class="nav-selection" aria-hidden="true"></i>':'')+
        icon(i,20)+'<span>'+label+'</span>'+(count?'<b aria-hidden="true">'+count+'</b>':'')+
        '<span hidden id="nav-description-'+id+'">'+esc(description)+'</span></button>';
    }).join('')+'</nav>'+
    '<div class="sidebar-bottom" style="--wave-delay:'+waveDelay+'ms"><button class="profile" data-action="nav" data-id="settings" aria-label="Configurações de '+esc(u.name)+'"><span class="avatar">'+esc(initials(u.name))+'</span><span><strong>'+esc(u.name)+'</strong><small>'+(u.role==='admin'?'Administrador':'Colaborador')+'</small></span>'+icon('right',16)+'</button>'+
    '<button class="network" id="network" data-action="sync"></button><label class="presence"><span class="presence-dot" data-status="'+esc(state.settings.presence)+'"></span><select data-change="presence" aria-label="Disponibilidade">'+options(['Disponível','Ocupado','Ausente'],state.settings.presence)+'</select>'+icon('down',16)+'</label></div></aside>';
}
function header() {
  const now = new Date(), hr=now.getHours();
  const greet = hr<12?'Bom dia':hr<18?'Boa tarde':'Boa noite';
  const [,title,,description]=pages.find(([id])=>id===page)||pages[0];
  const compact=sidebarIsCompact();
  return '<header class="topbar">'+iconButton('mobile','menu','Menu principal','aria-controls="sidebar" aria-expanded="'+sidebarOpen+'"')+
    iconButton('sidebar-size','sidebar',sidebarSizeLabel(compact),'aria-controls="sidebar" aria-expanded="'+!compact+'"')+'<div class="welcome"><h1>'+
    esc(page==='agenda' ? greet+', '+state.me.name.split(' ')[0]+'!' : title)+(page==='agenda'?' <span class="wave" aria-hidden="true">👋</span>':'')+'</h1><p>'+esc(description)+'</p></div>'+
    '<div class="header-actions"><button class="search-box" data-action="search">'+icon('search',19)+'<span>Buscar atendimentos, clientes ou compromissos…</span><kbd>Ctrl K</kbd></button>'+
    (state.connectionCode&&net==='Conectado'?'<button class="secondary connection-code" data-action="connection-code" title="Código do servidor" aria-label="Código do servidor">'+icon('network',18)+'<span>'+esc(state.connectionCode.match(/.{1,4}/g).join(' '))+'</span></button>':'')+
    '<button class="icon-btn bell" data-action="notifications" aria-label="Notificações" title="Notificações">'+icon('bell',22)+(state.notifications.some(n=>!n.seen)?'<i></i>':'')+'</button>'+
    (page==='agenda'?iconButton('panel','panel',hideSide?'Mostrar painel':'Recolher painel','aria-pressed="'+!hideSide+'"'):'')+'</div></header>';
}
function dateTitle() {
  const today=civil(date)===civil(new Date());
  if (!teamDayView()&&view==='Mês') return cap(months.format(date));
  if (!teamDayView()&&view==='Semana') {
    const first=addDay(date,-(date.getDay()+6)%7);
    return dayMonth.format(first)+' – '+dayMonth.format(addDay(first,6));
  }
  return (today?'Hoje, ':'')+dayMonth.format(date)+' ('+weekday.format(date).replace('.','')+')';
}
function toolbar() {
  return '<div class="agenda-toolbar"><div class="date-tools">'+iconButton('previous','left','Período anterior')+
    '<button class="date-selector" data-action="date">'+icon('calendar',19)+'<span>'+esc(dateTitle())+'</span></button>'+iconButton('next','right','Próximo período')+
    button('today','Hoje')+'</div><div class="agenda-tools">'+(wholeTeam()?'':'<div class="segments" aria-label="Visualização">'+
      ['Dia','Semana','Mês','Lista'].map(mode=>tabButton('view',mode,view===mode)).join('')+'</div>')+
    button('new','Novo agendamento','plus','primary')+'</div></div>';
}
function dayEvents(list,d) {
  const day=civil(d), start=day+'T00:00',end=civil(addDay(d,1))+'T00:00';
  return list.filter(a=>a.start && a.start<end && (a.end ? a.end>start || a.end===day : a.start>=start))
    .sort((a,b)=>a.start.localeCompare(b.start)||a.end.localeCompare(b.end));
}
function segment(a,d) {
  const day=civil(d);
  const start=a.start.slice(0,10)<day?0:minute(a.start.slice(11));
  const end=!a.end ? start+1 : a.end.length===10||a.end.slice(0,10)>day ? 1440 : minute(a.end.slice(11));
  return { a, start, end };
}
function layouts(list,d,scale) {
  const result = dayEvents(list,d).map(a=>{
    const item=segment(a,d);
    const duration=a.end?item.end-item.start:15;
    const height=Math.max(anyDeskLabel(a)?60:a.end?25:36,duration*scale+(a.end?0:4));
    return {...item,height,visualEnd:item.start+(height-4)/scale};
  });
  let active = [], group = [], end = -1, count=1;
  function finish() { for (const item of group) item.count=count; group=[]; count=1; }
  for (const item of result) {
    if (item.start>=end) { finish(); active=[]; end=-1; }
    active=active.filter(n=>n.visualEnd>item.start);
    item.col=0;
    while (active.some(n=>n.col===item.col)) item.col++;
    count=Math.max(count,item.col+1);
    end=Math.max(end,item.visualEnd);
    group.push(item); active.push(item);
  }
  finish();
  return result;
}
function eventCard(item,d,first,scale,compact,isReadOnly) {
  const { a,start,height,col,count } = item, c=category(a.category);
  const editable=a.writable && !ended(a) && !isReadOnly;
  const done=completed(a);
  const showStatus=a.category==='task'||Boolean(a.status&&a.status!=='Agendado');
  const badge=done ? completionStatus(a) : showStatus ? a.status :
    a.pending ? 'Pendente' : a.transferFrom ? 'Transferência' : a.participants?.length ? a.participants.length+1+' participantes' : a.status;
  const client=a.restricted?'':a.client;
  const anydesk=anyDeskLabel(a);
  const time=compactTime(a);
  const style='--event:'+esc(c.color)+';--top:'+((start-first)*scale)+'px;--height:'+height+'px;--col:'+col+';--count:'+count;
  return '<div class="event-card '+(compact?'compact ':'')+(height<46?'short ':'')+(done?'completed':ended(a)?'ended':'')+'" style="'+style+'"'+idAttr(a.id)+' data-when="'+civil(d)+'"'+(editable&&a.end.length!==10?' draggable="true"':'')+'>'+
    '<div class="event-content"><button class="event-open" data-action="detail"'+idAttr(a.id)+' aria-label="'+esc([a.title,client,anydesk,time,badge].filter(Boolean).join(', '))+'">'+
    '<span class="event-icon">'+icon(a.transferFrom?'repeat':c.icon,22)+'</span><span class="event-text'+(client?' with-company':'')+'"><strong>'+esc(a.title)+'</strong>'+
    '<small><span class="event-time">'+esc(time)+(client?' · ':compact?'':' · '+esc(c.name))+'</span>'+
    (client?'<span class="event-company" title="'+esc(client)+'">'+esc(client)+'</span>':'')+'</small></span>'+
    (done?completionBadge(a):badge&&(!compact||showStatus)?
      '<span class="event-badge'+(showStatus?' appointment-status-badge':'')+'" title="'+esc(badge)+'">'+esc(badge)+'</span>':'')+'</button>'+anyDeskCopy(a)+'</div>'+
    (editable?iconButton('event-menu','more','Ações do compromisso',idAttr(a.id))+
      (a.end.length===16?'<button class="resize" type="button" data-resize="'+esc(a.id)+'" aria-label="Redimensionar duração. Use as setas para ajustar 15 minutos."></button>':''):'')+'</div>';
}
const availabilityFor = owner => owner===own()?state.settings:state.users.find(u=>u.id===owner)?.workHours;
function shiftFor(p,d) {
  if (!p?.days?.includes(d.getDay())) return null;
  const start=minute(p.start), end=minute(d.getDay()===6&&p.saturdayEnd?p.saturdayEnd:p.end);
  const lunchStart=Math.max(start,minute(p.lunchStart)), lunchEnd=Math.min(end,minute(p.lunchEnd));
  return {start,end,lunch:lunchStart<lunchEnd?{start:lunchStart,end:lunchEnd}:null};
}
function rangeFor(days,lists,shifts) {
  const staffed=shifts.filter(Boolean);
  const starts = staffed.length?staffed.map(s=>s.start):[minute(state.settings.start || '08:00')];
  const ends = staffed.length?staffed.map(s=>s.end):[minute(state.settings.end || '18:00')];
  days.forEach((d,i)=>dayEvents(lists[i],d).forEach(a=>{const t=segment(a,d); starts.push(t.start);ends.push(t.end);}));
  return [Math.max(0,Math.floor(Math.min(...starts)/60)*60),Math.min(1440,Math.ceil(Math.max(...ends)/60)*60)];
}
function timeline(days, lists, titles, editable, owners, compact=false, overview=false) {
  const prefs=owners.map(availabilityFor), shifts=days.map((d,i)=>shiftFor(prefs[i],d));
  const [first,last]=rangeFor(days,lists,shifts);
  const scale=compact?1:1.12, height=(last-first)*scale;
  const steps=Array.from({ length:(last-first)/60+1 },(_,i)=>first+i*60);
  const labels='<div class="timeline-hours">'+steps.map(t=>'<span style="top:'+((t-first)*scale)+'px">'+hm(t)+'</span>').join('')+'</div>';
  const cols=days.map((d,i)=>{
    const events=layouts(lists[i],d,scale).map(x=>eventCard(x,d,first,scale,compact,!editable[i])).join('');
    const today=civil(d)===civil(new Date());
    const shift=shifts[i];
    const band=(start,end,label,kind='')=>start<end?'<div class="availability-band '+kind+'" style="top:'+((start-first)*scale)+
      'px;height:'+((end-start)*scale)+'px"><span>'+esc(label)+'</span></div>':'';
    const bands=shift?
      band(first,shift.start,'Fora da jornada')+
      (shift.lunch?band(shift.lunch.start,shift.lunch.end,'Almoço · '+hm(shift.lunch.start)+'–'+hm(shift.lunch.end),'lunch'):'')+
      band(shift.end,last,'Fora da jornada · '+hm(shift.end)):
      prefs[i]?band(first,last,'Fora da jornada'):'';
    return '<div class="day-column" aria-label="'+esc(titles[i] || dayMonth.format(d))+'" data-day="'+civil(d)+'" data-first="'+first+'" data-last="'+last+'" data-scale="'+scale+'" data-editable="'+editable[i]+'">'+
      steps.slice(0,-1).map(t=>'<button class="time-slot" type="button" data-action="slot" data-id="'+civil(d)+'T'+hm(t)+'" style="top:'+((t-first)*scale)+'px;height:'+(60*scale)+'px" aria-label="Agendar às '+hm(t)+'"'+(editable[i]?'':' disabled')+'></button>').join('')+bands+events+
      (today?'<div class="now-line" hidden><span></span></div>':'')+'</div>';
  }).join('');
  const untimed=days.map((d,i)=>lists[i].filter(a=>!a.start&&a.dateOnly===civil(d)));
  const carried=days.map((d,i)=>carriedItems(lists[i],d));
  const chipRow=(label,columns,carry=false)=>columns.some(items=>items.length)?'<div class="timeline-head timeline-dated'+(carry?' timeline-pending':'')+'"><span>'+label+'</span>'+
    columns.map((items,i)=>'<div>'+items.map(a=>calendarChip(a,a.title,carry&&isUrgent(a,days[i]))).join('')+'</div>').join('')+'</div>':'';
  return '<div class="timeline-scroll"'+(overview?' tabindex="0" aria-label="Horários da equipe" role="region"':'')+
    '><div class="timeline'+(compact?' multi':'')+(overview?' team-overview':'')+'" style="--body-height:'+height+'px;--days:'+days.length+'">'+
    (titles.length?'<div class="timeline-head"><span></span>'+titles.map(t=>'<strong>'+esc(t)+'</strong>').join('')+'</div>':'')+
    chipRow('Sem horário',untimed)+chipRow('Pendências',carried,true)+'<div class="timeline-body">'+labels+cols+'</div></div></div>';
}
function calendarMatrix(d) {
  const start=addDay(monthAt(d),-monthAt(d).getDay());
  const count=Math.ceil((monthAt(d).getDay()+new Date(d.getFullYear(),d.getMonth()+1,0).getDate())/7)*7;
  return Array.from({ length:count },(_,i)=>addDay(start,i));
}
const dayNames=['D','S','T','Q','Q','S','S'];
function calendarChip(a,label,urgent=false) {
  const done=completed(a);
  const status=urgent?'Urgente':done?completionStatus(a):a.status;
  const client=a.restricted?'':a.client;
  const anydesk=anyDeskLabel(a);
  const caption=[label,client,anydesk,status].filter(Boolean).join(', ');
  return '<div class="month-event'+(done?' completed':'')+'" style="--event:'+category(a.category).color+'"><button type="button" class="chip-open" data-action="detail"'+idAttr(a.id)+
    ' aria-label="'+esc(caption)+'" title="'+esc(caption)+'">'+
    (done?completionBadge(a):urgent?urgentBadge:'')+'<span class="chip-text"><span>'+esc(label)+'</span>'+
    (client?'<small>'+esc(client)+'</small>':'')+'</span></button>'+anyDeskCopy(a)+'</div>';
}
function monthGrid(list) {
  return '<div class="month-grid">'+['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'].map(n=>'<div class="month-label">'+n+'</div>').join('')+calendarMatrix(date).map(d=>{
    const carried=carriedItems(list,d);
    const items=[...list.filter(a=>!a.start&&a.dateOnly===civil(d)),...dayEvents(list,d),...carried];
    return '<div class="month-cell '+(d.getMonth()!==date.getMonth()?'muted':'')+'"><button class="month-day '+(civil(d)===civil(new Date())?'current':'')+'" data-action="open-day"'+idAttr(civil(d))+' aria-label="'+esc(dayMonth.format(d))+'">'+d.getDate()+'</button>'+
      items.slice(0,3).map(a=>calendarChip(a,(!carried.includes(a)&&a.start?a.start.slice(11,16)+' ':'')+a.title,carried.includes(a)&&isUrgent(a,d))).join('')+
      (items.length>3?'<button class="inline" data-action="open-day"'+idAttr(civil(d))+'>+'+(items.length-3)+' compromissos</button>':'')+'</div>';
  }).join('')+'</div>';
}
function listRow(a,teamMode=false,urgent=isUrgent(a)) {
  const c=category(a.category);
  const done=completed(a);
  const row='<button class="list-row'+(done?' completed':'')+'" data-action="detail"'+idAttr(a.id)+'><span class="list-icon" style="--event:'+c.color+'">'+icon(c.icon,20)+'</span><span class="row-title"><strong>'+esc(a.title)+'</strong><small>'+esc([a.client,c.name,teamMode?person(a.owner):''].filter(Boolean).join(' · '))+'</small></span><span class="row-date">'+esc(appointmentDateLabel(a))+'</span>'+
    (done?completionBadge(a):urgent?urgentBadge:'<span class="pill">'+esc(a.pending?'Pendente':a.status || 'Ocupado')+'</span>')+icon('right',17)+'</button>';
  return anyDeskLabel(a)?'<div class="list-with-access">'+row+anyDeskCopy(a)+'</div>':row;
}
function agendaMain(all) {
  const teamPage=page==='team';
  if (teamPage && state.me.role!=='admin' && state.me.teamAccess===false) {
    return '<section class="calendar-surface">'+blank('lock','Acesso à agenda da equipe restrito','Consulte o administrador para solicitar acesso.')+'</section>';
  }
  const owner=teamPage?(team||own()):own();
  const visible=all.filter(a=>a.status!=='Cancelado');
  const shown=taskSet(owner,visible);
  let content;
  if (wholeTeam()) {
    const coworkers=[[own(),'Minha agenda'],...people(own())];
    content=timeline(coworkers.map(()=>date),coworkers.map(([id])=>taskSet(id,visible)),coworkers.map(([,name])=>name),
      coworkers.map(([id])=>id===own()),coworkers.map(([id])=>id),true,true);
  } else if (teamDayView()) {
    content=timeline([date,date],[taskSet(own(),visible),shown],['Minha agenda',person(owner)],[true,false],[own(),owner],true);
  } else if (view==='Dia') {
    content=timeline([date],[shown],[],[owner===own()],[owner]);
  } else if (view==='Semana') {
    const first=addDay(date,-(date.getDay()+6)%7), days=Array.from({ length:7 },(_,i)=>addDay(first,i));
    content=timeline(days,days.map(()=>shown),days.map(d=>cap(weekday.format(d))+' '+d.getDate()),days.map(()=>owner===own()),days.map(()=>owner),true);
  } else if (view==='Mês') {
    content=monthGrid(shown);
  } else {
    const carried=carriedItems(shown,date);
    const list=shown.filter(a=>appointmentDate(a)>=civil(date)&&!carried.includes(a)).sort((a,b)=>appointmentDate(a).localeCompare(appointmentDate(b)));
    content='<div class="agenda-list">'+([...carried,...list].map(a=>listRow(a,teamPage,isUrgent(a,date))).join('') || blank('calendar','Nenhum compromisso neste período','Mude a data ou crie um agendamento.'))+'</div>';
  }
  return '<section class="calendar-surface" aria-label="Calendário">'+toolbar()+(teamPage?
    '<div class="team-bar"><label>Colaborador <select data-change="team" aria-label="Colaborador">'+
    options([[everyCollaborator,'Toda a equipe'],...people()],owner)+'</select></label>'+
    (wholeTeam()?'<span class="pill">'+icon('lock',14)+' Agendas dos colegas em leitura</span>':
      (owner!==own()?'<span class="pill">'+icon('lock',14)+' Somente leitura</span>':'')+
      '<label class="check-label"><input type="checkbox" data-change="compare"'+checked(compare)+(owner===own()?' disabled':'')+'> Comparar com minha agenda</label>')+'</div>':'')+
    '<div class="calendar-content">'+content+'</div></section>';
}
function freeMinutes(list,d) {
  const shift=shiftFor(state.settings,d);
  if (!shift) return 'Fora da jornada';
  const spans=dayEvents(list,d).filter(a=>a.end&&a.status!=='Cancelado').map(a=>segment(a,d));
  if (shift.lunch) spans.push(shift.lunch);
  const left=minutesAvailable(shift.start,shift.end,spans);
  return Math.floor(left/60)+'h '+pad(left%60)+'min';
}
function rightPanel(all) {
  const personal=taskSet(own(),all).filter(a=>a.status!=='Cancelado');
  const today=[...dayEvents(personal,date),...personal.filter(a=>!a.start&&a.dateOnly===civil(date)),...carriedItems(personal,date)];
  const next=personal.filter(a=>!ended(a)&&a.start>=localTime(new Date())).sort((a,b)=>a.start.localeCompare(b.start))[0];
  const pending=currentPending();
  const cardTitle=(i,title,badge='')=>'<h2>'+icon(i,19)+esc(title)+badge+'</h2>';
  return '<aside class="right-panel" aria-label="Resumo da agenda">'+
    '<section class="side-card mini"><div class="mini-head">'+iconButton('mini-prev','left','Mês anterior')+'<strong>'+esc(cap(months.format(mini)))+'</strong>'+iconButton('mini-next','right','Próximo mês')+'</div>'+
    '<div class="mini-grid">'+dayNames.map(n=>'<b>'+n+'</b>').join('')+calendarMatrix(mini).map(d=>{
      const key=civil(d);
      return '<button class="'+(d.getMonth()!==mini.getMonth()?'muted ':'')+(key===civil(date)?'picked ':'')+(key===civil(new Date())?'today-mark':'')+'" data-action="pick"'+idAttr(key)+' aria-label="'+esc(dayMonth.format(d))+'" aria-pressed="'+(key===civil(date))+'">'+d.getDate()+'</button>';
    }).join('')+'</div></section>'+
    '<section class="side-card">'+cardTitle('clock','Próximo compromisso')+
    (next?'<button class="side-item" data-action="detail"'+idAttr(next.id)+'><span class="side-symbol" style="--event:'+category(next.category).color+'">'+icon(category(next.category).icon,21)+'</span><span><strong>'+esc(next.title)+'</strong><small>'+esc(dateLabel(next.start))+'</small></span>'+icon('right',17)+'</button>':'<p class="card-empty">Nenhum compromisso futuro.</p>')+'</section>'+
    teamNoticeCard()+
    '<section class="side-card summary">'+cardTitle('chart','Resumo do dia')+
    [['headset','#0066ff','Atendimentos',today.filter(a=>['service','support','return'].includes(a.category)).length],['users','#7547ea','Reuniões',today.filter(a=>a.category==='meeting').length],['check','#284d9b','Tarefas',today.filter(a=>a.category==='task').length],['clock','#059669','Tempo disponível',freeMinutes(personal,date)]].map(([i,color,label,value])=>'<div class="stat" style="--event:'+color+'">'+icon(i,18)+'<span>'+label+'</span><b>'+esc(value)+'</b></div>').join('')+'</section>'+
    '<section class="side-card">'+cardTitle('inbox','Pendências recebidas',pending.length?'<span class="alert-count">'+pending.length+'</span>':'')+
    (pending.length?'<button class="side-item pending" data-action="request-detail"'+idAttr(pending[0].id)+'><span class="side-symbol">'+icon('repeat',20)+'</span><span><strong>'+esc(pending[0].title)+'</strong><small>'+esc(pending[0].kind+' de '+person(pending[0].sender))+'</small></span>'+icon('right',17)+'</button>':'<p class="card-empty">Caixa de entrada em dia.</p>')+'</section></aside>';
}
function teamNoticeCard() {
  const notices=state.teamNotices||[];
  return '<section class="side-card team-notices" aria-labelledby="team-notices-title"><div class="team-notice-heading">'+
    '<h2 id="team-notices-title">'+icon('book',19)+'Recados</h2>'+
    button('new-team-notice','Novo recado','plus','secondary',net==='Offline'?'disabled':'')+'</div>'+
    (notices.length?'<ul class="team-notice-list">'+notices.slice(0,3).map(notice=>'<li><button type="button" data-action="team-notice"'+idAttr(notice.id)+
      '><span class="team-notice-preview">'+esc(notice.body)+'</span>'+teamNoticeByline(notice)+'</button></li>').join('')+'</ul>':'<p class="card-empty">Nenhum recado publicado.</p>')+
    (notices.length>3?button('team-notices','Ver todos','right','inline team-notice-more',net==='Offline'?'disabled':''):'')+'</section>';
}
function teamNoticeByline(notice) {
  return '<small class="team-notice-byline">'+esc(person(notice.author))+' <span aria-hidden="true">·</span> <time datetime="'+esc(notice.published_at)+'">'+
    esc(dateLabel(notice.published_at))+'</time></small>';
}
function teamNoticeContent(notice) {
  return '<article class="team-notice-full">'+teamNoticeByline(notice)+'<p class="preserve">'+esc(notice.body)+'</p></article>';
}
function tick() {
  const now=new Date(), day=civil(now);
  for (const line of document.querySelectorAll('.now-line')) {
    const column=line.parentElement, offset=minute(clock(now))-Number(column.dataset.first);
    line.hidden=column.dataset.day!==day || offset<0 || minute(clock(now))>Number(column.dataset.last);
    if (!line.hidden) { line.style.top=(offset*Number(column.dataset.scale))+'px'; line.firstElementChild.textContent=clock(now); }
  }
  const changed=clockDay && clockDay!==day;
  if (changed && civil(date)===clockDay) date=now;
  if (changed && civil(mini)===clockDay) mini=now;
  clockDay=day;
  if (changed && !modal.open) render();
}
function setupView() {
  const setup=loginView==='setup', register=loginView==='register', connect=loginView==='connect';
  const newAccount=setup||register, login=loginView==='login';
  return '<main class="auth"><section class="auth-intro"><img src="/logo-branca.png" alt="Alldev"><div><span class="auth-icon">'+icon('calendar',36)+'</span><h1>Agenda Alldev</h1><p>Atendimentos, reuniões e compromissos da equipe em uma agenda local.</p></div><span class="auth-connection">'+icon('network',17)+' Rede interna</span></section>'+
    '<section class="auth-card"><h2>'+(setup?'Configurar servidor':register?'Criar conta':connect?'Conectar ao servidor':'Entrar na sua agenda')+'</h2>'+
    '<p>'+(setup?'Crie a primeira conta de administrador neste computador.':register?'O administrador da Agenda aprova o acesso de novos colaboradores.':connect?'Informe o endereço recebido do administrador.':'Use sua conta de colaborador para continuar.')+'</p>'+
    (login&&registrationSent?'<p class="auth-notice" role="status">Solicitação recebida. Aguarde a aprovação do administrador antes de entrar.</p>':'')+
    '<form id="auth-form" data-form="'+loginView+'">'+
    (connect?'<label>Endereço do servidor<input name="url" placeholder="https://agenda.empresa.local:41777" required value="'+esc(local.get('server',''))+'"></label>':
      (newAccount?'<label>Seu nome<input name="name" autocomplete="name" autofocus required maxlength="80"></label>':'')+
      '<label>Usuário<input name="username" autocomplete="'+(newAccount?'off':'username')+'" '+(newAccount?'pattern="[a-zA-Z0-9._\\-]{3,40}"':'autofocus')+' required></label>'+
      '<label>Senha<input name="password" type="password" autocomplete="'+(newAccount?'new-password':'current-password')+'" '+(newAccount?'minlength="4" placeholder="Mínimo de 4 caracteres"':'')+' required></label>'+
      (register?'<label>Confirmar senha<input name="confirmPassword" type="password" autocomplete="new-password" minlength="4" required></label>':''))+
    '<div class="form-error" role="alert" hidden></div><button class="primary" type="submit">'+(setup?'Criar administrador':register?'Solicitar acesso':connect?'Abrir servidor':'Entrar')+icon('right',18)+'</button></form>'+
    '<div class="auth-links">'+(login?button('register','Criar conta','','inline auth-link'):'')+
    (register?button('login-view','Voltar para entrar','','inline auth-link'):button(connect?'retry':'connect',connect?'Tentar este servidor novamente':'Conectar a outro servidor','','inline auth-link'))+'</div></section></main>';
}
function render(animateSelector,timing) {
  hideNavHint();
  document.documentElement.dataset.theme=state.settings.theme==='Escuro'?'dark':'light';
  if (!own()) {
    root.innerHTML=loginView?setupView():'<main class="initial"><div class="spinner"></div><p>Conectando à Agenda Alldev…</p></main>';
    if (animateSelector) enterContent(root.querySelector(animateSelector),timing);
    return;
  }
  const all=appointments();
  const agenda=['agenda','team'].includes(page);
  const panel=page==='agenda'&&!hideSide;
  const teamScroll=wholeTeam()?root.querySelector('.team-overview')?.parentElement.scrollLeft:0;
  root.innerHTML='<div class="app-shell'+(sidebarIsCompact()?' sidebar-compact':'')+'">'+navigation()+'<div class="sidebar-scrim" aria-hidden="true" data-action="mobile"></div><main class="app-main">'+header()+
    (agenda?'<div class="workspace '+(panel?'with-panel':'')+'">'+agendaMain(all)+(panel?rightPanel(all):'')+'</div>':
      '<section class="page-surface'+(page==='kanban'?' kanban-surface':'')+'">'+(page==='inbox'?inboxPage():page==='kanban'?kanbanPage(all):page==='work'?workPage(all):page==='customers'?customersPage():page==='history'?historyPage(all):settingsPage())+'</section>')+'</main></div>';
  if (teamScroll) {
    const timeline=root.querySelector('.team-overview');
    if (timeline) timeline.parentElement.scrollLeft=teamScroll;
  }
  renderConnection(); tick();
  if (animateSelector) enterContent(root.querySelector(animateSelector),timing);
}
function toggleSidebar() {
  sidebarOpen=!sidebarOpen;
  const sidebar=root.querySelector('#sidebar');
  const toggle=root.querySelector('.topbar [data-action="mobile"]');
  sidebar.classList.toggle('expanded',sidebarOpen);
  toggle.setAttribute('aria-expanded',String(sidebarOpen));
  (sidebarOpen?sidebar.querySelector('[aria-current="page"]'):toggle).focus();
}
function updateSidebarSize() {
  hideNavHint();
  const toggle=root.querySelector('.topbar [data-action="sidebar-size"]');
  if (!toggle) return;
  const compact=sidebarIsCompact();
  root.querySelector('.app-shell').classList.toggle('sidebar-compact',compact);
  toggle.title=sidebarSizeLabel(compact);
  toggle.setAttribute('aria-label',toggle.title);
  toggle.setAttribute('aria-expanded',String(!compact));
}
compactSidebarViewport.addEventListener('change',updateSidebarSize);
function hideNavHint() {
  navHint.classList.remove('visible');
}
function showNavHint(button) {
  if (!sidebarIsCompact()||!matchMedia('(min-width:761px)').matches||modal.open) return;
  const [,label,iconName,description]=pages.find(([id])=>id===button.dataset.id);
  navHint.innerHTML='<span class="nav-hint-icon">'+icon(iconName,18)+'</span><div><strong>'+esc(label)+'</strong><p>'+esc(description)+'</p></div>';
  const anchor=button.getBoundingClientRect();
  navHint.style.left=Math.min(anchor.right+14,innerWidth-navHint.offsetWidth-8)+'px';
  navHint.style.top=Math.max(8,Math.min(anchor.top+(anchor.height-navHint.offsetHeight)/2,innerHeight-navHint.offsetHeight-8))+'px';
  navHint.classList.add('visible');
}
function inboxPage() {
  const categories=['Recebidas','Disponíveis','Enviadas','Pendentes','Aceitas','Recusadas','Finalizadas'];
  const list=state.requests.filter(r=>inbox==='Recebidas'?r.recipient===own()||canClaim(r):inbox==='Disponíveis'?canClaim(r):
    inbox==='Enviadas'?r.sender===own():inbox==='Pendentes'?['Pendente','Horário sugerido'].includes(r.status):r.status===inbox.slice(0,-1));
  return '<div class="page-tools"><div class="segments wrap" aria-label="Filtrar solicitações">'+categories.map(k=>tabButton('inbox-tab',k,k===inbox)).join('')+'</div>'+
    '<div class="button-row">'+(state.me.role==='admin'?button('delegate-team','Delegar à equipe','users','secondary',net==='Offline'?'disabled':''):'')+
    button('assign','Atribuir atividade','plus','primary')+'</div></div><div class="page-results">'+
    (list.length?'<div class="records">'+list.map(r=>'<button class="list-row" data-action="request-detail"'+idAttr(r.id)+'><span class="list-icon request-symbol">'+icon(r.kind==='Convite'||r.kind===teamDelegation?'users':r.kind==='Transferência'?'repeat':'inbox',20)+'</span><span class="row-title"><strong>'+esc(r.title)+'</strong><small>'+esc(r.kind+' · '+person(r.sender)+' → '+requestRecipient(r)+(r.client?' · '+r.client:''))+'</small></span><span class="row-date">'+esc(appointmentDateLabel({...r,dateOnly:r.draft?.dateOnly}))+'</span><span class="pill">'+esc(requestStatus(r))+'</span>'+icon('right',17)+'</button>').join('')+'</div>':
      blank('inbox','Nenhuma solicitação nesta seção','As atividades compartilhadas aparecerão aqui.'))+'</div>';
}
function statusControl(a,label) {
  return '<select data-change="appointment-status"'+idAttr(a.id)+' aria-label="'+esc(label)+'">'+
    options(statusOptions(a.status),a.status)+'</select>';
}
const kanbanFixedColors=new Map([
  ['Agendado','neutral'],['Em andamento','blue'],['Aguardando retorno','amber'],['Concluído','green'],
  ['Aguardando transferência','neutral'],['Transferido','neutral'],['Cancelado','neutral'],
]);
const kanbanColorsKey = () => 'kanban-colors:'+own();
function kanbanIndicator(status,colors) {
  const fixed=kanbanFixedColors.get(status);
  if (fixed) return '<span class="kanban-status-indicator" data-color="'+fixed+'" aria-hidden="true"></span>';
  const stored=colors[status];
  const color=/^#[0-9a-f]{6}$/i.test(stored)?stored:'#737373';
  const label=esc('Alterar cor do indicador de '+status);
  return '<span class="kanban-status-indicator customizable" style="--kanban-status-color:'+color+'"><input type="color" value="'+color+
    '" data-change="kanban-indicator" data-status="'+esc(status)+'" aria-label="'+label+'" title="'+label+'"></span>';
}
function kanbanPage(all) {
  const groups=new Map();
  const colors=local.get(kanbanColorsKey(),{});
  const archived=new Set(state.kanbanArchived||[]);
  for (const appointment of taskSet(own(),all)) {
    if (completed(appointment)&&archived.has(appointment.id)) continue;
    if (!groups.has(appointment.status)) groups.set(appointment.status,[]);
    groups.get(appointment.status).push(appointment);
  }
  const optional=['Aguardando transferência','Transferido','Cancelado'];
  const columns=state.statuses.filter(status=>!optional.includes(status)||groups.has(status));
  return '<div class="page-tools"><div class="button-row">'+button('new','Novo agendamento','plus','primary')+
    button('new-column','Nova coluna','kanban','secondary',net==='Offline'?'disabled':'')+'</div></div>'+
    '<div class="kanban-board" role="region" aria-label="Quadro de agendamentos" tabindex="0">'+columns.map(status=>{
      const cards=groups.get(status) || [];
      const done=status==='Concluído';
      return '<section class="kanban-column'+(done?' completed':'')+'"'+(status==='Aguardando transferência'?'':' data-kanban-status="'+esc(status)+'"')+'>'+
        '<h2>'+kanbanIndicator(status,colors)+'<span>'+esc(status)+'</span><span class="pill">'+cards.length+'</span></h2>'+
        (done?button('archive-completed-kanban','Limpar tudo','','secondary kanban-clear',!cards.length||net==='Offline'?'disabled':''):'')+
        (cards.length?cards.map(a=>{
          const c=category(a.category), movable=canChangeStatus(a);
          return '<article class="kanban-card" style="--category-color:'+esc(c.color)+'"'+idAttr(a.id)+(movable?' draggable="true"':'')+'>'+
          '<span class="kanban-category">'+icon(c.icon,15)+esc(c.name)+'</span>'+
          '<button type="button" class="kanban-card-title" data-action="detail"'+idAttr(a.id)+'><strong>'+esc(a.title)+'</strong>'+
          (done?completionBadge(a):isUrgent(a)?urgentBadge:'')+'</button><small>'+esc(appointmentDateLabel(a))+'</small>'+
          (a.client?'<small>'+esc(a.client)+'</small>':'')+
          (movable?statusControl(a,'Alterar status de '+a.title):'<small>'+esc(person(a.owner))+'</small>')+'</article>';
        }).join(''):'<p class="kanban-empty">Nenhum agendamento</p>')+'</section>';
    }).join('')+'</div>';
}
function workPage(all) {
  const list=all.filter(a=>!a.restricted && a.category!=='meeting' && a.category!=='personal').filter(a=>
    (!filter.client || a.client?.toLowerCase().includes(filter.client.toLowerCase()))&&(!filter.owner||a.owner===filter.owner)&&(!filter.status||a.status===filter.status)&&
    (!filter.category||a.category===filter.category)&&(!filter.priority||(isUrgent(a)?'Urgente':a.priority)===filter.priority)&&(!filter.from||appointmentDate(a)>=filter.from)&&(!filter.to||(appointmentDate(a) && appointmentDate(a)<=filter.to)));
  const select=(n,label,values)=>'<label>'+label+'<select name="'+n+'">'+options([['','Todos'],...values],filter[n]||'')+'</select></label>';
  return '<div class="page-tools"><h2>Todos os atendimentos</h2>'+button('new','Novo agendamento','plus','primary')+'</div>'+
    '<form class="filters" data-form="filter"><label>Cliente<input name="client" value="'+esc(filter.client||'')+'" placeholder="Nome do cliente"></label>'+select('owner','Responsável',people())+
    select('status','Status',state.statuses)+select('priority','Prioridade',state.priorities)+select('category','Tipo',state.categories.map(c=>[c.id,c.name]))+
    '<label>De<input type="date" name="from" value="'+esc(filter.from||'')+'"></label><label>Até<input type="date" name="to" value="'+esc(filter.to||'')+'"></label>'+
    '<button class="secondary" type="submit">'+icon('filter',17)+'Filtrar</button>'+button('clear-filter','Limpar')+'</form><div class="page-results">'+
    (list.length?['Sem horário','Agendados'].map((title,i)=>{ const group=list.filter(a=>Boolean(a.start)===Boolean(i)); return group.length?'<h3 class="section-label">'+title+'</h3><div class="records">'+group.map(a=>listRow(a,true)).join('')+'</div>':''; }).join(''):blank('headset','Nenhum atendimento encontrado','Ajuste os filtros ou crie um agendamento.'))+'</div>';
}
function customerRows() {
  const term=companyKey(customerSearch);
  const customers=(state.customers||[]).filter(customer=>[customer.name,customer.contact,customer.phone,customer.email,...customer.keys]
    .some(value=>companyKey(value).includes(term)));
  if (!customers.length) return term?blank('search','Nenhum cliente encontrado'):blank('users','Nenhum cliente cadastrado');
  return '<div class="records">'+customers.map(customer=>{
    const codes=(state.companyAccess||[]).filter(entry=>entry.companyKey===companyKey(customer.name));
    const contact=[customer.contact,customer.phone,customer.email].filter(Boolean).join(' · ');
    return '<article class="customer-row"><div><h3>'+esc(customer.name)+'</h3>'+
      (contact?'<p>'+esc(contact)+'</p>':'')+
      (codes.length?'<div class="customer-codes">'+codes.map(({code,name})=>'<button type="button" class="anydesk-copy" data-action="copy-company-code"'+
        idAttr(customer.id)+' data-code="'+esc(code)+'" aria-label="'+esc('Copiar código AnyDesk '+code)+'">'+icon('copy',13)+'<span>'+esc('AnyDesk '+accessLabel(code,name))+'</span></button>').join('')+'</div>':'')+
      '</div>'+button('edit-customer','Editar','edit','secondary',idAttr(customer.id)+' aria-label="'+esc('Editar '+customer.name)+'"')+'</article>';
  }).join('')+'</div>';
}
function customersPage() {
  return '<div class="page-tools"><label class="customer-search">Buscar cliente<input type="search" id="customer-search" value="'+esc(customerSearch)+'" placeholder="Nome ou contato"></label>'+
    button('new-customer','Novo cliente','plus','primary')+'</div><div id="customer-results">'+customerRows()+'</div>';
}
function historyPage(all) {
  return '<div class="page-tools"><h2>Registro de atividades</h2></div>'+
    (state.history.length?'<ol class="history-list">'+state.history.map(l=>{
      const a=all.find(x=>x.id===l.appointment);
      return '<li><span class="history-icon">'+icon('history',18)+'</span><div><button class="inline" data-action="detail"'+idAttr(l.appointment)+'>'+esc(a?.title || 'Compromisso')+'</button><p>'+esc(l.message)+'</p><small>'+esc(person(l.actor)+' · '+dateLabel(l.at))+'</small></div></li>';
    }).join('')+'</ol>':blank('history','Nenhuma atividade registrada','As alterações dos seus compromissos aparecerão aqui.'));
}
function settingsPage() {
  const p=state.settings;
  return '<div class="settings-grid"><section class="settings-card"><h2>Preferências da agenda</h2><form data-form="settings" class="form-grid">'+
    [['start','Início da jornada'],['end','Fim da jornada'],['lunchStart','Início do almoço'],['lunchEnd','Fim do almoço']].map(([k,label])=>'<label>'+label+'<input name="'+k+'" type="time" value="'+esc(p[k])+'" required></label>').join('')+
    textField('saturdayEnd','Fim da jornada no sábado (opcional)',p.saturdayEnd,'type="time"')+
    '<fieldset class="full day-checks"><legend>Dias úteis</legend>'+['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'].map((label,i)=>'<label class="check-label"><input type="checkbox" name="days" value="'+i+'"'+checked(p.days.includes(i))+'>'+label+'</label>').join('')+'</fieldset>'+
    '<label>Duração padrão (min)<input type="number" name="duration" min="5" max="480" value="'+p.duration+'" required></label><label>Visualização inicial<select name="view">'+options(['Dia','Semana','Mês','Lista'],p.view)+'</select></label>'+
    '<label>Tema<select name="theme">'+options(['Claro','Escuro'],p.theme)+'</select></label>'+
    '<label class="check-label full"><input name="private" type="checkbox"'+checked(p.private)+'> Mostrar apenas “Ocupado” para a equipe</label>'+
    '<label class="check-label full"><input name="native" type="checkbox"'+checked(p.native)+'> Notificações do Windows ou do navegador</label>'+
    '<label class="check-label full"><input name="sounds" type="checkbox"'+checked(p.sounds)+'> Sons de notificação</label><div class="form-error full" role="alert" hidden></div><div class="full"><button class="primary" type="submit">Salvar preferências</button></div></form></section>'+
    '<section class="settings-card"><h2>Conta e dados</h2><p>'+esc(state.me.name)+' · '+esc(state.me.username)+'</p><div class="button-row">'+button('password','Alterar senha','lock')+button('logout','Sair','logout')+'</div>'+
    '<h3>Exportar minha agenda</h3><div class="button-row">'+button('export','CSV','download','secondary',idAttr('csv'))+button('export','ICS','download','secondary',idAttr('ics'))+'</div>'+
    '<h3>Conexão com o servidor</h3><p class="address">'+esc(location.origin)+'</p><div class="button-row">'+button('sync','Estado da sincronização','network')+button('server-switch','Trocar servidor','repeat')+'</div></section>'+
    (state.me.role==='admin'?'<section class="settings-card"><div class="settings-title"><h2>Colaboradores</h2>'+button('user','Adicionar','plus','primary')+'</div>'+
      ((state.accountRequests||[]).length?'<h3>Solicitações de conta</h3>'+(state.accountRequests||[]).map(account=>
        '<div class="account-request"><div><strong>'+esc(account.name)+'</strong><small>'+esc(account.username)+'</small></div><div class="button-row">'+
        button('approve-account','Aprovar','','secondary',idAttr(account.id))+button('decline-account','Recusar','','inline',idAttr(account.id))+'</div></div>').join(''):'')+
      state.users.map(u=>'<button class="setting-row" data-action="user"'+idAttr(u.id)+'><span class="person-mini">'+esc(initials(u.name))+'</span><strong>'+esc(u.name)+'</strong><small>'+esc((u.role==='admin'?'Administrador':'Colaborador')+(u.active?'':' · Inativo'))+'</small>'+icon('edit',15)+'</button>').join('')+'</section>'+
      '<section class="settings-card"><div class="settings-title"><h2>Categorias</h2>'+button('category','Nova categoria','plus')+'</div>'+
      state.categories.map(c=>'<button class="setting-row" data-action="category"'+idAttr(c.id)+'><span class="category-dot" style="background:'+c.color+'"></span><strong>'+esc(c.name)+'</strong>'+icon('edit',15)+'</button>').join('')+'</section>'+
      '<section class="settings-card"><h2>Servidor e backup</h2><p>Os backups incluem o banco de dados, os anexos e as preferências.</p><div class="button-row">'+button('backup','Criar backup','download','primary')+button('system','Configurar servidor','settings')+
      (state.connectionCode && net==='Conectado' ? button('connection-code','Código do servidor','network') : '')+
      (state.canShutdown ? button('shutdown','Encerrar servidor','','secondary danger-text',net==='Conectado'?'':'disabled') : '')+'</div></section>':'')+'</div>';
}

function openModal(title, body, className='') {
  closeEventMenu();
  modalMotion?.cancel();
  if (modal.open) modal.close();
  releaseImagePreviews(modal);
  draftKey=undefined;
  modal.className=className;
  modal.innerHTML='<div class="dialog-head"><h2 id="dialog-title">'+esc(title)+'</h2>'+iconButton('close','close','Fechar')+'</div><div class="dialog-content">'+body+'</div>';
  validateScheduleFields(modal.querySelector('form'));
  modal.showModal();
  modalMotion=enterContent(modal,motionTiming(),modal.classList.contains('drawer')?'translateX(18px)':undefined);
}
const formError = '<div class="form-error full" role="alert" hidden></div>';
const endForm = (label='Salvar') => formError+'<div class="form-footer full">'+button('close','Cancelar')+'<button class="primary" type="submit">'+esc(label)+'</button></div>';
const textField = (name,label,value='',attrs='')=>'<label>'+esc(label)+'<input name="'+name+'" value="'+esc(value)+'" '+attrs+'></label>';
const textarea = (name,label,value='')=>'<label class="full">'+esc(label)+'<textarea name="'+name+'" maxlength="4000" rows="2">'+esc(value)+'</textarea></label>';
const selectField = (name,label,items,value,attrs='')=>'<label>'+esc(label)+'<select name="'+name+'" '+attrs+'>'+options(items,value)+'</select></label>';
const scheduleFields = (start='',end='',required=false) =>
  '<div class="full">'+textField('start','Início',start,'type="datetime-local" '+(required?'required':''))+'</div>'+
  textField('endDate','Data de término (opcional)',end.slice(0,10),'type="date"')+
  textField('endTime','Hora de término (opcional)',end.slice(11),'type="time"')+
  '<small class="form-error full" data-schedule-error role="status" hidden></small>'+
  '<small class="full subtle">Só a hora usa o dia do início. Só a data ocupa até o fim do dia escolhido.</small>';
function scheduleValues({start='',endDate='',endTime=''}) {
  const end=endTime ? (endDate || start.slice(0,10))+'T'+endTime : endDate;
  return {start,end};
}
function validateScheduleFields(form) {
  const fields=form?.elements;
  if (!fields?.endDate) return '';
  const {start,endDate,endTime}=fields;
  const day=start.disabled?'':start.value.slice(0,10);
  endDate.min=day;
  const values=scheduleValues({start:start.value,endDate:endDate.value,endTime:endTime.value});
  const error=day?scheduleOrderError(values.start,values.end):'';
  const earlierDate=Boolean(error&&endDate.value&&endDate.value<day);
  endDate.setCustomValidity(earlierDate?error:'');
  endTime.setCustomValidity(earlierDate?'':error);
  const feedback=form.querySelector('[data-schedule-error]');
  if (feedback.textContent!==error) feedback.textContent=error;
  feedback.hidden=!error;
  return error;
}
const filesField = '<div class="full attachment-field"><label>Anexos<input name="files" type="file" multiple data-change="files"></label>'+
  '<small class="subtle">Selecione arquivos ou cole uma imagem no campo de texto com Ctrl+V. Até seis arquivos de 5 MB.</small>'+
  '<div class="attachment-queue" aria-live="polite"></div></div>';
function suggested(day=civil(date),owner=own()) {
  const p=availabilityFor(owner), d=new Date(day+'T12:00'), shift=shiftFor(p,d);
  if (!shift) return null;
  const {start,end,lunch}=shift, duration=p.duration||60;
  const appointmentsOfDay=dayEvents(taskSet(owner,appointments()),d).filter(x=>x.end&&!ended(x)).map(a=>segment(a,d));
  if (lunch) appointmentsOfDay.push(lunch);
  const first=day===civil(new Date())?Math.max(start,Math.ceil(minute(clock(new Date()))/15)*15):start;
  for (let from=first;from+duration<=end;from+=15) {
    if (appointmentsOfDay.some(t=>t.start<from+duration && t.end>from)) continue;
    return [day+'T'+hm(from),day+'T'+hm(from+duration)];
  }
  return null;
}
function formAppointment(a = {}, start, { duplicate=false,assignment=false,delegation=false,draft=true }={}) {
  const editing=Boolean(a.id)&&!duplicate;
  const isNew=!editing;
  const key = !editing&&!duplicate&&draft ? 'draft:'+own()+':'+(delegation?'delegation':assignment?'assign':'appointment') : '';
  const recipients=assignment?people(own()):people();
  const defaultOwner=assignment?recipients[0]?.[0]:own();
  const saved = key && !start ? local.get(key,null) : null;
  const value=saved ? {...saved,...(Object.hasOwn(saved,'end') ? {} : scheduleValues(saved))} :
    isNew ? { ...a,title:duplicate?a.title+' (cópia)':a.title,start:delegation?'':start||suggested(civil(date),defaultOwner)?.[0]||civil(date)+'T'+(state.settings.start||'08:00'),end:'' } : a;
  const allowTeam=isNew&&!delegation&&state.me.role==='admin';
  if (allowTeam) recipients.push([teamOwner,'Toda a equipe — primeiro a assumir']);
  const type=value.category||'service';
  const availableStatuses=statusOptions(editing?a.status:'').filter(status=>!delegation||teamTaskStatus(status));
  const submitLabel=assignment?'Enviar solicitação':'Salvar compromisso';
  const companies=new Map((state.companyAccess||[]).map(({companyKey,company})=>[companyKey,company]));
  for (const customer of state.customers||[]) companies.set(companyKey(customer.name),customer.name);
  openModal(delegation?'Delegar tarefa à equipe':editing?'Editar compromisso':assignment?'Atribuir atividade':duplicate?'Duplicar compromisso':'Novo agendamento',
    (delegation?'<p class="modal-lead">A tarefa entra na agenda da primeira pessoa que assumir. Sem data marcada, aparece no dia do aceite.</p>':'')+
    '<form data-form="appointment" class="form-grid" data-id="'+esc(editing?a.id:'')+'" data-version="'+esc(editing?a.version:'')+
    '" data-delegation="'+delegation+'" data-default-owner="'+esc(defaultOwner)+'" data-submit-label="'+esc(submitLabel)+'">'+
    '<div class="full">'+textField('title','Título',value.title,'placeholder="Ex. Atendimento ao cliente" autofocus maxlength="180" required')+'</div>'+
    (delegation?'<input type="hidden" name="category" value="task">':selectField('category','Tipo',state.categories.map(c=>[c.id,c.name]),type,'data-change="appointment-category"'))+
    '<div class="company-combobox"><label for="appointment-client">Cliente ou empresa</label><div class="company-field">'+
    '<input id="appointment-client" name="client" value="'+esc(value.client)+'" maxlength="180" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="known-companies">'+
    '<button class="company-toggle" type="button" aria-label="Mostrar empresas" tabindex="-1">'+icon('down',16)+'</button></div>'+
    '<div class="company-options" id="known-companies" role="listbox" aria-label="Empresas cadastradas" hidden></div></div>'+
    '<div class="full anydesk-fields">'+textField('anydesk','Acesso AnyDesk (opcional)',value.anydesk,'maxlength="80" placeholder="ID ou alias do AnyDesk" autocomplete="off"')+
    textField('anydeskName','Nome do acesso AnyDesk (opcional)',saved?value.anydeskName:anyDeskName(value),'maxlength="80" placeholder="Ex. Servidor ou Caixa 1"')+
    '<label data-saved-anydesk hidden>Códigos desta empresa<select data-change="saved-anydesk"></select></label></div>'+
    scheduleFields(value.start,value.end)+
    '<div class="full schedule-help">'+button('suggest','Sugerir horário livre','clock','inline')+'<label class="check-label"><input name="unscheduled" type="checkbox" data-change="unscheduled"'+checked(!value.start&&!value.end)+'> Sem horário definido</label></div>'+
    '<div class="full date-only-field" hidden>'+textField('dateOnly','Data (opcional)',value.dateOnly,'type="date" disabled')+'</div>'+
    (delegation?'<div class="form-static"><span>Destinatários</span><strong>Toda a equipe</strong></div>':editing?'<div class="form-static"><span>Responsável</span><strong>'+esc(person(a.owner))+'</strong></div>':
      selectField('owner','Responsável',recipients,value.owner&&recipients.some(([id])=>id===value.owner)?value.owner:defaultOwner,
        'required data-change="appointment-owner"'))+
    selectField('status','Status',availableStatuses,availableStatuses.includes(value.status)?value.status:'Agendado')+
    (allowTeam?'<p class="full subtle" data-team-destination hidden>A primeira pessoa que assumir recebe esta tarefa na própria agenda.</p>':'')+
    '<details class="full optional"><summary>Observações, anexos e outros detalhes</summary><div class="form-grid">'+
    selectField('priority','Prioridade',state.priorities,value.priority||'Normal')+
    textField('reminder','Lembrete (min antes)',value.reminder||0,'type="number" min="0" max="10080"')+
    textarea('description','Descrição',value.description)+textarea('notes','Observações internas',value.notes)+
    (editing?textarea('log','Adicionar ao histórico'):'')+
    (allowTeam||delegation?'<p class="full subtle" data-team-attachments'+(delegation?'':' hidden')+'>Os anexos ficam disponíveis para a equipe enquanto a tarefa está aberta.</p>':'')+
    filesField+
    (isNew&&!delegation?textField('due','Prazo da atividade atribuída',value.due,'type="date"'):'')+
    (isNew&&!assignment&&!delegation?'<label>Repetir<select name="step">'+options([['0','Não repetir'],['1','Diariamente'],['7','Semanalmente'],['14','A cada duas semanas']],value.step||'0')+'</select></label>'+textField('count','Total de ocorrências',value.count||2,'type="number" min="2" max="24"'):'')+
    '</div></details>'+
    endForm(delegation?'Publicar para a equipe':submitLabel)+'</form>','drawer');
  draftKey=key || undefined;
  const form=modal.querySelector('form');
  bindCompanyCombobox(form,[...companies.values()].sort((a,b)=>a.localeCompare(b,'pt-BR')));
  if (value.anydesk && value.client) form.dataset.anydeskCompany=companyKey(value.client);
  if (!saved&&anyDeskName(value)) form.dataset.inheritedAnyDeskName='true';
  updateCompanyAccess(form);
  setUnscheduled(form,form.elements.unscheduled.checked);
  updateAppointmentDestination(form);
}
function bindCompanyCombobox(form,companies) {
  const field=form.elements.client;
  const root=field.closest('.company-combobox');
  const menu=root.querySelector('[role="listbox"]');
  const toggle=root.querySelector('.company-toggle');
  const searchKey=value=>companyKey(value).normalize('NFD').replace(/\p{Mark}/gu,'');
  let matches=[], active=-1;
  function closeList() {
    menu.hidden=true;
    active=-1;
    field.setAttribute('aria-expanded','false');
    field.removeAttribute('aria-activedescendant');
  }
  function openList(showAll=false) {
    const query=showAll?'':searchKey(field.value);
    matches=companies.filter(name=>searchKey(name).includes(query));
    if (!matches.length) {closeList();return;}
    active=-1;
    field.removeAttribute('aria-activedescendant');
    menu.innerHTML=matches.map((name,index)=>'<div id="known-company-'+index+'" class="company-option" role="option" aria-selected="false" data-index="'+index+'">'+esc(name)+'</div>').join('');
    menu.hidden=false;
    field.setAttribute('aria-expanded','true');
    const bounds=root.getBoundingClientRect();
    const below=window.innerHeight-bounds.bottom-10;
    const above=bounds.top-10;
    const flip=below<140&&above>below;
    menu.classList.toggle('above',flip);
    menu.style.maxHeight=Math.max(44,Math.min(220,flip?above:below))+'px';
    menu.scrollTop=0;
  }
  function selectCompany(index) {
    field.value=matches[index];
    field.dispatchEvent(new Event('input',{bubbles:true}));
    closeList();
  }
  field.addEventListener('input',()=>openList());
  field.addEventListener('click',()=>{if(menu.hidden)openList();});
  toggle.addEventListener('pointerdown',event=>event.preventDefault());
  toggle.addEventListener('click',()=>{
    field.focus();
    if(menu.hidden)openList(true);
    else closeList();
  });
  root.addEventListener('focusout',event=>{if(!root.contains(event.relatedTarget))closeList();});
  menu.addEventListener('pointerdown',event=>{if(event.target.closest('[role="option"]'))event.preventDefault();});
  menu.addEventListener('click',event=>{
    const option=event.target.closest('[role="option"]');
    if (option) selectCompany(Number(option.dataset.index));
  });
  field.addEventListener('keydown',event=>{
    if (event.isComposing) return;
    if (event.key==='Escape'&&!menu.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closeList();
    } else if (event.key==='Enter'&&!menu.hidden&&active>=0) {
      event.preventDefault();
      selectCompany(active);
    } else if (['ArrowDown','ArrowUp'].includes(event.key)) {
      if(menu.hidden)openList();
      if(menu.hidden)return;
      event.preventDefault();
      if(active>=0)menu.children[active].setAttribute('aria-selected','false');
      const step=event.key==='ArrowDown'?1:-1;
      active=active<0?(step>0?0:matches.length-1):Math.min(matches.length-1,Math.max(0,active+step));
      const option=menu.children[active];
      option.setAttribute('aria-selected','true');
      field.setAttribute('aria-activedescendant',option.id);
      option.scrollIntoView({block:'nearest'});
    }
  });
}
function updateCompanyAccess(form) {
  const key=companyKey(form.elements.client.value), field=form.elements.anydesk;
  if (form.dataset.anydeskCompany && form.dataset.anydeskCompany!==key) {
    field.value='';
    form.elements.anydeskName.value='';
    delete form.dataset.inheritedAnyDeskName;
    delete form.dataset.anydeskCompany;
  }
  const entries=companyCodes(form.elements.client.value);
  const label=form.querySelector('[data-saved-anydesk]');
  label.hidden=entries.length===0;
  label.querySelector('select').innerHTML=options([['','Escolher código'],...entries.map(({code,name})=>[code,accessLabel(code,name)])],field.value);
}
function customerForm(customer={}) {
  const codes=customer.id?companyCodes(customer.name):[];
  openModal(customer.id?'Editar cliente':'Novo cliente',
    '<form data-form="customer" data-id="'+esc(customer.id)+'" data-version="'+esc(customer.version)+'" class="form-grid">'+
    '<div class="full">'+textField('name','Nome do cliente ou empresa',customer.name,'maxlength="180" required autofocus')+'</div>'+
    textField('contact','Pessoa de contato',customer.contact,'maxlength="120"')+
    textField('phone','Telefone',customer.phone,'type="tel" maxlength="60"')+
    '<div class="full">'+textField('email','E-mail',customer.email,'type="email" maxlength="180"')+'</div>'+
    '<fieldset class="full customer-access"><legend>Acessos AnyDesk</legend>'+
    codes.map(({code,name})=>'<div class="anydesk-fields">'+textField('accessCode','Código AnyDesk',code,'readonly')+
      textField('accessName','Nome de '+code,name,'maxlength="80" placeholder="Ex. Servidor"')+'</div>').join('')+
    '<div class="anydesk-fields">'+textField('newAccessCode','Novo código AnyDesk','','maxlength="80"')+
      textField('newAccessName','Nome do novo acesso','','maxlength="80" placeholder="Ex. Caixa 1"')+'</div>'+
    '<label>Adicionar outros códigos do AnyDesk<textarea name="codes" maxlength="8000" rows="2" placeholder="Um ID ou alias por linha"></textarea></label></fieldset>'+
    endForm('Salvar cliente')+'</form>');
}
function updateAppointmentDestination(form,categoryChanged=false) {
  const hint=form.querySelector('[data-team-destination]');
  const {owner,category,status,step,count,due}=form.elements;
  if (hint&&categoryChanged&&category.value!=='task'&&owner.value===teamOwner) {
    owner.value=form.dataset.previousOwner||form.dataset.defaultOwner;
  }
  const delegates=owner?.value===teamOwner;
  if (delegates) category.value='task';
  else if (owner?.value) form.dataset.previousOwner=owner.value;
  if (due) {
    due.disabled=category.value==='task';
    due.closest('label').hidden=due.disabled;
  }
  if (!hint) return;
  for (const option of status.options) option.disabled=delegates&&!teamTaskStatus(option.value);
  if (status.selectedOptions[0]?.disabled) status.value='Agendado';
  for (const input of [step,count].filter(Boolean)) {
    input.disabled=delegates;
    input.closest('label').hidden=delegates;
  }
  hint.hidden=!delegates;
  form.querySelector('[data-team-attachments]').hidden=!delegates;
  form.querySelector('button[type="submit"]').textContent=delegates?'Publicar para a equipe':form.dataset.submitLabel;
}
function setUnscheduled(form,value) {
  for (const k of ['start','endDate','endTime']) form.elements[k].disabled=value;
  form.elements.dateOnly.disabled=!value;
  form.querySelector('.date-only-field').hidden=!value;
  validateScheduleFields(form);
}
async function detail(id) {
  const a=appointments().find(x=>x.id===id);
  if (!a) throw new Error('Compromisso indisponível.');
  const c=category(a.category);
  const readonly=!a.writable || (page==='team' && team!==own() && !teamDayView());
  const carriedToday=carriedItems([a],new Date()).length>0 && lastScheduledDay(a);
  const properties=[['Tipo',c.name],[carriedToday?'Horário original':'Horário',appointmentDateLabel(a)+(a.end?' até '+finishLabel(a):'')],['Responsável',person(a.owner)],['Status',a.status || 'Ocupado'],['Cliente',a.client],['Acesso AnyDesk',a.restricted?'':a.anydesk],['Prioridade',isUrgent(a)?'Urgente':a.priority],['Participantes',a.participants?.map(person).join(', ')],['Transferido por',a.transferFrom?person(a.transferFrom):'']];
  openModal(a.title,
    '<dl class="detail-grid">'+properties.filter(([,v])=>v).map(([label,v])=>'<div><dt>'+esc(label)+'</dt><dd>'+
      (label==='Status'&&completed(a)?completionBadge(a):label==='Prioridade'&&v==='Urgente'?urgentBadge:label==='Acesso AnyDesk'?anyDeskCopy(a,accessLabel(v,anyDeskName(a))):esc(v))+'</dd></div>').join('')+'</dl>'+
    (a.description?'<h3>Descrição</h3><p class="preserve">'+esc(a.description)+'</p>':'')+
    '<section class="detail-observations"'+(a.notes?'':' hidden')+'><h3>Observações internas</h3>'+
    (a.notes?'<p class="preserve">'+esc(a.notes)+'</p>':'')+'<div class="observation-images"></div></section>'+
    (!readonly&&canChangeStatus(a)?'<label class="appointment-status-control">Alterar status '+statusControl(a,'Alterar status')+'</label>':'')+
    (!readonly?'<div class="button-row detail-actions">'+button('edit','Editar','edit','primary',idAttr(id))+button('duplicate','Duplicar','copy','secondary',idAttr(id))+
      (!ended(a)?button('transfer','Transferir atendimento','repeat','secondary',idAttr(id))+button('invite','Convidar','users','secondary',idAttr(id))+button('finish','Concluir','check','secondary',idAttr(id)):'')+'</div>':'')+
    (!a.restricted?'<div id="detail-history" data-record="'+esc(id)+'"><p class="subtle">Carregando histórico…</p></div>':''));
  if (a.restricted) return;
  const node=modal.querySelector('#detail-history');
  const observations=modal.querySelector('.detail-observations');
  try {
    const data=a.pending&&!state.appointments.some(x=>x.id===a.id)?{ files:[],logs:[] }:await api('appointment/'+id);
    if (!node.isConnected) return;
    const images=data.files.filter(file=>file.preview);
    if (images.length) {
      observations.querySelector('.observation-images').innerHTML=imagePreviews(images);
      observations.hidden=false;
    }
    node.innerHTML=(data.files.length?'<h3>Anexos</h3><div class="file-list">'+data.files.map(f=>'<a href="/api/attachment/'+esc(f.id)+'">'+icon('download',16)+esc(f.name)+' <small>'+Math.ceil(f.size/1024)+' KB</small></a>').join('')+'</div>':'')+
      '<h3>Histórico do compromisso</h3>'+historyLines(data.logs);
  } catch (error) {
    if (!node.isConnected) return;
    node.innerHTML='<h3>Histórico do compromisso</h3>'+historyLines(state.history.filter(l=>l.appointment===id))+'<p class="subtle">'+esc(error.message)+'</p>';
  }
}
function imagePreviews(files) {
  return files.map(file=>{
    const src='/api/attachment/'+esc(file.id)+'?preview=1';
    return '<a href="'+src+'" target="_blank" rel="noopener" title="Abrir '+esc(file.name)+'"><img src="'+src+
      '" alt="'+esc(file.name)+'" loading="lazy" decoding="async"></a>';
  }).join('');
}
function historyLines(logs) {
  return logs.length?'<ol class="mini-history">'+logs.map(l=>'<li><p>'+esc(l.message)+'</p><small>'+esc(person(l.actor)+' · '+dateLabel(l.at))+'</small></li>').join('')+'</ol>':'<p class="subtle">Nenhum registro disponível.</p>';
}
function share(a,kind) {
  if (people(own()).length===0) throw new Error('Cadastre outro colaborador para compartilhar o compromisso.');
  const transfer=kind==='Transferência';
  openModal(transfer?'Transferir atendimento':'Convidar para compromisso',
    '<p class="modal-lead">'+esc(a.title)+'</p><form data-form="share" data-id="'+esc(a.id)+'" data-version="'+a.version+'" data-kind="'+kind+'" class="form-grid">'+
    selectField('recipient','Destinatário',people(own()),'','required')+selectField('priority','Prioridade',state.priorities,a.priority||'Normal')+
    (transfer?scheduleFields(a.start,a.end)+(a.category==='task'?'':textField('due','Prazo de conclusão','','type="date"'))+textarea('done','O que já foi realizado')+
      '<label class="full">O que ainda precisa ser feito<textarea name="remaining" maxlength="4000" rows="3" required></textarea></label>':'')+
    textarea('note',transfer?'Orientações importantes':'Mensagem')+filesField+endForm(transfer?'Enviar transferência':'Enviar convite')+'</form>');
}
function requestDetail(r) {
  if (!r) throw new Error('Solicitação indisponível.');
  const pending=r.status==='Pendente'&&r.recipient===own(), proposed=r.status==='Horário sugerido'&&r.sender===own();
  const schedule=appointmentDateLabel({...r,dateOnly:r.draft?.dateOnly})+(r.end?' até '+finishLabel(r):'');
  const info=[['De',person(r.sender)],['Para',requestRecipient(r)],['Cliente',r.client],['Acesso AnyDesk',r.draft?.anydesk],['Horário sugerido',schedule],['Prioridade',r.priority],['Status',requestStatus(r)],['Enviada em',dateLabel(r.created)],['Prazo',r.due?r.due.split('-').reverse().join('/'):'']];
  openModal(r.kind+' · '+r.title,'<dl class="detail-grid">'+info.filter(([,v])=>v).map(([k,v])=>'<div><dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd></div>').join('')+'</dl>'+
    [['Descrição',r.draft?.description],['Observações',r.draft?.notes],['Realizado',r.done],['A fazer',r.remaining],['Orientações',r.note]].filter(([,v])=>v).map(([k,v])=>'<h3>'+k+'</h3><p class="preserve">'+esc(v)+'</p>').join('')+
    (r.files?.length && !['Recusada','Finalizada'].includes(r.status)?'<h3>Anexos compartilhados</h3><div class="observation-images">'+imagePreviews(r.files.filter(f=>f.preview))+'</div><div class="file-list">'+r.files.map(f=>'<a href="/api/attachment/'+esc(f.id)+'">'+icon('download',16)+esc(f.name)+'</a>').join('')+'</div>':'')+
    (r.decisions?.length?'<h3>Respostas e observações</h3><ol class="mini-history">'+r.decisions.map(d=>'<li><p>'+esc(({ accept:'Aceite',decline:'Recusa',propose:'Sugestão de horário',note:'Observação' })[d.answer]+(d.note?' · '+d.note:''))+'</p><small>'+esc(person(d.actor)+' · '+dateLabel(d.at))+'</small></li>').join('')+'</ol>':'')+
    '<div class="button-row detail-actions">'+(canClaim(r)?button('claim-task','Assumir tarefa','check','primary',idAttr(r.id)+(net==='Offline'?' disabled':'')):'')+
    (pending||proposed?button('reply','Aceitar','check','primary',idAttr(r.id)+' data-answer="accept"')+
      (pending?button('reply','Sugerir outro horário','clock','secondary',idAttr(r.id)+' data-answer="propose"'):'')+
      button('reply','Recusar','close','secondary',idAttr(r.id)+' data-answer="decline"'):'')+
    (canClaim(r)?'':button('request-note','Adicionar observação','edit','secondary',idAttr(r.id)))+'</div>');
}
function replyForm(r,answer) {
  const accept=answer==='accept', propose=answer==='propose';
  const checkTime=propose || accept&&r.kind!=='Convite'&&r.status==='Pendente';
  const exempt=(accept&&r.kind==='Convite')||r.status==='Horário sugerido';
  openModal(accept?'Aceitar solicitação':propose?'Sugerir outro horário':'Recusar solicitação',
    '<p class="modal-lead">'+esc(r.title)+'</p><form data-form="reply" data-id="'+esc(r.id)+'" data-answer="'+esc(answer)+'" data-time="'+(checkTime&&!exempt)+'" class="form-grid">'+
    (checkTime?scheduleFields(r.start,r.end,propose):'')+textarea('note',accept?'Observação (opcional)':'Motivo (opcional)')+filesField+
    endForm(accept?'Confirmar aceite':propose?'Enviar sugestão':'Confirmar recusa')+'</form>');
}
function closeEventMenu(restoreFocus=false) {
  if (!activeMenu) return;
  activeMenu.remove();
  menuBackdrop.remove();
  activeMenu=null;
  if (restoreFocus)menuAnchor?.focus();
  menuAnchor=null;
}
function showMenu(anchor, id) {
  if (activeMenu?.dataset.id===id) { closeEventMenu(true);return; }
  closeEventMenu();
  const menu=document.createElement('div');
  menu.className='event-menu';
  menu.dataset.id=id; menu.setAttribute('aria-label','Ações do compromisso');
  menu.innerHTML=[['detail','eye','Ver detalhes'],['edit','edit','Editar'],['transfer','repeat','Transferir atendimento'],['invite','users','Convidar'],
    ['reschedule','calendar','Reagendar'],['finish','check','Concluir'],['cancel','close','Cancelar']].map(([act,i,label])=>
    '<button data-action="'+act+'"'+idAttr(id)+' class="'+(act==='cancel'?'danger-text':'')+'">'+icon(i,17)+label+'</button>').join('');
  document.body.append(menuBackdrop,menu);
  const box=anchor.getBoundingClientRect();
  menu.style.left=Math.max(8,Math.min(box.right-menu.offsetWidth,innerWidth-menu.offsetWidth-8))+'px';
  menu.style.top=Math.max(8,Math.min(box.bottom+5,innerHeight-menu.offsetHeight-8))+'px';
  activeMenu=menu;menuAnchor=anchor;menu.querySelector('button').focus();
}
function findModal() {
  openModal('Busca global','<label class="search-input">'+icon('search',21)+'<input id="search-input" placeholder="Buscar por título, cliente ou descrição" autocomplete="off" autofocus></label><div id="search-results"></div>');
  searchResult('');
}
function searchResult(term) {
  const node=modal.querySelector('#search-results');
  if (!node) return;
  const text=term.trim().toLocaleLowerCase('pt-BR');
  if (!text) { node.innerHTML=blank('search','Busque um compromisso','Digite um título, cliente ou descrição.');return; }
  const found=appointments().filter(a=>!a.restricted&&[a.title,a.client,a.description,person(a.owner),category(a.category).name].some(x=>x?.toLocaleLowerCase('pt-BR').includes(text))).slice(0,35);
  node.innerHTML=found.map(a=>listRow(a,true)).join('') || blank('search','Nenhum resultado','Confira o termo e tente novamente.');
}
function notices() {
  openModal('Notificações',
    (state.notifications.length?'<div class="button-row modal-buttons">'+button('seen','Marcar todas como lidas','check')+'</div><div class="notices">'+state.notifications.map(n=>{
      const classes='notice'+(n.seen?'':' unread');
      const content=icon('bell',18)+'<span><strong>'+esc(n.message)+'</strong><small>'+esc(dateLabel(n.at))+'</small></span>';
      return n.taskRequest?'<button class="'+classes+' notice-link" type="button" data-action="notified-task"'+idAttr(n.taskRequest)+'>'+
        content+icon('right',17)+'</button>':'<div class="'+classes+'">'+content+'</div>';
    }).join('')+'</div>':
      blank('bell','Nenhuma notificação','As novidades da equipe aparecem aqui.')));
}
async function openNotifiedTask(id) {
  await refresh();
  if (!own()) return;
  const notice=state.notifications.find(item=>item.taskRequest===id);
  const request=state.requests.find(item=>item.kind===teamDelegation&&item.id===id);
  if (notice&&!notice.seen&&net!=='Offline') {
    void operation('seen',{id:notice.id}).catch(()=>{});
  }
  if (request?.recipient===own()&&request.appointment) return detail(request.appointment);
  if (request) return requestDetail(request);
  openModal('Tarefa indisponível',notice?
    '<p>Outro colaborador já assumiu esta tarefa.</p>':'<p>Esta tarefa não está disponível para sua conta.</p>');
}
function openTaskFromLink() {
  const id=/^#tarefa=([0-9a-f-]{36})$/i.exec(location.hash)?.[1];
  if (!id||!own()) return;
  history.replaceState(null,'',location.pathname+location.search);
  void openNotifiedTask(id).catch(error=>announce(error.message,'error'));
}
function syncPanel() {
  openModal('Conexão e sincronização',
    '<p>Servidor: <strong>'+esc(location.origin)+'</strong></p><p class="subtle">'+esc(net==='Offline'?'Servidor local indisponível. Os dados sincronizados anteriormente estão disponíveis neste dispositivo.':'Sessão conectada ao servidor local.')+'</p>'+
    (queue.length?'<div class="records">'+queue.map(item=>'<div class="queue-item"><strong>'+esc(item.op.data.title || appointments().find(a=>a.id===item.target)?.title || 'Alteração')+'</strong><p class="subtle">'+esc(item.error || 'Aguardando sincronização')+'</p>'+
      (item.error?'<div class="button-row">'+button('review-sync','Revisar alteração','edit','secondary',idAttr(item.op.id))+button('discard-sync','Descartar','close','secondary',idAttr(item.op.id))+'</div>':'')+'</div>').join('')+'</div>':'<p class="subtle">Nenhuma alteração pendente.</p>')+
    '<div class="button-row">'+button('retry-sync','Verificar conexão','network','primary')+'</div>');
}
function profileForm(u) {
  const noFill='data-lpignore="true" data-1p-ignore data-bwignore data-protonpass-ignore="true"';
  const usernameAttrs='required minlength="3" maxlength="40" autocomplete="off" '+noFill;
  const passwordAttrs='type="password" autocomplete="new-password" minlength="4" '+noFill+(u?'':' required');
  openModal(u?'Editar colaborador':'Novo colaborador','<form data-form="user" data-id="'+esc(u?.id||'')+'" class="form-grid" autocomplete="off">'+
    textField('name','Nome',u?.name,'required maxlength="80"')+(u?
      '<div><div class="form-static identity-current"><span>Usuário</span><strong>'+esc(u.username)+'</strong>'+button('change-username','Alterar usuário','','inline')+'</div>'+
      '<div class="identity-editor" hidden>'+textField('username','Usuário',u.username,usernameAttrs+' disabled')+'</div></div>':
      textField('username','Usuário','',usernameAttrs))+
    textField('password',u?'Nova senha (opcional)':'Senha inicial','',passwordAttrs)+
    textField('confirmPassword','Confirmar senha','',passwordAttrs)+
    '<div class="full">'+selectField('role','Perfil de acesso',[['member','Colaborador'],['admin','Administrador']],u?.role || 'member')+'</div>'+
    '<label class="check-label full"><input type="checkbox" name="active"'+checked(u?.active??true)+'> Conta ativa</label>'+
    '<label class="check-label full"><input type="checkbox" name="teamAccess"'+checked(u?.teamAccess??true)+'> Pode consultar agendas da equipe</label>'+endForm()+'</form>');
}
function categoryForm(c) {
  openModal(c?'Editar categoria':'Nova categoria','<form data-form="category" data-id="'+esc(c?.id||'')+'" class="form-grid">'+
    textField('name','Nome',c?.name,'required maxlength="60"')+textField('color','Cor',c?.color || '#0066ff','type="color" required')+endForm()+'</form>');
}
async function systemForm() {
  const d=await api('system');
  openModal('Servidor e backup','<dl class="detail-grid"><div><dt>Endereço atual</dt><dd>'+esc(location.origin)+'</dd></div><div><dt>Fuso horário</dt><dd>'+esc(d.timezone)+'</dd></div><div><dt>Transporte</dt><dd>'+(d.tls?'HTTPS':'HTTP')+'</dd></div><div><dt>Último backup</dt><dd>'+esc(d.last || 'Ainda não executado')+'</dd></div></dl>'+
    '<form class="form-grid" data-form="backupSettings"><div class="full">'+textField('directory','Diretório de backup no servidor',d.directory,'placeholder="Padrão: dados/backups"')+'</div>'+
    textField('days','Retenção (dias)',d.days,'type="number" min="1" max="365" required')+endForm()+'</form>');
}
function download(format) {
  const records=taskSet(own(),appointments());
  const fields=['Título','Cliente','Categoria','Início','Término','Status','Responsável'];
  const csvSafe = x => '"'+String(x||'').replace(/^(?=[=+@\-]|\t|\r|\n)/,"'").replaceAll('"','""')+'"';
  const ical = x => String(x||'').replaceAll('\\','\\\\').replace(/\r?\n/g,'\\n').replace(/[;,]/g,c=>'\\'+c);
  const stamp = x => x.replace(/[-:]/g,'')+'00';
  let content;
  if (format==='csv') {
    content='\uFEFF'+[fields,...records.map(a=>[a.title,a.client,category(a.category).name,a.start,a.end,a.status,person(a.owner)])].map(row=>row.map(csvSafe).join(';')).join('\r\n');
  } else {
    const utc = new Date().toISOString().replace(/[-:]/g,'').slice(0,15)+'Z';
    content=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Alldev//Agenda Alldev//PT-BR','CALSCALE:GREGORIAN',...records.filter(a=>a.start&&a.status!=='Cancelado').flatMap(a=>{
      const end=a.end.length===10 ? civil(addDay(new Date(a.end+'T12:00'),1))+'T00:00' : a.end;
      return ['BEGIN:VEVENT','UID:'+a.id+'@agenda-alldev.local','DTSTAMP:'+utc,'DTSTART:'+stamp(a.start),
        ...(end?['DTEND:'+stamp(end)]:[]),'SUMMARY:'+ical(a.title),'DESCRIPTION:'+ical(a.description),'END:VEVENT'];
    }),'END:VCALENDAR'].join('\r\n')+'\r\n';
  }
  const url=URL.createObjectURL(new Blob([content],{type:format==='csv'?'text/csv;charset=utf-8':'text/calendar;charset=utf-8'}));
  const a=document.createElement('a');
  a.href=url;a.download='agenda-'+civil(new Date())+'.'+format;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
}
async function mark(a, status) {
  if (!a?.writable) throw new Error('Somente o responsável pode alterar este compromisso.');
  if (status==='Cancelado'&&!window.confirm('Cancelar este compromisso?')) return;
  await operation('edit',{ id:a.id,version:a.version,status },{ offline:true });
  modal.close();
  const original=a.status;
  const reversal= !['Cancelado','Concluído'].includes(original) && a.status!=='Aguardando transferência' &&
    !state.requests.some(r=>r.appointment===a.id && !['Recusada','Finalizada'].includes(r.status));
  const undo=reversal?{ label:'Desfazer',run:async()=>{
    try { const current=appointments().find(x=>x.id===a.id);await operation('edit',{ id:a.id,version:current.version,status:original },{ offline:true,confirmable:true });announce('Status restaurado.'); }
    catch(error){announce(error.message,'error');}
  }}:undefined;
  if (status==='Concluído') showCompletion(appointments().find(item=>item.id===a.id)||a,undo);
  else announce('Compromisso cancelado.','ok',undo);
}
async function changeAppointmentStatus(id,status) {
  const appointment=appointments().find(a=>a.id===id);
  if (!canChangeStatus(appointment)) throw new Error('Este agendamento não está disponível para mover.');
  if (status===appointment.status) return;
  if (status==='Concluído'||status==='Cancelado') await mark(appointment,status);
  else {
    await operation('edit',{id,version:appointment.version,status},{offline:true,confirmable:true});
    announce('Status alterado para '+status+'.');
  }
  if (page==='kanban') root.querySelector('.kanban-card[data-id="'+CSS.escape(id)+'"]')
    ?.scrollIntoView({block:'nearest',inline:'nearest',behavior:motionTiming()?'smooth':'instant'});
  if (modal.open && modal.querySelector('[data-change="appointment-status"]')?.dataset.id===id) return detail(id);
}
function navigate(step) {
  if (view==='Mês'&&!teamDayView()) date=monthAt(date,step);
  else date=addDay(date,view==='Semana'&&!teamDayView()?step*7:step);
  mini=monthAt(date);render('.calendar-content');
}
async function action(element,event) {
  const act=element.dataset.action,id=element.dataset.id;
  const appointment=id&&appointments().find(a=>a.id===id);
  const request=id&&state.requests.find(r=>r.id===id);
  if (act!=='event-menu') closeEventMenu();
  switch (act) {
    case 'nav': {
      const fromMenu=sidebarOpen&&matchMedia('(max-width:760px)').matches;
      const timing=page!==id?motionTiming():null;
      const previous=timing&&!fromMenu?root.querySelector('.nav-selection').getBoundingClientRect():null;
      sidebarOpen=false;
      page=id;
      if (id==='team'&&team===own()) team=people(own())[0]?.[0]||own();
      render('.app-main > :is(.workspace,.page-surface)',timing);
      const current=root.querySelector('.nav-link[aria-current="page"]');
      if (fromMenu) root.querySelector('.topbar [data-action="mobile"]').focus();
      else if (!event.detail) current.focus({preventScroll:true});
      moveSelection(current.querySelector('.nav-selection'),previous,timing);
      return;
    }
    case 'view': case 'inbox-tab': {
      const calendar=act==='view';
      if ((calendar?view:inbox)===id) return;
      const timing=motionTiming();
      const previous=timing?element.parentElement.querySelector('.tab-selection').getBoundingClientRect():null;
      if (calendar) view=id;
      else inbox=id;
      render(calendar?'.calendar-content':'.page-results',timing);
      const current=root.querySelector('[data-action="'+act+'"][aria-pressed="true"]');
      if (!event.detail) current.focus({preventScroll:true});
      moveSelection(current.querySelector('.tab-selection'),previous,timing);
      return;
    }
    case 'mobile': return toggleSidebar();
    case 'sidebar-size':
      sidebarPreference=!sidebarIsCompact();
      try { local.set('sidebar-compact',sidebarPreference); } catch { /* The sidebar still works for this session. */ }
      return updateSidebarSize();
    case 'panel': hideSide=!hideSide;return render(hideSide?'.calendar-content':'.right-panel');
    case 'previous': return navigate(-1);
    case 'next': return navigate(1);
    case 'today': date=new Date();mini=monthAt(date);return render('.calendar-content');
    case 'mini-prev': mini=monthAt(mini,-1);return render('.mini-grid');
    case 'mini-next': mini=monthAt(mini,1);return render('.mini-grid');
    case 'pick': case 'open-day': date=new Date(id+'T12:00');mini=monthAt(date);if(act==='open-day')view='Dia';return render('.calendar-content');
    case 'date': return openModal('Ir para data','<form data-form="date" class="form-grid"><div class="full">'+textField('date','Data',civil(date),'type="date" autofocus required')+'</div>'+endForm('Ir para data')+'</form>');
    case 'new': return formAppointment();
    case 'new-column': return openModal('Nova coluna','<p class="modal-lead">O nome da coluna também será um status de agendamento na Agenda.</p>'+
      '<form data-form="appointment-status" class="form-grid"><div class="full">'+textField('name','Nome da coluna','','required autofocus minlength="2" maxlength="48"')+'</div>'+
      endForm('Criar coluna')+'</form>');
    case 'archive-completed-kanban': {
      element.disabled=true;
      try {
        const count=await operation('archiveCompletedKanban',{});
        announce(count===1?'1 cartão retirado do seu Kanban.':count>0?count+' cartões retirados do seu Kanban.':'A coluna Concluído já está vazia.');
      } catch(error) {
        element.disabled=false;
        throw error;
      }
      return;
    }
    case 'assign':
      if (!people(own()).length) throw new Error('Cadastre outro colaborador para atribuir uma atividade.');
      return formAppointment({},undefined,{ assignment:true });
    case 'delegate-team': return formAppointment({},undefined,{delegation:true});
    case 'claim-task':
      element.disabled=true;
      try {
        await operation('claimTask',{id},{confirmable:true});
        modal.close();
        announce('Tarefa assumida e adicionada à sua agenda.');
      } catch(error) {
        if (error.claimed) {modal.close();await refresh();}
        throw error;
      } finally {
        element.disabled=false;
      }
      return;
    case 'slot': {
      const column=element.closest('.day-column');
      const offset=event.detail?Math.floor((event.clientY-element.getBoundingClientRect().top)/Number(column.dataset.scale)/15)*15:0;
      return formAppointment({},id.slice(0,11)+hm(minute(id.slice(11))+Math.max(0,Math.min(45,offset))));
    }
    case 'suggest': {
      const form=element.form;
      const d=form.elements.start.value.slice(0,10)||civil(date), owner=form.elements.owner?.value||own();
      const time=suggested(d,owner===teamOwner?own():owner);
      if (!time) throw new Error('Nenhum horário livre na jornada selecionada.');
      const [start,end]=time;
      form.elements.start.value=start;
      form.elements.endDate.value=end.slice(0,10);
      form.elements.endTime.value=end.slice(11);
      form.elements.unscheduled.checked=false;setUnscheduled(form,false);
      return;
    }
    case 'detail': return detail(id);
    case 'event-menu': return showMenu(element,id);
    case 'edit': case 'reschedule':
      if (!appointment?.writable) throw new Error('Somente o responsável pode editar.');
      formAppointment(appointment);
      if(act==='reschedule') modal.querySelector('[name="start"]').focus();
      return;
    case 'duplicate': return formAppointment(appointment,undefined,{ duplicate:true });
    case 'transfer': return share(appointment,'Transferência');
    case 'invite': return share(appointment,'Convite');
    case 'finish': return mark(appointment,'Concluído');
    case 'cancel': return mark(appointment,'Cancelado');
    case 'request-detail': return requestDetail(request);
    case 'request-note': return openModal('Adicionar observação','<form class="form-grid" data-form="requestNote" data-id="'+esc(id)+
      '"><label class="full">Observação<textarea name="note" rows="3" maxlength="4000" autofocus></textarea></label>'+filesField+endForm('Salvar observação')+'</form>');
    case 'new-team-notice':
      return openModal('Novo recado','<p class="modal-lead">O recado fica visível para toda a equipe.</p>'+
        '<form class="form-grid" data-form="team-notice"><label class="full">Recado<textarea name="message" rows="5" maxlength="2000" required autofocus></textarea></label>'+
        endForm('Publicar recado')+'</form>');
    case 'team-notice': {
      const notice=(state.teamNotices||[]).find(item=>String(item.id)===id);
      if (notice) openModal('Recado',teamNoticeContent(notice));
      return;
    }
    case 'team-notices': {
      const notices=await api('team-notices');
      return openModal('Recados',notices.map(teamNoticeContent).join(''));
    }
    case 'remove-file': {
      const input=element.form.elements.files;
      return setFiles(input,[...input.files].filter((_,index)=>index!==Number(id)));
    }
    case 'reply': return replyForm(request,element.dataset.answer);
    case 'search': return findModal();
    case 'notifications': return notices();
    case 'notified-task': return openNotifiedTask(id);
    case 'seen': await operation('seen',{}); return notices();
    case 'clear-filter': filter={};return render('.page-results');
    case 'user': return profileForm(state.users.find(u=>u.id===id));
    case 'change-username': {
      const form=element.form;
      form.querySelector('.identity-current').hidden=true;
      form.querySelector('.identity-editor').hidden=false;
      form.elements.username.disabled=false;
      form.elements.username.focus();
      return;
    }
    case 'approve-account':
    case 'decline-account':
      if (act==='decline-account'&&!window.confirm('Recusar esta solicitação de conta?')) return;
      await operation('reviewAccount',{id,decision:act==='approve-account'?'approve':'decline'});
      return announce(act==='approve-account'?'Conta aprovada.':'Solicitação recusada.');
    case 'category': return categoryForm(state.categories.find(c=>c.id===id));
    case 'new-customer': return customerForm();
    case 'edit-customer': return customerForm(state.customers.find(customer=>customer.id===id));
    case 'system': return systemForm();
    case 'connection-code': {
      const readable=state.connectionCode.match(/.{1,4}/g).join(' ');
      return openModal('Código do servidor','<p>Envie este código ao colega. Ele pode colar no instalador em Conectar a um servidor existente.</p>'+
        '<label class="connection-value">Código fixo<input id="server-code" readonly value="'+esc(readable)+'"></label>'+
        '<div class="button-row">'+button('copy-connection-code','Copiar código','copy','primary')+'</div>');
    }
    case 'copy-connection-code':
      try {
        await navigator.clipboard.writeText(modal.querySelector('#server-code').value);
        announce('Código copiado.');
      } catch {
        const field=modal.querySelector('#server-code');
        field.focus();
        field.select();
        announce('Use Ctrl+C para copiar o código.');
      }
      return;
    case 'copy-anydesk':
      if (!anyDeskLabel(appointment||{})) throw new Error('Código AnyDesk indisponível.');
      return copyAnyDesk(appointment.anydesk,element);
    case 'copy-company-code': {
      const customer=state.customers.find(item=>item.id===id);
      const entry=(state.companyAccess||[]).find(item=>item.companyKey===companyKey(customer?.name)&&item.code===element.dataset.code);
      if (!entry) throw new Error('Código AnyDesk indisponível.');
      return copyAnyDesk(entry.code,element);
    }
    case 'shutdown':
      return openModal('Encerrar servidor','<p>A Agenda ficará offline para a equipe. Para voltar, abra o atalho Agenda Alldev - Servidor neste computador.</p>'+
        '<div class="button-row">'+button('close','Cancelar')+button('confirm-shutdown','Encerrar servidor','','secondary danger-text')+'</div>');
    case 'confirm-shutdown':
      element.disabled=true;
      try {
        await api('shutdown',{});
        net='Offline';
        render();
        return openModal('Servidor encerrado','<p>Para voltar, abra o atalho Agenda Alldev - Servidor neste computador.</p><div class="button-row">'+button('close','Fechar')+'</div>');
      } catch (error) {
        element.disabled=false;
        throw error;
      }
    case 'backup': {
      const data=await api('backup',{},{ long:true });
      return openModal('Backup criado','<p>Cópia salva no servidor.</p><p class="address">'+esc(data.path)+'</p>');
    }
    case 'password': return openModal('Alterar senha','<form class="form-grid" data-form="password">'+textField('current','Senha atual','','type="password" required autocomplete="current-password"')+
      textField('password','Nova senha','','type="password" minlength="4" required autocomplete="new-password"')+
      textField('confirmPassword','Confirmar nova senha','','type="password" minlength="4" required autocomplete="new-password"')+endForm('Alterar senha')+'</form>');
    case 'export': return download(id);
    case 'logout': await api('logout',{});if(modal.open)modal.close();return refresh();
    case 'server-switch':
      if (queue.length) throw new Error('Sincronize as alterações pendentes antes de trocar de servidor.');
      await api('logout',{});await refresh();loginView='connect';return render('.auth-card');
    case 'connect': loginView='connect';return render('.auth-card');
    case 'register': registrationSent=false;loginView='register';return render('.auth-card');
    case 'login-view': loginView='login';return render('.auth-card');
    case 'retry': return boot();
    case 'sync': return syncPanel();
    case 'retry-sync': await refresh();return syncPanel();
    case 'discard-sync': {
      const item=queue.find(x=>x.op.id===id);
      if (!item || !window.confirm('Descartar esta alteração pendente e os ajustes seguintes do mesmo compromisso?')) return;
      const affected=queue.slice(queue.indexOf(item)).filter(x=>x.target===item.target);
      queue=queue.filter(x=>!affected.includes(x));saveQueue();render();return syncPanel();
    }
    case 'review-sync': {
      const item=queue.find(x=>x.op.id===id);
      if (!item) return;
      const d=item.op.data, original=state.appointments.find(a=>a.id===d.id);
      const nowFields=original?'Versão do servidor: '+original.title+' · '+dateLabel(original.start)+' · '+original.status:'Esse compromisso ainda não existe no servidor.';
      return openModal('Revisar alteração offline','<p>'+esc(item.error)+'</p><p class="preserve">'+esc(nowFields)+'</p><p class="preserve">'+esc('Alteração local: '+JSON.stringify(Object.fromEntries(Object.entries(d).filter(([k])=>!['id','version','confirm'].includes(k))),null,2))+'</p><div class="button-row">'+
        button('reapply-sync','Aplicar alteração revisada','check','primary',idAttr(id))+button('sync','Voltar')+'</div>');
    }
    case 'reapply-sync': {
      if(net==='Offline')throw new Error('Reconecte ao servidor para revisar a alteração.');
      const item=queue.find(x=>x.op.id===id);
      if (!item) return;
      const original=state.appointments.find(a=>a.id===item.target);
      const { op }=item;
      await operation(op.type,{ ...op.data, ...(op.type==='edit'?{ version:original?.version }:{}),confirm:false },{ confirmable:true });
      queue=queue.filter(x=>x!==item);saveQueue();
      render();syncPanel();return refresh();
    }
    case 'close': return modal.close();
  }
}
async function copyAnyDesk(code,element) {
  try {
    await navigator.clipboard.writeText(code);
  } catch {
    const field=document.createElement('textarea');
    field.value=code;
    field.readOnly=true;
    field.className='clipboard-source';
    (modal.open?modal:document.body).append(field);
    field.select();
    try { if (!document.execCommand('copy')) throw new Error('Não foi possível copiar o código AnyDesk.'); }
    finally { field.remove();element.focus(); }
  }
  announce('Código AnyDesk copiado.');
}
async function readFiles(form) {
  const files=[...(form.elements.files?.files || [])];
  if (files.length>6||files.some(f=>f.size>5*1024**2||!f.size)) throw new Error('Selecione até seis arquivos de 5 MB, com conteúdo.');
  return Promise.all(files.map(file=>new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error('Não foi possível ler '+file.name+'.'));
    reader.onload=()=>resolve({name:file.name,content:String(reader.result).split(',')[1]});
    reader.readAsDataURL(file);
  })));
}
function releaseImagePreviews(container) {
  for (const img of container.querySelectorAll('[data-local-image]')) URL.revokeObjectURL(img.src);
}
function renderFileQueue(input) {
  const queue=input.closest('.attachment-field').querySelector('.attachment-queue');
  releaseImagePreviews(queue);
  queue.innerHTML=[...input.files].map((file,index)=>{
    const preview=Object.hasOwn(imageExtensions,file.type)&&file.size<=5*1024**2?
      '<img data-local-image src="'+URL.createObjectURL(file)+'" alt="'+esc(file.name)+'" decoding="async">':'';
    return '<div class="file-pending">'+preview+'<span>'+esc(file.name)+'</span>'+
      iconButton('remove-file','close','Remover '+file.name,idAttr(index))+'</div>';
  }).join('');
}
function setFiles(input,files) {
  const data=new DataTransfer();
  for (const file of files) data.items.add(file);
  input.files=data.files;
  renderFileQueue(input);
}
async function submit(form) {
  const scheduleError=validateScheduleFields(form);
  if (scheduleError) throw new Error(scheduleError);
  const input=new FormData(form), data=Object.fromEntries(input), type=form.dataset.form;
  let newlyCompleted;
  if (['register','user','password'].includes(type) && (data.password||'')!==(data.confirmPassword||''))
    throw new Error('As senhas não coincidem.');
  if (type==='register') {
    await api('register',data);
    registrationSent=true;
    loginView='login';
    render('.auth-card');
    return;
  }
  if (type==='setup' || type==='login') {
    if(type==='setup')await api('setup',data);
    await api('login',{ username:data.username,password:data.password });
    registrationSent=false;
    await refresh();
    if (own()) {connect();openTaskFromLink();}
    return;
  }
  if (type==='connect') {
    let url;
    try { url=new URL(data.url.includes('://')?data.url:'https://'+data.url); } catch { throw new Error('Informe um endereço válido.'); }
    if (!['https:','http:'].includes(url.protocol)||url.username||url.password) throw new Error('Informe um endereço HTTP ou HTTPS válido.');
    local.set('server',url.origin);
    location.assign(url.origin);
    return;
  }
  if (type==='filter') { filter=data;render('.page-results');return; }
  if (type==='date') { date=new Date(data.date+'T12:00');mini=monthAt(date);modal.close();render('.calendar-content');return; }
  if (type==='appointment-status') {
    const status=await operation('appointmentStatus',{name:data.name});
    modal.close();
    const column=root.querySelector('[data-kanban-status="'+CSS.escape(status)+'"]');
    column?.scrollIntoView({block:'nearest',inline:'nearest',behavior:motionTiming()?'smooth':'instant'});
    enterContent(column);
    announce('Coluna criada. O status já está disponível na Agenda.');
    return;
  }
  if (type==='appointment') {
    const d={ ...data,...scheduleValues(data),id:form.dataset.id||uid(),files:await readFiles(form) };
    if (form.dataset.id) {
      d.version=Number(form.dataset.version);
      const completedNow=d.status==='Concluído'&&!completed(appointments().find(item=>item.id===d.id));
      await operation('edit',d,{ offline:true,confirmable:true });
      if (completedNow) newlyCompleted=appointments().find(item=>item.id===d.id);
      if (!newlyCompleted) announce('Compromisso atualizado.');
    } else if (form.dataset.delegation==='true'||d.owner===teamOwner) {
      await operation('send',{...d,kind:teamDelegation});
      inbox='Enviadas';
      announce('Tarefa publicada para a equipe.','ok',page==='inbox'?undefined:{
        label:'Ver enviadas',run:()=>{page='inbox';render('.page-surface');},
      });
    } else if (d.owner!==own()) {
      await operation('send',{ ...d,kind:'Atribuição',recipient:d.owner });
      announce('Atividade enviada para '+person(d.owner)+'.');
    } else if (Number(d.step)>0) {
      await operation('recurrence',{ ...d,step:Number(d.step),count:Number(d.count) },{ confirmable:true });
      announce('Agendamentos recorrentes criados.');
    } else {
      await operation('create',d,{ offline:true,confirmable:true });
      announce('Compromisso criado.');
    }
    if (draftKey) local.remove(draftKey);
  } else if (type==='customer') {
    const names=input.getAll('accessName');
    const accessNames=input.getAll('accessCode').map((code,index)=>({code,name:names[index]}));
    await operation('customer',{...data,accessNames,id:form.dataset.id,version:form.dataset.version});
    customerSearch='';
    announce('Cliente salvo.');
  } else if (type==='share') {
    await operation('send',{ ...data,...scheduleValues(data),appointment:form.dataset.id,version:Number(form.dataset.version),kind:form.dataset.kind,files:await readFiles(form) });
    announce('Solicitação enviada.');
  } else if (type==='reply') {
    const answer=form.dataset.answer;
    await operation('reply',{ id:form.dataset.id,answer,note:data.note,files:await readFiles(form),...(form.dataset.time==='true'?scheduleValues(data):{}) },{ confirmable:true });
    announce(answer==='accept'?'Aceite confirmado.':answer==='decline'?'Solicitação recusada.':'Sugestão enviada.');
  } else if (type==='requestNote') {
    await operation('requestNote',{id:form.dataset.id,note:data.note,files:await readFiles(form)});
    announce('Observação salva.');
  } else if (type==='team-notice') {
    await operation('publishTeamNotice',{message:data.message});
    announce('Recado publicado para a equipe.');
  } else if (type==='settings') {
    if(data.native==='on') {
      if (!window.Notification || await Notification.requestPermission()!=='granted') throw new Error('Permita notificações nas configurações do navegador ou desmarque a opção.');
    }
    await operation('settings',{ ...data,duration:Number(data.duration),days:input.getAll('days').map(Number),native:data.native==='on',sounds:data.sounds==='on',private:data.private==='on' });
    view=state.settings.view;
    announce('Preferências salvas.');
  } else if (type==='user') {
    await operation('user',{ ...data,id:form.dataset.id||undefined,active:data.active==='on',teamAccess:data.teamAccess==='on' });
    await refresh();announce('Colaborador salvo.');
  } else if(type==='category') {
    await operation('category',{ ...data,id:form.dataset.id||undefined });announce('Categoria salva.');
  } else if(type==='backupSettings') {
    await operation('backupSettings',{ ...data,days:Number(data.days) });announce('Configuração de backup salva.');
  } else if(type==='password') {
    await operation('password',data);
    await refresh();announce('Senha atualizada. Entre novamente.');
  }
  if(modal.open)modal.close();
  render();
  if(newlyCompleted) showCompletion(newlyCompleted);
}
root.addEventListener('pointerover',event=>{
  const button=event.target.closest('.nav-link');
  if (event.pointerType==='mouse'&&button&&!button.contains(event.relatedTarget)) showNavHint(button);
});
root.addEventListener('pointerout',event=>{
  const button=event.target.closest('.nav-link');
  if (button&&!button.contains(event.relatedTarget)) hideNavHint();
});
root.addEventListener('focusin',event=>{
  if (event.target.matches('.nav-link:focus-visible')) showNavHint(event.target);
});
root.addEventListener('focusout',event=>{ if (event.target.matches('.nav-link')) hideNavHint(); });
document.addEventListener('click',event=>{
  const element=event.target.closest('[data-action]');
  if (!element) { if(!event.target.closest('.event-menu'))closeEventMenu(true);return; }
  void action(element,event).catch(error=>announce(error.message,'error'));
});
document.addEventListener('submit',event=>{
  const form=event.target;
  if(!form.dataset.form)return;
  event.preventDefault();
  if(form.dataset.busy)return;
  form.dataset.busy='true';
  const submitButton=form.querySelector('[type="submit"]'), output=form.querySelector('.form-error');
  if(submitButton)submitButton.disabled=true;
  if(output)output.hidden=true;
  void submit(form).catch(error=>{
    if(output){output.textContent=error.message;output.hidden=false;}else announce(error.message,'error');
  }).finally(()=>{delete form.dataset.busy;if(submitButton)submitButton.disabled=false;});
});
function saveAppointmentDraft(form) {
  if(draftKey&&form?.dataset.form==='appointment'){
    const data=Object.fromEntries(new FormData(form));delete data.files;try{local.set(draftKey,data);}catch{}
  }
}
document.addEventListener('input',event=>{
  const el=event.target;
  if(el.dataset.change==='kanban-indicator') el.parentElement.style.setProperty('--kanban-status-color',el.value);
  if (['start','endDate','endTime'].includes(el.name)) validateScheduleFields(el.form);
  if(el.id==='search-input')searchResult(el.value);
  if(el.id==='customer-search') {
    customerSearch=el.value;
    root.querySelector('#customer-results').innerHTML=customerRows();
  }
  if(el.form?.dataset.form==='appointment'&&el.name==='client') updateCompanyAccess(el.form);
  if(el.form?.dataset.form==='appointment'&&el.name==='anydesk') {
    delete el.form.dataset.anydeskCompany;
    const entry=companyCodes(el.form.elements.client.value).find(item=>anyDeskKey(item.code)===anyDeskKey(el.value));
    if (entry) {
      el.form.dataset.anydeskCompany=companyKey(el.form.elements.client.value);
      el.form.elements.anydeskName.value=entry.name;
      el.form.dataset.inheritedAnyDeskName='true';
    } else if (el.form.dataset.inheritedAnyDeskName) {
      el.form.elements.anydeskName.value='';
      delete el.form.dataset.inheritedAnyDeskName;
    }
    updateCompanyAccess(el.form);
  }
  if(el.form?.dataset.form==='appointment'&&el.name==='anydeskName') delete el.form.dataset.inheritedAnyDeskName;
  saveAppointmentDraft(el.form);
});
document.addEventListener('change',event=>{
  const el=event.target;
  if(el.dataset.change==='kanban-indicator'){
    const key=kanbanColorsKey();
    local.set(key,{...local.get(key,{}),[el.dataset.status]:el.value});
    el.parentElement.style.setProperty('--kanban-status-color',el.value);
  }
  if (['start','endDate','endTime'].includes(el.name)) validateScheduleFields(el.form);
  if(el.dataset.change==='saved-anydesk'&&el.value){
    el.form.elements.anydesk.value=el.value;
    el.form.elements.anydeskName.value=companyCodes(el.form.elements.client.value).find(entry=>entry.code===el.value)?.name||'';
    el.form.dataset.inheritedAnyDeskName='true';
    el.form.dataset.anydeskCompany=companyKey(el.form.elements.client.value);
    saveAppointmentDraft(el.form);
  }
  if(el.dataset.change==='files')renderFileQueue(el);
  if(['appointment-owner','appointment-category'].includes(el.dataset.change)){
    updateAppointmentDestination(el.form,el.dataset.change==='appointment-category');
    saveAppointmentDraft(el.form);
  }
  if(el.dataset.change==='presence')void operation('settings',{presence:el.value}).catch(error=>announce(error.message,'error'));
  if(el.dataset.change==='team'){team=el.value;render('.calendar-content');}
  if(el.dataset.change==='compare'){compare=el.checked;render('.calendar-content');}
  if(el.dataset.change==='appointment-status'){
    const status=el.value,id=el.dataset.id;
    el.value=appointments().find(a=>a.id===id)?.status||'Agendado';
    void changeAppointmentStatus(id,status).catch(error=>announce(error.message,'error'));
  }
  if(el.dataset.change==='unscheduled')setUnscheduled(el.form,el.checked);
});
document.addEventListener('paste',event=>{
  if (!event.target.matches('textarea')) return;
  const input=event.target.form?.elements.files;
  const images=[...(event.clipboardData?.files||[])].filter(file=>file.type.startsWith('image/'));
  if (!input||!images.length) return;
  event.preventDefault();
  const existing=[...input.files];
  if(existing.length+images.length>6||images.some(file=>!file.size||file.size>5*1024**2)) {
    announce('Selecione até seis arquivos de 5 MB, com conteúdo.','error');
    return;
  }
  const pasted=images.map((image,index)=>new File([image],
    'imagem-colada-'+(existing.length+index+1)+'.'+(imageExtensions[image.type]||'img'),{type:image.type}));
  setFiles(input,[...existing,...pasted]);
});
document.addEventListener('keydown',event=>{
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'&&own()){ event.preventDefault();findModal();return; }
  if(event.key==='Escape'&&activeMenu){event.preventDefault();closeEventMenu(true);return;}
  if(event.key==='Escape'&&navHint.classList.contains('visible')){hideNavHint();return;}
  if(event.key==='Escape'&&sidebarOpen&&!modal.open&&matchMedia('(max-width:760px)').matches){
    event.preventDefault();toggleSidebar();return;
  }
  if(modal.open||event.target.closest('input,select,textarea,[contenteditable]')||!own())return;
  if(event.key.toLowerCase()==='n'&&!event.ctrlKey&&!event.metaKey&&!event.altKey){event.preventDefault();formAppointment();}
  if(event.target.dataset.resize && ['ArrowUp','ArrowDown'].includes(event.key)){
    event.preventDefault();
    const a=appointments().find(x=>x.id===event.target.dataset.resize);
    if(a) void reschedule(a,a.start,localTime(new Date(+new Date(a.end)+(event.key==='ArrowDown'?15:-15)*60000)));
  }
});
modal.addEventListener('click',event=>{if(event.target===modal){const r=modal.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)modal.close();}});
modal.addEventListener('close',()=>{
  if (!modal.open) {draftKey=undefined;releaseImagePreviews(modal);}
});
async function reschedule(a,start,end) {
  if(end&&end<=start){announce('A duração mínima é de 15 minutos.','error');return;}
  if(start===a.start&&end===a.end)return;
  try {
    await operation('edit',{ id:a.id,version:a.version,start,end },{offline:true,confirmable:true});
    announce('Horário atualizado.','ok',{label:'Desfazer',run:async()=>{
      try {const current=appointments().find(x=>x.id===a.id);await operation('edit',{id:a.id,version:current.version,start:a.start,end:a.end},{offline:true,confirmable:true});announce('Horário restaurado.');}
      catch(error){announce(error.message,'error');}
    }});
  } catch(error){announce(error.message,'error');render();}
}
document.addEventListener('dragstart',event=>{
  const kanbanCard=event.target.closest('.kanban-card[draggable="true"]');
  if (kanbanCard) {
    event.dataTransfer.setData(kanbanDragType,kanbanCard.dataset.id);
    event.dataTransfer.effectAllowed='move';
    requestAnimationFrame(()=>kanbanCard.classList.add('dragging'));
    return;
  }
  const card=event.target.closest('.event-card[draggable]');
  if(!card||event.target.closest('[data-resize]'))return;
  const offset=Number(card.closest('.day-column').dataset.scale);
  const grab=Math.round((event.clientY-card.getBoundingClientRect().top)/offset/15)*15;
  event.dataTransfer.setData('text/plain',JSON.stringify({ id:card.dataset.id,grab }));
  event.dataTransfer.effectAllowed='move';
  requestAnimationFrame(()=>card.classList.add('dragging'));
});
document.addEventListener('dragover',event=>{
  if (event.dataTransfer.types.includes(kanbanDragType)){
    const target=event.target.closest('[data-kanban-status]');
    const previous=root.querySelector('.kanban-column.drop-ready');
    if (previous!==target) previous?.classList.remove('drop-ready');
    if (target) {
      event.preventDefault();
      event.dataTransfer.dropEffect='move';
      target.classList.add('drop-ready');
    }
    return;
  }
  const column=event.target.closest('.day-column[data-editable="true"]');
  if(column&&document.querySelector('.event-card.dragging')){event.preventDefault();event.dataTransfer.dropEffect='move';}
});
document.addEventListener('dragend',()=>{
  root.querySelector('.event-card.dragging,.kanban-card.dragging')?.classList.remove('dragging');
  root.querySelector('.kanban-column.drop-ready')?.classList.remove('drop-ready');
});
document.addEventListener('drop',event=>{
  if (event.dataTransfer.types.includes(kanbanDragType)){
    const target=event.target.closest('[data-kanban-status]');
    if (!target) return;
    event.preventDefault();
    root.querySelector('.kanban-card.dragging')?.classList.remove('dragging');
    target.classList.remove('drop-ready');
    void changeAppointmentStatus(event.dataTransfer.getData(kanbanDragType),target.dataset.kanbanStatus)
      .catch(error=>announce(error.message,'error'));
    return;
  }
  const column=event.target.closest('.day-column[data-editable="true"]');
  if(!column||!document.querySelector('.event-card.dragging'))return;
  event.preventDefault();
  let data;
  try{data=JSON.parse(event.dataTransfer.getData('text/plain'));}catch{return;}
  const a=appointments().find(x=>x.id===data.id);
  if(!a?.writable)return;
  const min=Math.round((event.clientY-column.getBoundingClientRect().top)/Number(column.dataset.scale)/15)*15+Number(column.dataset.first)-data.grab;
  const start=column.dataset.day+'T'+hm(Math.max(0,Math.min(1425,min)));
  document.querySelector('.event-card.dragging')?.classList.remove('dragging');
  const end=a.end ? localTime(new Date(+new Date(start)+(+new Date(a.end)-+new Date(a.start)))) : '';
  void reschedule(a,start,end);
});
document.addEventListener('pointerdown',event=>{
  const handle=event.target.closest('[data-resize]');
  if(!handle)return;
  event.preventDefault();const card=handle.closest('.event-card'), a=appointments().find(x=>x.id===handle.dataset.resize);
  if(!a)return;
  resize={ card,a,start:event.clientY,px:card.getBoundingClientRect().height,scale:Number(card.closest('.day-column').dataset.scale),delta:0 };
  handle.setPointerCapture(event.pointerId);
});
document.addEventListener('pointermove',event=>{
  if(!resize)return;
  resize.delta=Math.round((event.clientY-resize.start)/resize.scale/15)*15;
  resize.card.style.setProperty('--height',Math.max(25,resize.px+resize.delta*resize.scale)+'px');
});
function endResize(commit) {
  if(!resize)return;
  const {a,delta}=resize;resize=null;render();
  if(commit&&delta)void reschedule(a,a.start,localTime(new Date(+new Date(a.end)+delta*60000)));
}
document.addEventListener('pointerup',()=>endResize(true));
document.addEventListener('pointercancel',()=>endResize(false));
window.addEventListener('online',()=>{ if (own())void refresh(); });
window.addEventListener('resize',hideNavHint);
window.addEventListener('scroll',hideNavHint,{capture:true,passive:true});
window.addEventListener('focus',()=>{ if (own())void refresh(); });
window.addEventListener('hashchange',openTaskFromLink);
async function boot() {
  try {
    const health=await api('health');
    loginView=health.setup?'setup':'login';
    if(health.setup){net='Conectado';render();return;}
    await refresh();
    if(own()){connect();openTaskFromLink();}
  } catch(error) {
    if(error.offline){loginView='connect';await refresh();if(own())connect();}
    else{loginView='connect';render();announce(error.message,'error');}
  }
}
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
setInterval(tick,20000);
void boot();
