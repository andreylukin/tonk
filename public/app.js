const $ = (id) => document.getElementById(id);
const paths = {
  plus: ['M12 5v14','M5 12h14'],
  chat: ['M21 11.5a8.3 8.3 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.3 8.3 0 0 1-3.8-.9L3 21l1.9-5.7a8.3 8.3 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.3 8.3 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z'],
  tasks: ['M9 5h11M9 12h11M9 19h11','m3 5 1 1 2-2m-3 8 1 1 2-2m-3 8 1 1 2-2'],
  memory: ['M12 3v18','M12 5C8 0 3 5 5 9c-5 3-1 9 3 8 0 4 4 4 4 1','M12 5c4-5 9 0 7 4 5 3 1 9-3 8 0 4-4 4-4 1','M5 9c2-1 4 0 4 2m10-2c-2-1-4 0-4 2M8 17c0-2 1-3 2-3m6 3c0-2-1-3-2-3'],
  history: ['M3 12a9 9 0 1 0 2.7-6.4L3 8','M3 3v5h5','M12 7v5l3 2'],
  settings: ['m9 3-1 3-3 1-2 3 2 2v3l3 2 1 4h6l1-4 3-2v-3l2-2-2-3-3-1-1-3H9Z','M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'],
  menu: ['M4 6h16M4 12h16M4 18h16'],
  panel: ['M4 4h16v16H4V4Z','M15 4v16'],
  spark: ['m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z'],
  clock: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z','M12 7v5l3 2'],
  send: ['m22 2-7 20-4-9-9-4L22 2Z','m22 2-11 11'],
  close: ['m6 6 12 12M6 18 18 6'],
  plug: ['M9 3v5m6-5v5M6 8h12v3a6 6 0 0 1-12 0V8Z','M12 17v4'],
  branch: ['M6 3v12a4 4 0 0 0 4 4h2','M18 9v2a4 4 0 0 1-4 4H6','M9 5a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm12 1a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm-3 13a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'],
  search: ['M19 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z','m17 15 5 5'],
  refresh: ['M20 7a9 9 0 1 0 1 8','M20 2v6h-6'],
  terminal: ['m4 6 6 6-6 6','M13 18h7'],
  check: ['m5 12 4 4L19 6'],
  pause: ['M8 5v14M16 5v14'],
  alert: ['M12 8v4m0 4h.01','m10 3-9 16h22L14 3h-4Z'],
  edit: ['m16 3 5 5L9 20l-6 1 1-6L16 3Z','m13 6 5 5'],
  trash: ['M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15','M10 10v7m4-7v7'],
  leaf: ['M20 3c0 13-3 18-10 18a7 7 0 0 1-7-7C3 7 7 3 20 3Z','M3 21 15 9'],
  compass: ['M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z','m16 8-3 5-5 3 3-5 5-3Z'],
  file: ['M14 2H5v20h14V7l-5-5Z','M14 2v6h5M8 12h8m-8 4h8'],
};
function icon(name) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.6','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) node.setAttribute(key, value);
  for (const d of paths[name] || paths.file) { const p = document.createElementNS(node.namespaceURI, 'path'); p.setAttribute('d', d); node.append(p); }
  return node;
}
document.querySelectorAll('[data-icon]').forEach((node) => node.replaceWith(icon(node.dataset.icon)));
function el(tag, className, text) { const n = document.createElement(tag); if (className) n.className = className; if (text != null) n.textContent = text; return n; }
function button(text, className, onClick, iconName) { const n = el('button', className); n.type = 'button'; if (iconName) n.append(icon(iconName)); if (text) n.append(document.createTextNode(text)); n.addEventListener('click', onClick); return n; }
function dateLabel(value, precise = false) { if (!value) return ''; const date = new Date(value); if (Number.isNaN(+date)) return ''; return new Intl.DateTimeFormat(undefined, precise ? {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'} : {month:'short',day:'numeric'}).format(date); }
function clockLabel(value) { if (!value) return ''; const date = new Date(value); return Number.isNaN(+date) ? '' : new Intl.DateTimeFormat(undefined, {hour:'numeric',minute:'2-digit'}).format(date); }
function setHidden(node, hidden) { node.classList.toggle('hidden', hidden); }
function toast(message, error = false) { const n = el('div', `toast${error ? ' error' : ''}`, message); $('toast-region').append(n); setTimeout(() => n.remove(), error ? 7000 : 4000); }
async function api(path, options = {}) {
  const response = await fetch(path, {credentials:'same-origin',...options,headers:{'Content-Type':'application/json',...options.headers},body:options.body == null ? undefined : JSON.stringify(options.body)});
  let payload; try { payload = await response.json(); } catch { payload = {}; }
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}).`);
  return payload;
}
let state = {conversations:[],messages:[],tasks:[],memories:[],events:[],settings:{},capabilities:{},stats:{}};
let activeConversation = localStorage.getItem('tonk.conversation') || null;
let activeView = ['chat','tasks','memory','history'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'chat';
let taskFilter = 'all';
let refreshing = false, refreshAgain = false, connectedOnce = false, submitting = false;
let snapshotData = [], snapshotLoaded = false;
let replyTarget = null, dismissedReplyTarget = null;
const replyDrafts = new Map();

async function refresh() {
  if (refreshing) { refreshAgain = true; return; }
  refreshing = true;
  try {
    const next = await api('/api/state' + (activeConversation ? `?conversationId=${encodeURIComponent(activeConversation)}` : ''));
    state = {...state,...next,settings:{...state.settings,...next.settings},capabilities:{...state.capabilities,...next.capabilities},stats:{...state.stats,...next.stats}};
    for (const field of ['conversations','messages','tasks','memories','events']) if (!Array.isArray(state[field])) state[field] = [];
    if (!activeConversation || !state.conversations.some(c => c.id === activeConversation)) activeConversation = next.conversationId || state.conversations[0]?.id || null;
    if (activeConversation) localStorage.setItem('tonk.conversation', activeConversation);
    connectedOnce = true;
    render();
  } catch (err) {
    if (!connectedOnce) { $('chat-messages').replaceChildren(empty('plug','tonk is starting up.','The local service isn’t responding yet. It will reconnect automatically.')); }
    markConnection(false);
  } finally {
    refreshing = false;
    if (refreshAgain) { refreshAgain = false; refresh(); }
  }
}
function markConnection(connected) {
  $('connection-dot').className = `status-light ${connected ? 'connected' : 'disconnected'}`;
  $('connection-label').textContent = connected ? 'Service is running' : 'Reconnecting…';
  setHidden($('offline-banner'), connected);
}
function setView(view) {
  activeView = view;
  location.hash = view;
  document.querySelectorAll('.view').forEach(n => setHidden(n, n.id !== `${view}-view`));
  document.querySelectorAll('[data-view]').forEach(n => { n.classList.toggle('selected',n.dataset.view === view); n.setAttribute('aria-current', n.dataset.view === view ? 'page' : 'false'); });
  $('page-label').textContent = {chat:'Chat',tasks:'Tasks',memory:'Memory',history:'History'}[view];
  setHidden($('toggle-activity'),view !== 'chat');
  $('app').classList.remove('sidebar-open');
  if (view === 'history' && !snapshotLoaded) loadHistory();
  if (view === 'chat') requestAnimationFrame(() => $('message-input').focus({preventScroll:true}));
}
function render() {
  updateReplyContext();
  renderNavigation(); renderMessages(); renderTasks(); renderMemories(); renderEvents();
  const configured = state.capabilities.configured ?? state.settings.hasApiKey;
  setHidden($('model-notice'), Boolean(configured));
  $('model-label').textContent = configured ? state.settings.model || 'Model connected' : 'No model connected';
  $('model-label').title = state.settings.model || '';
  const active = state.tasks.filter(t => ['queued','running'].includes(t.status));
  const running = state.tasks.filter(t => t.status === 'running').length;
  const waiting = state.tasks.filter(t => t.status === 'waiting').length;
  const summary = running ? `${running} worker${running === 1 ? '' : 's'} on it` : waiting ? `${waiting} task${waiting === 1 ? '' : 's'} waiting` : active.length ? 'Work is queued' : 'Ready when you are';
  $('workers-pill').querySelector('span').textContent = summary;
  $('workers-pill').classList.toggle('working', running > 0);
  $('task-count').textContent = state.tasks.filter(t => !['completed','cancelled'].includes(t.status)).length;
  $('memory-count').textContent = state.memories.length;
}
function updateReplyContext() {
  const waiting=state.tasks.filter(t=>t.conversationId===activeConversation&&t.status==='waiting'&&t.question);
  if(replyTarget&&!waiting.some(t=>t.id===replyTarget))replyTarget=null;
  if(!replyTarget&&waiting.length===1&&waiting[0].id!==dismissedReplyTarget)replyTarget=waiting[0].id;
  const task=waiting.find(t=>t.id===replyTarget);
  setHidden($('reply-context'),!task);
  $('reply-question').textContent=task?.question||'';
  $('message-input').placeholder=task?'Your answer…':'Tell tonk what you need…';
  $('schedule-button').disabled=Boolean(task);
  if(task){$('schedule-input').value='';setHidden($('schedule-field'),true);}
}
function selectReply(id){replyTarget=id;dismissedReplyTarget=null;setView('chat');updateReplyContext();$('message-input').focus();}
function renderNavigation() {
  const list = $('conversation-list'); list.replaceChildren();
  if (!state.conversations.length) list.append(el('p','sidebar-empty','A fresh start. Make it a good one.'));
  for (const conversation of state.conversations) {
    const item = button(conversation.title || 'New conversation', `conversation-item${conversation.id === activeConversation ? ' active' : ''}`, () => { activeConversation = conversation.id; replyTarget=null; dismissedReplyTarget=null;updateReplyContext();localStorage.setItem('tonk.conversation',activeConversation); setView('chat'); refresh(); });
    item.title = conversation.title || 'New conversation'; list.append(item);
  }
}
function empty(iconName, title, description) { const box = el('div','collection-empty'); box.append(icon(iconName),el('h3','',title),el('p','',description)); return box; }
function welcome() {
  const box = el('div','welcome'); const mascot = el('div','welcome-mascot'); const image = el('img'); image.src='/tank.svg'; image.alt=''; mascot.append(image);
  box.append(mascot,el('p','welcome-eyebrow','A LITTLE TANK. A LOT OF FOLLOW-THROUGH.'),el('h1','','What can I take off your plate?'),el('p','welcome-description','A personal agent that remembers, keeps working, and comes back when it needs you.'));
  const cards = el('div','starter-grid');
  const starters = [
    {title:'Get to know me',subtitle:'A little context goes a long way.',icon:'memory',prompt:'Ask me a few questions about my work and preferences, then remember what matters.'},
    {title:'Put a plan in motion',subtitle:'Turn a big idea into next steps.',icon:'leaf',prompt:'Help me turn a goal into a concrete plan. Ask what I want to achieve before starting.'},
    {title:'Take a closer look',subtitle:'Explore a topic from every angle.',icon:'compass',prompt:'Help me research a topic. Ask me what I want to understand, then explore different angles in parallel.'},
  ];
  for (const starter of starters) { const card = button('', 'starter-card', () => { $('message-input').value = starter.prompt; resizeComposer(); $('message-input').focus(); }); const text = el('div'); text.append(el('strong','',starter.title),el('small','',starter.subtitle)); card.append(icon(starter.icon),text); cards.append(card); }
  box.append(cards); return box;
}
function appendInline(target, text) {
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let cursor = 0, match;
  while ((match = pattern.exec(text))) {
    target.append(document.createTextNode(text.slice(cursor,match.index)));
    if (match[0][0] === '`') target.append(el('code','',match[0].slice(1,-1)));
    else if (match[0].startsWith('**')) target.append(el('strong','',match[0].slice(2,-2)));
    else { const a = el('a','',match[2]); a.href = match[3]; a.target='_blank'; a.rel='noopener noreferrer'; target.append(a); }
    cursor = pattern.lastIndex;
  }
  target.append(document.createTextNode(text.slice(cursor)));
}
function renderText(text) {
  const wrapper = el('div','message-body'); const chunks = String(text ?? '').split(/```[^\n]*\n?/);
  chunks.forEach((chunk,index) => {
    if (index % 2) { const pre = el('pre'); pre.append(el('code','',chunk.replace(/\n$/,''))); wrapper.append(pre); }
    else { const parts = chunk.split(/\n\s*\n/); for (const part of parts) { if (!part.trim()) continue; const p = el('p'); appendInline(p,part.trim()); wrapper.append(p); } }
  });
  return wrapper;
}
let messageFingerprint = '';
function renderMessages() {
  const messages = state.messages.filter(m => !m.conversationId || m.conversationId === activeConversation);
  const running = state.tasks.filter(t => t.conversationId === activeConversation && ['running','queued'].includes(t.status));
  const fingerprint = JSON.stringify([activeConversation,messages,state.tasks.filter(t=>t.conversationId===activeConversation).map(t=>[t.id,t.status,t.question])]);
  if (fingerprint === messageFingerprint) return;
  messageFingerprint = fingerprint;
  const scroll = $('chat-scroll'); const wasAtBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 100;
  const list = $('chat-messages'); list.replaceChildren();
  if (!messages.length) list.append(welcome());
  for (const message of messages) {
    if (message.role === 'tool' || message.role === 'system') continue;
    const user = message.role === 'user';
    const entry = el('article',`message ${user ? 'user' : 'assistant'}`);
    const head = el('div','message-header'); const avatar = el('span',`message-avatar${user ? '' : ' tonk'}`,user ? 'Y' : '');
    if (!user) { const img = el('img');img.src='/tank.svg';img.alt='';avatar.append(img); }
    const time = el('time','',clockLabel(message.createdAt)); if (message.createdAt) time.dateTime=message.createdAt;
    head.append(avatar,el('strong','',user ? 'You' : 'tonk'),time);
    entry.append(head,renderText(message.content)); list.append(entry);
    const pending=state.tasks.find(t=>t.id===message.taskId&&t.status==='waiting'&&t.question===message.content);
    if(pending)entry.append(button('Answer this question','message-reply',()=>selectReply(pending.id),'chat'));
  }
  if (running.length) { const line = el('div','working-line'); const dots = el('span','working-dots'); for(let i=0;i<3;i++) dots.append(el('i')); line.append(dots,document.createTextNode(running.some(t=>t.status==='running') ? 'On it. You can keep chatting.' : 'Queued up and ready to roll.')); list.append(line); }
  if (wasAtBottom || submitting) requestAnimationFrame(() => { scroll.scrollTop = scroll.scrollHeight; });
}
function taskStatus(task) {
  const label = {queued:task.scheduledAt ? 'Scheduled' : 'Queued',running:'Working',waiting:task.question ? 'Needs you' : 'Waiting',completed:'Completed',failed:'Needs attention',cancelled:'Cancelled',interrupted:'Interrupted',paused:'Paused'}[task.status] || task.status;
  const node = el('span',`task-status ${task.status}`); node.append(icon({running:'spark',completed:'check',waiting:'pause',failed:'alert',interrupted:'alert',cancelled:'close'}[task.status] || 'clock'),document.createTextNode(label)); return node;
}
function verificationBadge(task) {
  if (!task.verification || task.verification === 'unchecked') return null;
  const label = {check_passed:'Check passed',check_failed:'Check failed',stale:'Evidence needs a fresh check'}[task.verification] || task.verification;
  const badge = el('span', `verification-badge ${task.verification}`);
  badge.append(icon(task.verification === 'check_passed' ? 'check' : 'alert'),document.createTextNode(label));
  badge.title = task.verification === 'check_passed' ? 'A recorded check passed. This is evidence for what was checked, not a proof of every claim.' : 'Review the recorded evidence before relying on this outcome.';
  return badge;
}
function taskCard(task) {
  const card=el('article','task-card'); const top=el('div','task-card-top'); const time=el('time','',clockLabel(task.createdAt)); time.title=dateLabel(task.createdAt,true); top.append(taskStatus(task),time);
  card.append(top,button(task.title || task.prompt?.slice(0,100) || 'Untitled task','task-title-button',()=>openTask(task.id)));
  const verification=verificationBadge(task);if(verification)card.append(verification);
  if (task.parentId) card.append(el('p','task-card-result','Delegated work'));
  if (task.scheduledAt && task.status === 'queued') card.append(el('p','task-card-result',`Starts ${dateLabel(task.scheduledAt,true)}`));
  if (task.question && task.status === 'waiting') {
    const box=el('div','question-box',task.question); const form=el('form','question-form'); const input=el('input'); input.placeholder='Your answer…'; input.required=true; input.dataset.replyTask=task.id; input.setAttribute('aria-label','Answer tonk’s question'); input.value=replyDrafts.get(task.id) || ''; input.addEventListener('input',()=>replyDrafts.set(task.id,input.value));
    const submit=el('button','','Reply');submit.type='submit';form.append(input,submit);
    form.addEventListener('submit',async(e)=>{ e.preventDefault();const content=input.value.trim();if(!content)return;submit.disabled=true;try{await api(`/api/tasks/${encodeURIComponent(task.id)}/reply`,{method:'POST',body:{content}});replyDrafts.delete(task.id);toast('Answer sent. Back to it.');await refresh();}catch(err){toast(err.message,true);}finally{submit.disabled=false;}});box.append(form);card.append(box);
  } else if (task.error || task.result || task.waitReason) card.append(el('p','task-card-result',task.error || task.result || task.waitReason));
  const actions=el('div','task-card-actions');
  actions.append(button('Details','',()=>openTask(task.id)));
  if (['failed','interrupted','paused'].includes(task.status)) actions.append(button('Resume','resume-button',()=>taskAction(task.id,'resume')));
  if (!['completed','cancelled','failed'].includes(task.status)) actions.append(button('Cancel','',()=>taskAction(task.id,'cancel')));
  card.append(actions);return card;
}
let tasksFingerprint = '';
function renderTasks() {
  const fingerprint=JSON.stringify([state.tasks,taskFilter]);if(fingerprint===tasksFingerprint)return;tasksFingerprint=fingerprint;
  const focused=document.activeElement;const focusedTask=focused?.dataset?.replyTask;const focusedContainer=focusedTask?focused.closest('[id]')?.id:null;const selection=focusedTask?[focused.selectionStart,focused.selectionEnd]:null;
  const activity=$('activity-tasks'); const active=state.tasks.filter(t=>!['completed','cancelled'].includes(t.status)); $('activity-count').textContent=active.length;activity.replaceChildren();
  if (!active.length) { const empty=el('div','activity-empty');const orbit=el('div','empty-orbit');orbit.append(icon('leaf'));empty.append(orbit,el('h3','','A little breathing room.'),el('p','','Tasks will appear here as we put things in motion.'));activity.append(empty); }
  else for(const task of active.slice(0,12))activity.append(taskCard(task));
  const all=$('all-tasks');all.replaceChildren();const filtered=state.tasks.filter(t=>taskFilter==='all'||(taskFilter==='active'&&['queued','running','waiting'].includes(t.status))||(taskFilter==='waiting'&&t.status==='waiting')||taskFilter===t.status);
  if(!filtered.length)all.append(empty('tasks',taskFilter==='all'?'Your first task is one message away.':'Nothing here right now.',taskFilter==='all'?'Tell tonk what you want done. It will keep track of the work from here.':'As work moves along, the matching tasks will appear here.'));
  for(const task of filtered)all.append(taskCard(task));
  if(focusedTask&&focusedContainer){const container=$(focusedContainer);const replacement=container&&[...container.querySelectorAll('input[data-reply-task]')].find(n=>n.dataset.replyTask===focusedTask);if(replacement){replacement.focus({preventScroll:true});replacement.setSelectionRange(...selection);}}
}
async function taskAction(id,action) { const task=state.tasks.find(t=>t.id===id);if(action==='resume'&&task?.status==='interrupted'&&!confirm('This task was interrupted. Review its commands for actions that may already have happened before resuming. Resume this task?'))return;try { await api(`/api/tasks/${encodeURIComponent(id)}/${action}`,{method:'POST',body:{}});toast(action==='cancel'?'Task cancelled.':'Task resumed.');await refresh();if($('task-dialog').open)openTask(id); } catch(err){toast(err.message,true);} }
function renderMemories() {
  const query=$('memory-search').value.toLowerCase().trim();const memories=state.memories.filter(m=>`${m.title} ${m.content} ${(m.tags||[]).join(' ')}`.toLowerCase().includes(query));const list=$('memory-list');list.replaceChildren();
  if(!memories.length){list.append(empty('memory',query?'No matching memories.':'The start of a long memory.',query?'Try a different word or phrase.':'Tell tonk about your preferences, your projects, or how you like things done. You can add a memory here, too.'));return;}
  for(const memory of memories){
    const card=el('article','memory-card');const head=el('div','memory-card-head');const actions=el('div','memory-actions');
    const edit=button('','icon-button',()=>openMemory(memory),'edit');edit.setAttribute('aria-label',`Edit ${memory.title}`);
    const remove=button('','icon-button',()=>deleteMemory(memory),'trash');remove.setAttribute('aria-label',`Delete ${memory.title}`);
    actions.append(edit,remove);head.append(el('h3','',memory.title),actions);card.append(head,el('p','memory-card-content',memory.content));
    const footer=el('div','memory-card-footer');const tags=el('div','memory-tags');for(const tag of memory.tags||[])tags.append(el('span','tag',tag));const time=el('time','',dateLabel(memory.updatedAt));time.title=dateLabel(memory.updatedAt,true);footer.append(tags,time);card.append(footer);list.append(card);
  }
}
function eventLabel(type) { return String(type||'Event').replace(/[._-]/g,' ').replace(/^\w/,m=>m.toUpperCase()); }
function detailText(detail) { if(typeof detail==='string')return detail;if(detail==null)return ''; if(detail.message)return String(detail.message); if(detail.command)return String(detail.command); if(detail.title)return String(detail.title);return Object.entries(detail).map(([k,v])=>`${k}: ${typeof v==='object'?JSON.stringify(v):v}`).join(' · '); }
function renderEvents() {
  const list=$('event-list');list.replaceChildren();if(!state.events.length){list.append(empty('history','A clean slate.','As tonk works, the decisions and outcomes will be recorded here.'));return;}
  for(const event of [...state.events].sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))).slice(0,100)){
    const row=el('article','event-row');const symbol=el('div','event-symbol');symbol.append(icon(/memory/.test(event.type)?'memory':/command/.test(event.type)?'terminal':/complete/.test(event.type)?'check':/fail/.test(event.type)?'alert':'branch'));const info=el('div','event-info');info.append(el('h3','',eventLabel(event.type)));const detail=detailText(event.detail);if(detail)info.append(el('p','',detail));info.append(el('time','',dateLabel(event.createdAt,true)));row.append(symbol,info);list.append(row);
  }
}
async function loadHistory() {
  const list=$('snapshot-list');list.replaceChildren(el('p','section-description','Reading snapshots…'));
  try{const result=await api('/api/history');snapshotData=Array.isArray(result)?result:result.snapshots||result.commits||result.history||[];snapshotLoaded=true;list.replaceChildren();
    if(!snapshotData.length)list.append(el('p','section-description','Your first snapshot will appear after memory changes or a command runs.'));
    for(const snapshot of snapshotData.slice(0,50)){const card=el('div','snapshot-card');const head=el('div','snapshot-card-head');const hash=snapshot.hash||snapshot.sha||snapshot.id||'';head.append(el('code','',hash.slice(0,8)),el('time','',dateLabel(snapshot.createdAt||snapshot.date,true)));card.append(head,el('p','',snapshot.message||snapshot.subject||'Workspace snapshot'));list.append(card);}
  }catch(err){list.replaceChildren(el('p','section-description',err.message));}
}
async function openTask(id) {
  const dialog=$('task-dialog');if(!dialog.open)dialog.showModal();$('task-detail-content').replaceChildren(el('p','modal-description','Loading task…'));
  try{
    const data=await api(`/api/tasks/${encodeURIComponent(id)}`);const task=data.task||data;$('task-dialog-title').textContent=task.title||'Task details';const body=$('task-detail-content');body.replaceChildren(taskStatus(task),el('p','task-detail-prompt',task.prompt||''));const verification=verificationBadge(task);if(verification)body.append(verification);
    if(task.question&&task.status==='waiting')body.append(taskCard(task));
    if(task.result||task.error){const section=el('section','task-detail-section');section.append(el('h3','',task.error?'What needs attention':'Outcome'),renderText(task.result||task.error));section.querySelector('.message-body').style.marginLeft='0';body.append(section);}
    if(data.files?.length){const section=el('section','task-detail-section');section.append(el('h3','','Files from this task'));const files=el('div','artifact-list');for(const file of data.files){const link=el('a','artifact-link');link.href=`/api/tasks/${encodeURIComponent(id)}/files?path=${encodeURIComponent(file.path)}`;link.download=file.path.split('/').at(-1);link.append(icon('file'),el('span','',file.path));if(Number.isFinite(file.size))link.append(el('small','',file.size<1024?`${file.size} B`:`${(file.size/1024).toFixed(1)} KB`));files.append(link);}section.append(files);body.append(section);}
    if(task.status==='interrupted')body.append(el('p','interrupted-note','The service stopped while this task was active. Check the command history for actions that may already have happened before resuming.'));
    const commands=data.commands||[];
    if(commands.length){const section=el('section','task-detail-section');section.append(el('h3','','Commands & evidence'));for(const command of commands){const block=el('div','command-block');const title=el('div','command-title');title.append(el('span','',command.exitCode!=null?`Exit ${command.exitCode}`:command.status||'Command'),el('time','',dateLabel(command.createdAt||command.startedAt,true)));block.append(title,el('pre','',command.command||command.input||''));if(command.output||command.stdout||command.stderr)block.append(el('pre','command-output',command.output||[command.stdout,command.stderr].filter(Boolean).join('\n')));section.append(block);}body.append(section);}
    const footer=el('div','modal-footer');if(['failed','interrupted','paused'].includes(task.status))footer.append(button('Resume task','primary-button',()=>taskAction(task.id,'resume')));if(!['completed','cancelled','failed'].includes(task.status))footer.append(button('Cancel task','text-button',()=>taskAction(task.id,'cancel')));if(footer.children.length)body.append(footer);
  }catch(err){$('task-detail-content').replaceChildren(el('p','form-error',err.message));}
}
function openMemory(memory={}) {$('memory-dialog-title').textContent=memory.id?'Fine-tune a memory.':'Add a little context.';$('memory-id').value=memory.id||'';$('memory-title').value=memory.title||'';$('memory-content').value=memory.content||'';$('memory-tags').value=(memory.tags||[]).join(', ');$('memory-error').textContent='';$('memory-dialog').showModal();}
async function deleteMemory(memory){if(!confirm(`Remove “${memory.title}” from current memory? Its Git history remains.`))return;try{await api(`/api/memories/${encodeURIComponent(memory.id)}`,{method:'DELETE'});toast('Memory removed.');snapshotLoaded=false;await refresh();}catch(err){toast(err.message,true);}}
function openSettings(){const s=state.settings;$('provider-input').value=s.provider||'openai';$('model-input').value=s.model||'';$('base-url-input').value=s.baseUrl||'';$('api-key-input').value='';$('api-key-input').placeholder=s.hasApiKey?'Saved — leave blank to keep':'Paste your API key';$('key-status').textContent=s.hasApiKey?'Already connected':'';$('backend-input').value=s.backend||'native';$('workers-input').value=s.maxWorkers||3;$('settings-error').textContent='';updateBackendNote();const cap=$('capability-list');cap.replaceChildren();for(const [name,key] of [['Git history','git'],['Unkernel','unkernel'],['Browser','browser']]){const available=Boolean(state.capabilities[key]);const badge=el('span',`capability-badge${available?'':' unavailable'}`);badge.append(icon(available?'check':'close'),document.createTextNode(`${name} ${available?'available':'not installed'}`));cap.append(badge);} $('settings-dialog').showModal();}
function updateBackendNote(){$('backend-note').textContent=$('backend-input').value==='unkernel'?'Unkernel runs Linux in WebAssembly. Install the optional backend before selecting it. Connected services still run through the host.':'Local Bash runs commands with your user’s access. Use a dedicated workspace for your agent.';}
function resizeComposer(){const input=$('message-input');input.style.height='auto';input.style.height=`${Math.min(input.scrollHeight,220)}px`;}
async function newConversation(){try{const result=await api('/api/conversations',{method:'POST',body:{}});activeConversation=result.id||result.conversation?.id;if(!activeConversation)throw new Error('Could not create the conversation.');replyTarget=null;dismissedReplyTarget=null;updateReplyContext();localStorage.setItem('tonk.conversation',activeConversation);messageFingerprint='';setView('chat');await refresh();$('message-input').focus();}catch(err){toast(err.message,true);}}

$('chat-form').addEventListener('submit',async(e)=>{
  e.preventDefault();const content=$('message-input').value.trim();if(!content||submitting)return;
  if(!(state.capabilities.configured??state.settings.hasApiKey)){openSettings();toast('Connect a model first. Your message is still here.');return;}
  const scheduledValue=$('schedule-input').value;let scheduledAt;
  if(scheduledValue){const date=new Date(scheduledValue);if(!Number.isFinite(+date)||+date<=Date.now()){toast('Choose a start time in the future.',true);return;}scheduledAt=date.toISOString();}
  submitting=true;$('send-button').disabled=true;
  try{
    if(!activeConversation){const c=await api('/api/conversations',{method:'POST',body:{}});activeConversation=c.id||c.conversation?.id;if(!activeConversation)throw new Error('Could not create a conversation.');}
    if(replyTarget&&!scheduledAt)await api(`/api/tasks/${encodeURIComponent(replyTarget)}/reply`,{method:'POST',body:{content}});
    else await api('/api/chat',{method:'POST',body:{conversationId:activeConversation,content,...scheduledAt?{scheduledAt}:{}}});
    replyTarget=null;
    $('message-input').value='';resizeComposer();$('schedule-input').value='';setHidden($('schedule-field'),true);await refresh();if(scheduledAt)toast(`Scheduled for ${dateLabel(scheduledAt,true)}.`);
  }catch(err){toast(err.message,true);}finally{submitting=false;$('send-button').disabled=false;$('message-input').focus();}
});
$('message-input').addEventListener('input',resizeComposer);
$('message-input').addEventListener('keydown',(e)=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('chat-form').requestSubmit();}});
$('new-chat').addEventListener('click',newConversation);
$('new-task').addEventListener('click',()=>{setView('chat');$('message-input').focus();});
document.querySelectorAll('[data-view]').forEach(n=>n.addEventListener('click',()=>setView(n.dataset.view)));
document.querySelectorAll('[data-close]').forEach(n=>n.addEventListener('click',()=>$(n.dataset.close).close()));
document.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('click',e=>{if(e.target!==dialog)return;const bounds=dialog.getBoundingClientRect();if(e.clientX<bounds.left||e.clientX>bounds.right||e.clientY<bounds.top||e.clientY>bounds.bottom)dialog.close();}));
$('mobile-menu').addEventListener('click',()=>$('app').classList.add('sidebar-open'));
$('sidebar-scrim').addEventListener('click',()=>$('app').classList.remove('sidebar-open'));
$('toggle-activity').addEventListener('click',()=>{if(innerWidth<=1020)$('app').classList.toggle('activity-open');else $('app').classList.toggle('activity-hidden');});
$('open-settings').addEventListener('click',openSettings);$('connect-model').addEventListener('click',openSettings);
$('backend-input').addEventListener('change',updateBackendNote);
$('provider-input').addEventListener('change',()=>{const provider=$('provider-input').value;$('base-url-input').value=provider==='anthropic'?'https://api.anthropic.com':provider==='openai'?'https://api.openai.com/v1':'';});
$('settings-form').addEventListener('submit',async(e)=>{e.preventDefault();$('settings-error').textContent='';$('save-settings').disabled=true;try{await api('/api/settings',{method:'PUT',body:{provider:$('provider-input').value,model:$('model-input').value.trim(),apiKey:$('api-key-input').value.trim(),baseUrl:$('base-url-input').value.trim(),backend:$('backend-input').value,maxWorkers:Number($('workers-input').value)}});$('api-key-input').value='';$('settings-dialog').close();toast('Settings saved. Ready to roll.');await refresh();}catch(err){$('settings-error').textContent=err.message;}finally{$('save-settings').disabled=false;}});
$('schedule-button').addEventListener('click',()=>{const field=$('schedule-field');setHidden(field,!field.classList.contains('hidden'));if(!field.classList.contains('hidden'))$('schedule-input').focus();});
$('clear-schedule').addEventListener('click',()=>{$('schedule-input').value='';setHidden($('schedule-field'),true);});
$('clear-reply').addEventListener('click',()=>{dismissedReplyTarget=replyTarget;replyTarget=null;updateReplyContext();$('message-input').focus();});
$('task-filters').addEventListener('click',(e)=>{const tab=e.target.closest('[data-filter]');if(!tab)return;taskFilter=tab.dataset.filter;document.querySelectorAll('.filter-tab').forEach(n=>n.classList.toggle('active',n===tab));renderTasks();});
$('memory-search').addEventListener('input',renderMemories);$('add-memory').addEventListener('click',()=>openMemory());
$('memory-form').addEventListener('submit',async(e)=>{e.preventDefault();$('memory-error').textContent='';const submit=e.submitter;submit.disabled=true;try{const id=$('memory-id').value;await api('/api/memories',{method:'POST',body:{...id?{id}:{},title:$('memory-title').value.trim(),content:$('memory-content').value.trim(),tags:$('memory-tags').value.split(',').map(x=>x.trim()).filter(Boolean)}});$('memory-dialog').close();toast(id?'Memory updated.':'Good to remember.');snapshotLoaded=false;await refresh();}catch(err){$('memory-error').textContent=err.message;}finally{submit.disabled=false;}});
$('refresh-history').addEventListener('click',()=>{loadHistory();refresh();});
document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();if(!document.querySelector('dialog[open]'))newConversation();}});
window.addEventListener('hashchange',()=>{const next=location.hash.slice(1);if(['chat','tasks','memory','history'].includes(next)&&next!==activeView)setView(next);});
setView(activeView);
refresh();
const events=new EventSource('/api/events');
events.addEventListener('open',()=>{markConnection(true);refresh();});
events.addEventListener('change',()=>{snapshotLoaded=false;refresh();if(activeView==='history')loadHistory();});
events.addEventListener('message',()=>{refresh();});
events.addEventListener('error',()=>markConnection(false));
