import { renderText } from './messages.js';
import { enableSearch } from './search.js';
import { modelSettings } from './settings.js';
import { projectBrowser } from './projects.js';
import { renderSurface, pruneSurfaceDrafts } from './a2ui.js';
import { connectionShortcut } from './connections.js';
const $ = (id) => document.getElementById(id);
const paths = {
  folder: ['M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z'],
  down: ['m6 9 6 6 6-6'],
  back: ['M20 12H4m7-7-7 7 7 7'],
  plus: ['M12 5v14','M5 12h14'],
  'arrow-up': ['M12 19V5','m6 11 6-6 6 6'],
  'arrow-right': ['M4 12h16','m14 6 6 6-6 6'],
  chat: ['M21 11.5a8.3 8.3 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.3 8.3 0 0 1-3.8-.9L3 21l1.9-5.7a8.3 8.3 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.3 8.3 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z'],
  tasks: ['M9 5h11M9 12h11M9 19h11','m3 5 1 1 2-2m-3 8 1 1 2-2m-3 8 1 1 2-2'],
  memory: ['M12 3v18','M12 5C8 0 3 5 5 9c-5 3-1 9 3 8 0 4 4 4 4 1','M12 5c4-5 9 0 7 4 5 3 1 9-3 8 0 4-4 4-4 1','M5 9c2-1 4 0 4 2m10-2c-2-1-4 0-4 2M8 17c0-2 1-3 2-3m6 3c0-2-1-3-2-3'],
  history: ['M3 12a9 9 0 1 0 2.7-6.4L3 8','M3 3v5h5','M12 7v5l3 2'],
  settings: ['m9 3-1 3-3 1-2 3 2 2v3l3 2 1 4h6l1-4 3-2v-3l2-2-2-3-3-1-1-3H9Z','M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'],
  menu: ['M4 6h16M4 12h16M4 18h16'],
  panel: ['M4 4h16v16H4V4Z','M15 4v16'],
  browser: ['M3 4h18v16H3V4Z','M3 9h18M7 6.5h.01M10 6.5h.01'],
  minimize: ['M5 17h14'],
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
  node.dataset.icon = name;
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
  let response;
  try { response = await fetch(path, {credentials:'same-origin',...options,headers:{'Content-Type':'application/json',...options.headers},body:options.body == null ? undefined : JSON.stringify(options.body)}); }
  catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('Couldn’t reach tonk. Check the connection and try again.');
  }
  let payload; try { payload = await response.json(); } catch { payload = {}; }
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}).`);
  return payload;
}
let state = {projects:[],conversations:[],messages:[],tasks:[],memories:[],events:[],settings:{},capabilities:{},stats:{}};
let activeConversation = sessionStorage.getItem('tonk.conversation') || localStorage.getItem('tonk.conversation') || null;
function rememberChat(id) {
  sessionStorage.setItem('tonk.conversation',id);
  localStorage.setItem('tonk.conversation',id);
}
let activeView = ['chat','tasks','memory','history'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'chat';
let taskFilter = 'all';
let refreshing = null, refreshAgain = false, connectedOnce = false, submitting = false;
let snapshotData = [], snapshotLoaded = false;
let replyTarget = null, dismissedReplyTarget = null, newTaskIntent = false;
const replyDrafts = new Map();
const conversationDrafts = new Map();
const browserActions = new Set();
let conversationGeneration = 0;
let activityPreference = null;
let openTaskId = null, taskDetailRequest = 0, detailTaskFingerprint = '';
let sidebarReturnFocus = null, activityReturnFocus = null;
const activityOverlay = matchMedia('(max-width: 1120px)');

function needsAttention(task) { return (task.status === 'waiting' && Boolean(task.question)) || ['failed','interrupted','paused'].includes(task.status); }
function taskPriority(task) { return task.status==='waiting'&&task.question ? 0 : needsAttention(task) ? 1 : ['running','queued','waiting'].includes(task.status) ? 2 : 3; }
function sortedTasks(tasks) { return [...tasks].sort((a,b) => taskPriority(a)-taskPriority(b) || String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt))); }
function composerDraft() { return {text:$('message-input').value, schedule:$('schedule-input').value, repeat:$('repeat-input').value, scheduleOpen:!$('schedule-field').classList.contains('hidden'), replyTarget, dismissedReplyTarget, newTaskIntent}; }
function recurrenceFor(repeat, date) {
  if (!repeat) return null;
  if (repeat === 'hourly') return {kind:'interval', every:1, unit:'hours'};
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = String(date.getHours()).padStart(2,'0')+':'+String(date.getMinutes()).padStart(2,'0');
  if (repeat === 'daily') return {kind:'daily', time, timezone};
  if (repeat === 'weekly') return {kind:'weekly', time, timezone, weekday:date.getDay()};
  return null;
}
function clearDraft(id) {
  conversationDrafts.delete(id);
  try { sessionStorage.removeItem('tonk.draft.'+id); } catch { /* Storage can be restricted. */ }
}
function saveDraft() {
  const draft = composerDraft();
  if (!draft.text && !draft.scheduleOpen && !draft.replyTarget && !draft.dismissedReplyTarget && !draft.newTaskIntent)
    return clearDraft(activeConversation);
  conversationDrafts.set(activeConversation,draft);
  if (activeConversation) {
    try { sessionStorage.setItem('tonk.draft.'+activeConversation,JSON.stringify(draft)); }
    catch { /* In-memory drafts still work when the tab storage quota is exhausted. */ }
  }
}
function readDraft(id) {
  if (conversationDrafts.has(id)) return conversationDrafts.get(id);
  if (id) {
    try { return JSON.parse(sessionStorage.getItem('tonk.draft.'+id)) || {}; }
    catch { /* Ignore a corrupted draft. */ }
  }
  return {};
}
// Unsent text is local to this tab. Never use it as a persisted conversation title.
function chatTitle(chat) {
  const title = chat.title || 'New conversation';
  if (chat.id === activeConversation) return title;
  const draft = readDraft(chat.id);
  const text = draft.text?.trim().replace(/\s+/g,' ');
  if (!text && !draft.scheduleOpen) return title;
  return 'Draft · ' + (!chat.updatedAt && text ? text.slice(0,42) : title);
}
function restoreDraft() {
  const draft = readDraft(activeConversation);
  $('message-input').value = draft.text || '';
  $('schedule-input').value = draft.schedule || '';
  $('repeat-input').value = draft.repeat || '';
  setHidden($('schedule-field'), !draft.scheduleOpen);
  replyTarget = draft.replyTarget || null;
  dismissedReplyTarget = draft.dismissedReplyTarget || null;
  newTaskIntent = Boolean(draft.newTaskIntent);
  resizeComposer();
}
function activateCreatedChat(chat,project) {
  // The creation response and the live state update can arrive in either order.
  if (!state.conversations.some(c=>c.id===chat.id)) state.conversations.push(chat);
  if (project && !state.projects.some(p=>p.id===project.id)) state.projects.push(project);
  return activateConversation(chat.id);
}
async function activateConversation(id) {
  if (activeConversation !== id) {
    showTools(false);
    saveDraft();
    activeConversation = id;
    conversationGeneration++;
    activityPreference = null;
    rememberChat(id);
    restoreDraft();
    messageFingerprint = '';
    // The old messages remain in state until the requested conversation arrives.
    state.messages = [];
    render();
  }
  setView('chat');
  await refresh();
}
function setTaskFilter(filter) {
  taskFilter = filter;
  document.querySelectorAll('.filter-tab').forEach(n => { const selected=n.dataset.filter===filter; n.classList.toggle('active',selected); n.setAttribute('aria-pressed',String(selected)); });
  renderTasks();
}
function startNewTask() {
  dismissedReplyTarget = replyTarget || state.tasks.find(t=>t.conversationId===activeConversation&&t.status==='waiting'&&t.question&&!['integration','a2ui'].includes(t.waitReason))?.id || null;
  replyTarget = null;
  newTaskIntent = true;
  updateReplyContext();
  saveDraft();
  setView('chat');
  $('message-input').focus();
}
function syncDrawers() {
  const sidebarOpen = $('app').classList.contains('sidebar-open');
  $('workspace-sidebar').inert = !sidebarOpen;
  $('mobile-menu').setAttribute('aria-expanded',String(sidebarOpen));
  const activityOpen = !$('app').classList.contains('activity-hidden') && (!activityOverlay.matches || $('app').classList.contains('activity-open')) && activeView==='chat';
  $('activity-panel').inert = !activityOpen;
  $('toggle-activity').setAttribute('aria-expanded',String(activityOpen));
  $('toggle-activity').setAttribute('aria-label',activityOpen?'Hide conversation activity':'Show conversation activity');
  // A drawer is modal on a small screen, so keyboard focus cannot escape behind it.
  const modalActivity = activityOpen && activityOverlay.matches;
  $('main-content').inert = sidebarOpen;
  $('chat-column').inert = modalActivity;
  $('workspace-sidebar').inert ||= modalActivity;
}
function setSidebar(open, restoreFocus = true) {
  if(open) { sidebarReturnFocus=document.activeElement; setActivity(false,false); }
  $('app').classList.toggle('sidebar-open',open);
  syncDrawers();
  if(open) $('close-sidebar').focus();
  else if(restoreFocus && sidebarReturnFocus) sidebarReturnFocus.focus();
}
function setActivity(open, restoreFocus = true) {
  if(open && activityOverlay.matches) activityReturnFocus=document.activeElement;
  activityPreference = open;
  $('app').classList.toggle('activity-hidden',!open);
  $('app').classList.toggle('activity-open',open);
  syncDrawers();
  if(open && activityOverlay.matches) $('close-activity').focus();
  else if(!open && restoreFocus && activityOverlay.matches && activityReturnFocus) activityReturnFocus.focus();
}
function captureReplyFocus() {
  const focused=document.activeElement;
  return focused?.dataset?.replyTask ? {id:focused.dataset.replyTask,container:focused.closest('[id]')?.id,start:focused.selectionStart,end:focused.selectionEnd} : null;
}
function restoreReplyFocus(saved) {
  if(!saved?.container) return;
  const container=$(saved.container);
  const input=container && [...container.querySelectorAll('input[data-reply-task]')].find(n=>n.dataset.replyTask===saved.id);
  if(input) { input.focus({preventScroll:true}); input.setSelectionRange(saved.start,saved.end); }
}

// Coalesce SSE bursts. A caller waiting to reveal a project, task, or search
// result must wait for the current conversation's state, even during a reload.
function refresh() {
  if (refreshing) { refreshAgain = true; return refreshing; }
  refreshing = (async () => {
    try {
      do {
        refreshAgain = false;
        await fetchState();
      } while (refreshAgain);
    } finally { refreshing = null; }
  })();
  return refreshing;
}
async function fetchState() {
  const requestedConversation = activeConversation, requestedGeneration = conversationGeneration;
  try {
    const next = await api('/api/state' + (requestedConversation ? `?conversationId=${encodeURIComponent(requestedConversation)}` : ''));
    if(requestedGeneration !== conversationGeneration || requestedConversation !== activeConversation) { refreshAgain=true; return; }
    state = {...state,...next,settings:{...state.settings,...next.settings},capabilities:{...state.capabilities,...next.capabilities},stats:{...state.stats,...next.stats}};
    for (const field of ['conversations','messages','tasks','memories','events']) if (!Array.isArray(state[field])) state[field] = [];
    if (!activeConversation || !state.conversations.some(c => c.id === activeConversation)) {
      const firstVisit = !activeConversation;
      saveDraft();
      activeConversation = next.conversationId || state.conversations[0]?.id || null;
      // Typing can begin while the very first state request is still pending.
      if (firstVisit && conversationDrafts.has(null)) {
        conversationDrafts.delete(null);
        saveDraft();
      } else restoreDraft();
      if (activeConversation) rememberChat(activeConversation);
    } else if (!sessionStorage.getItem('tonk.conversation')) sessionStorage.setItem('tonk.conversation',activeConversation);
    pruneSurfaceDrafts(state.tasks);
    connectedOnce = true;
    render();
    if (events.readyState === EventSource.OPEN) markConnection(true);
  } catch (err) {
    if(requestedGeneration !== conversationGeneration) { refreshAgain=true; return; }
    if (!connectedOnce) { $('chat-messages').replaceChildren(empty('plug','tonk is starting up.','The local service isn’t responding yet. It will reconnect automatically.')); }
    markConnection(false);
  }
}
let retryTimer;
function retryConnection() {
  if (events.readyState === EventSource.CLOSED) connectEvents();
  else refresh();
}
$('retry-connection').onclick = retryConnection;
function markConnection(connected) {
  clearTimeout(retryTimer);
  // EventSource retries network interruptions, but stops after some HTTP
  // errors. A state request can also fail while the event stream stays open.
  if (!connected && events.readyState !== EventSource.CONNECTING)
    retryTimer = setTimeout(retryConnection, 3000);
  $('connection-dot').className = `status-light ${connected ? 'connected' : 'disconnected'}`;
  $('connection-label').textContent = connected ? 'Service is running' : 'Reconnecting…';
  setHidden($('offline-banner'), connected);
}
function setView(view) {
  const closingSidebar=$('app').classList.contains('sidebar-open');
  activeView = view;
  location.hash = view;
  document.querySelectorAll('.view').forEach(n => setHidden(n, n.id !== `${view}-view`));
  document.querySelectorAll('[data-view]').forEach(n => { n.classList.toggle('selected',n.dataset.view === view); n.setAttribute('aria-current', n.dataset.view === view ? 'page' : 'false'); });
  $('page-label').textContent = {chat:'Chat',tasks:'Work',memory:'Memory',history:'History'}[view];
  setHidden($('toggle-activity'),view !== 'chat');
  setHidden($('quick-chat'),view === 'tasks');
  setHidden($('needs-you-button'),view === 'tasks' || !state.tasks.some(needsAttention));
  setHidden($('switch-project'),view !== 'chat');
  $('page-label').classList.toggle('sr-only',view === 'chat');
  setSidebar(false, false);
  syncDrawers();
  if(closingSidebar){$('page-label').tabIndex=-1;$('page-label').focus({preventScroll:true});}
  if (view === 'history' && !snapshotLoaded) loadHistory();
}
let mcpBusy = false, mcpFingerprint;
function renderIntegrations() {
  const servers = state.integrations || [];
  const fingerprint = JSON.stringify([servers, mcpBusy]);
  if (fingerprint === mcpFingerprint) return;
  mcpFingerprint = fingerprint;
  const list = $('mcp-servers');
  list.replaceChildren();
  const labels = new Map([['parallel','Parallel Search'],['parallel-task','Parallel Task']]);
  for (const server of servers) {
    const row = el('div','mcp-row');
    const label = labels.get(server.id) || server.id;
    labels.delete(server.id);
    const info = el('span','',label + ' · ' + server.count + ' tools');
    info.title = server.url;
    const remove = button('Disconnect','text-button',() => {
      if (confirm('Remove ' + label + ' from this workspace?')) manageMcp({id:server.id},true);
    });
    row.append(info,remove);
    list.append(row);
  }
  for (const [id,label] of labels) {
    const row = el('div','mcp-row');
    row.append(el('span','',label),button(id === 'parallel' ? 'Connect Parallel' : 'Connect Task',
      'secondary-button',() => manageMcp({id})));
    list.append(row);
  }
  for (const control of list.querySelectorAll('button')) control.disabled = mcpBusy;
  $('mcp-add').disabled = mcpBusy;
}

const toolsPanel = $('chat-tools');
function showTools(show) {
  if (show) toolsPanel.showPopover();
  else toolsPanel.hidePopover();
}
function positionTools() {
  const trigger = $('more-tools').getBoundingClientRect();
  toolsPanel.style.setProperty('--tools-left', trigger.left + 'px');
  toolsPanel.style.setProperty('--tools-above', Math.max(80, trigger.top - 8) + 'px');
}
toolsPanel.addEventListener('beforetoggle', event => {
  const open = event.newState === 'open';
  $('more-tools').setAttribute('aria-expanded',String(open));
  if (open) positionTools();
  else toggleConnections(false);
});
window.addEventListener('resize', () => {
  if (toolsPanel.matches(':popover-open')) positionTools();
});
function toggleConnections(show) {
  setHidden($('mcp-panel'),!show);
  $('mcp-toggle').setAttribute('aria-expanded',String(show));
  toolsPanel.scrollTop = 0;
}
$('mcp-toggle').addEventListener('click',() => toggleConnections($('mcp-panel').classList.contains('hidden')));

function connectionCard(task) {
  const {server:id,nonce} = task.connection;
  const box = el('div','connection-card');
  box.dataset.task = task.id;
  const parallel = id === 'parallel' || id === 'parallel-task';
  const status = el('p','field-help','All tasks in this workspace can use these tools.');
  status.setAttribute('role','status');
  const input = {id,nonce,taskId:task.id};
  if (!parallel) {
    for (const [key,label,type] of [['url','HTTPS endpoint','url'],['authOrigin','OAuth origins (space-separated, if different)','text'],['clientId','OAuth client ID (if pre-registered)','text'],['clientSecret','OAuth client secret','password'],['scopes','OAuth scopes (space-separated, optional)','text']]) {
      const field = el('label','',label);
      const control = el('input');
      control.type = type;
      control.autocomplete = 'off';
      control.addEventListener('input',() => { input[key] = control.value.trim(); });
      field.append(control);
      box.append(field);
    }
  }
  const actions = el('div','connection-actions');
  const connect = button(id==='parallel'?'Connect Parallel':id==='parallel-task'?'Connect Parallel Task':'Connect '+id,
    'primary-button',() => manageMcp(input,false,status,connect));
  actions.append(connect,button('Cancel','text-button',()=>taskAction(task.id,'cancel')));
  box.append(status,actions);
  return box;
}

async function manageMcp(input, remove = false, status = $('mcp-status'), control) {
  if (mcpBusy) return;
  mcpBusy = true;
  if (control) control.disabled = true;
  renderIntegrations();
  status.textContent = remove ? 'Disconnecting…' : 'Checking server…';
  try {
    const result = await api('/api/mcp/servers',{method:remove?'DELETE':'POST',headers:{'X-Tonk-MCP':'manage'},body:input});
    if (result.authorization) {
      // The provider owns its consent page. Restore this exact chat and its
      // unsent drafts on return, without storing any OAuth material here.
      saveDraft();
      sessionStorage.setItem('tonk.mcp.return',JSON.stringify({
        conversation:activeConversation,drafts:[...conversationDrafts],panel:!input.taskId,
        taskId:input.taskId,expires:Date.now()+600000
      }));
      location.assign(result.authorization);
      return;
    }
    status.textContent = remove ? 'Disconnected.' : 'Connected.';
    await refresh();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    mcpBusy = false;
    if (control) control.disabled = false;
    renderIntegrations();
  }
}

function restoreConnection() {
  const outcome = new URLSearchParams(location.search).get('mcp');
  const saved = sessionStorage.getItem('tonk.mcp.return');
  sessionStorage.removeItem('tonk.mcp.return');
  if (outcome) history.replaceState(null,'','/#chat');
  if (!saved) return;
  const data = JSON.parse(saved);
  if (data.expires < Date.now()) return;
  activeConversation = data.conversation;
  rememberChat(activeConversation);
  for (const [key,draft] of data.drafts) conversationDrafts.set(key,draft);
  restoreDraft();
  if (data.panel) requestAnimationFrame(() => { showTools(true); toggleConnections(true); });
  if (outcome !== 'connected') toast('Connection cancelled or expired. Try again in chat.',true);
  else if (data.panel) toast('Connected.');
}
window.addEventListener('pageshow',event => {
  if (event.persisted) { restoreConnection(); refresh(); }
});
$('mcp-add').addEventListener('click', () => manageMcp({
  id:$('mcp-name').value.trim(),url:$('mcp-url').value.trim(),authOrigin:$('mcp-auth').value.trim(),
  clientId:$('mcp-client-id').value.trim(),clientSecret:$('mcp-client-secret').value.trim(),scopes:$('mcp-scopes').value.trim()
}));
function renderBrowserSetup() {
  const status = ['localhost','127.0.0.1','[::1]'].includes(location.hostname) && location.protocol === 'http:'
    ? state.capabilities.browserSetup : 'remote';
  const notes = {
    missing: 'Install Chromium on the tonk host, then restart tonk.',
    headless: 'Sign-in needs a desktop. Run tonk in your desktop session with the same data directory.',
    remote: 'For account setup, open tonk directly on the computer running it via localhost.',
    busy: 'Finish active browser tasks before signing in.',
    open: 'Use the separate window to sign in. Then lock your password manager and close all setup windows.',
    failed: 'Chrome could not start or closed unexpectedly. Check your desktop and browser installation.',
    ready: 'Opens a separate Chrome profile. Your everyday browser stays private.'
  };
  $('browser-setup').disabled = !['ready','failed'].includes(status);
  $('browser-setup-status').textContent = notes[status] || 'Checking browser…';
}
$('browser-setup').addEventListener('click', async () => {
  $('browser-setup').disabled = true;
  try {
    await api('/api/browser/setup', {method:'POST', headers:{'X-Tonk-Setup':'open'}, body:{}});
  } catch (error) { toast(error.message, true); }
  await refresh();
  renderBrowserSetup();
});
function render() {
  setHidden($('open-phone'), !state.phoneEnabled);
  renderIntegrations();
  renderBrowserSetup();
  updateReplyContext();
  renderNavigation(); renderMessages(); projects.render(); renderTasks(); renderMemories(); renderEvents();
  const configured = state.capabilities.configured ?? state.settings.hasApiKey;
  updateSendButton();
  setHidden($('chat-starters'), !configured || !$('chat-column').classList.contains('is-empty'));
  setHidden($('model-label'), !configured);
  $('model-label').textContent = state.settings.model || 'Model settings';
  $('model-label').title = 'Model settings';
  const running = state.tasks.filter(t => t.status === 'running').length;
  const queued = state.tasks.filter(t=>t.status==='queued'&&(!t.scheduledAt||new Date(t.scheduledAt)<=new Date())).length;
  const scheduled = state.tasks.filter(t=>t.status==='queued'&&t.scheduledAt&&new Date(t.scheduledAt)>new Date()).length;
  const attention = state.tasks.filter(needsAttention).length;
  const summary = running ? `${running} working` : queued ? `${queued} queued` : scheduled ? `${scheduled} scheduled` : '';
  $('workers-label').textContent = summary;
  setHidden($('workers-pill'), !summary);
  $('workers-pill').classList.toggle('working', running > 0);
  $('needs-you-label').textContent = `${attention} ${attention===1?'needs':'need'} you`;
  setHidden($('needs-you-button'),!attention || activeView==='tasks');
  const unfinished = state.tasks.filter(t => !['completed','cancelled'].includes(t.status)).length;
  $('task-count').textContent = unfinished;
  $('task-count').classList.toggle('attention',attention>0);
  setHidden($('task-count'),!unfinished);
  $('memory-count').textContent = state.memories.length;
  setHidden($('memory-count'),!state.memories.length);
  $('needs-you-count').textContent = attention;
  setHidden($('needs-you-count'),!attention);
  if(activityPreference===null) {
    $('app').classList.add('activity-hidden');
    $('app').classList.remove('activity-open');
  }
  syncDrawers();
  if(openTaskId && $('task-dialog').open) {
    const nextFingerprint=JSON.stringify([state.tasks.find(t=>t.id===openTaskId),state.events.filter(e=>e.taskId===openTaskId)]);
    if(nextFingerprint!==detailTaskFingerprint) { detailTaskFingerprint=nextFingerprint; openTask(openTaskId,{quiet:true}); }
  }
}
function updateReplyContext() {
  const waiting=state.tasks.filter(t=>t.conversationId===activeConversation&&t.status==='waiting'&&t.question&&!['integration','a2ui'].includes(t.waitReason));
  if(replyTarget&&!waiting.some(t=>t.id===replyTarget))replyTarget=null;
  if(!replyTarget&&!newTaskIntent&&!$('message-input').value.trim()&&$('schedule-field').classList.contains('hidden')&&waiting.length===1&&waiting[0].id!==dismissedReplyTarget)replyTarget=waiting[0].id;
  const task=waiting.find(t=>t.id===replyTarget);
  setHidden($('reply-context'),!task);
  $('reply-question').textContent=task?.question||'';
  $('message-input').placeholder=task?'Your answer…':'Tell tonk what you need…';
  $('schedule-button').disabled=Boolean(task);
  if(task){$('schedule-input').value='';setHidden($('schedule-field'),true);}
}
async function selectReply(id) {
  const task=state.tasks.find(t=>t.id===id);
  if(task?.conversationId && task.conversationId!==activeConversation) await activateConversation(task.conversationId);
  replyTarget=id; dismissedReplyTarget=null; newTaskIntent=false; setView('chat'); updateReplyContext(); saveDraft(); $('message-input').focus();
}
let navigationKey = '';
function renderNavigation() {
  const key = JSON.stringify([activeConversation,state.conversations,state.projects.map(p=>[p.id,p.name])]);
  if (key===navigationKey) return;
  navigationKey=key;
  const focusedConversation=document.activeElement?.dataset?.conversation;
  const list = $('conversation-list'); list.replaceChildren();
  if (!state.conversations.length) list.append(el('p','sidebar-empty','Your conversations will appear here.'));
  const projectNames=new Map(state.projects.map(p=>[p.id,p.name]));
  const recent = state.conversations.slice().sort((a,b)=>(b.updatedAt||b.createdAt).localeCompare(a.updatedAt||a.createdAt));
  for (const conversation of recent) {
    const title = chatTitle(conversation);
    const item = button(title, `conversation-item${conversation.id === activeConversation ? ' active' : ''}`, () => activateConversation(conversation.id));
    item.dataset.conversation=conversation.id;
    item.setAttribute('aria-current',conversation.id===activeConversation?'page':'false');
    const projectName=projectNames.get(conversation.projectId);
    if (projectName) item.append(el('span','conversation-project',projectName));
    item.title = [projectName,title].filter(Boolean).join(' · ');
    list.append(item);
    if(focusedConversation===conversation.id) item.focus({preventScroll:true});
  }
}
function empty(iconName, title, description) { const box = el('div','collection-empty'); box.append(icon(iconName),el('h3','',title),el('p','',description)); return box; }
function welcome() {
  const box = el('div','welcome'); const mascot = el('div','welcome-mascot'); const image = el('img'); image.src='/tank.svg'; image.alt=''; mascot.append(image);
  box.append(mascot,el('h1','','How can I help?'));
  return box;
}
function renderStarters() {
  const cards=$('chat-starters'); cards.replaceChildren();
  const starters = [
    {title:'Get to know me',icon:'memory',prompt:'Ask me a few questions about my work and preferences, then remember what matters.'},
    {title:'Make a plan',icon:'tasks',prompt:'Help me turn a goal into a concrete plan. Ask what I want to achieve before starting.'},
    {title:'Explore an idea',icon:'compass',prompt:'Help me research a topic. Ask me what I want to understand, then explore different angles in parallel.'},
  ];
  for (const starter of starters) cards.append(button(starter.title,'starter-card',()=>{showTools(false);$('message-input').value=starter.prompt;resizeComposer();saveDraft();$('message-input').focus();},starter.icon));
}
function captureTextSelection() {
  const focused=document.activeElement, selection=document.getSelection();
  const input=focused && typeof focused.selectionStart==='number' ? {start:focused.selectionStart,end:focused.selectionEnd,direction:focused.selectionDirection,value:focused.value} : null;
  return {focused,input,ranges:selection?Array.from({length:selection.rangeCount},(_,i)=>selection.getRangeAt(i).cloneRange()):[]};
}
function restoreTextSelection(saved) {
  if(!saved)return;
  if(saved.focused?.isConnected) saved.focused.focus({preventScroll:true});
  if(saved.input) {
    if(saved.focused?.isConnected&&saved.focused.value===saved.input.value)saved.focused.setSelectionRange(saved.input.start,saved.input.end,saved.input.direction);
  } else if(saved.ranges.every(range=>range.startContainer.isConnected&&range.endContainer.isConnected)) {
    const selection=document.getSelection();
    if(selection){selection.removeAllRanges();for(const range of saved.ranges)selection.addRange(range);}
  }
}
function copyTextFallback(text) {
  const saved=captureTextSelection(), buffer=el('textarea','clipboard-buffer');
  buffer.value=text;buffer.readOnly=true;buffer.tabIndex=-1;buffer.setAttribute('aria-hidden','true');
  (document.querySelector('dialog[open]')||document.body).append(buffer);
  try {
    buffer.select();
    if(!document.execCommand('copy'))throw new Error('Clipboard access is unavailable.');
  } finally {buffer.remove();restoreTextSelection(saved);}
}
async function copyMessage(record) {
  if(record.copying)return;
  const saved=record.copyOrigin||captureTextSelection(), text=record.content;
  record.copyOrigin=null;record.copying=true;record.copyButton.setAttribute('aria-busy','true');
  try {
    try {
      if(!navigator.clipboard?.writeText)throw new Error('Clipboard API is unavailable.');
      await navigator.clipboard.writeText(text);
    } catch {copyTextFallback(text);}
    toast('Message copied.');
  } catch {toast('Could not copy automatically. Select the message text and use Copy.',true);}
  finally {
    record.copying=false;record.copyButton.removeAttribute('aria-busy');
    // An asynchronous clipboard prompt must not steal focus from a later action.
    if(document.activeElement===record.copyButton)restoreTextSelection(saved);
  }
}
function createMessageRecord(message, key) {
  const user=message.role==='user', entry=el('article',`message ${user?'user':'assistant'}`);
  entry.dataset.messageId=key;
  const head=el('div','message-header'), avatar=el('span',`message-avatar${user?'':' tonk'}`,user?'Y':'');
  if(!user){const img=el('img');img.src='/tank.svg';img.alt='';avatar.append(img);}
  const time=el('time','',clockLabel(message.createdAt));if(message.createdAt)time.dateTime=message.createdAt;
  const record={entry,head,time,content:String(message.content??''),role:message.role,createdAt:message.createdAt,replyButton:null,pendingTaskId:null,copyOrigin:null,copying:false};
  const copy=button('Copy','message-copy',()=>copyMessage(record));copy.setAttribute('aria-label','Copy message');copy.title='Copy message';
  copy.addEventListener('pointerdown',e=>{if(e.button===0)record.copyOrigin=captureTextSelection();});
  copy.addEventListener('pointercancel',()=>{record.copyOrigin=null;});
  copy.addEventListener('keydown',()=>{record.copyOrigin=null;});
  record.copyButton=copy;record.body=renderText(record.content,user || Boolean(message.surfaceRevision));
  head.append(avatar,el('strong','',user?'You':'tonk'),time,copy);entry.append(head,record.body);
  return record;
}
function inlineStatus(task) {
  if (!task || task.parentId || task.status==='completed' || task.status==='waiting') return null;
  const row = el('div','chat-status');
  row.setAttribute('role','status');
  const action = (label,verb,style='text-button') => button(label,style,async e=>{
    const control=e.currentTarget;
    control.disabled=true;
    try { await taskAction(task.id,verb); } finally { control.disabled=false; }
  });
  if (['failed','interrupted'].includes(task.status)) {
    row.classList.add('chat-error');
    const interrupted = task.status==='interrupted';
    row.append(el('strong','',interrupted?'Task interrupted':'Couldn’t finish this request'));
    row.append(el('p','',interrupted ? 'Check what ran before resuming. Some actions may already have completed.' :
      task.error || 'Open the task details to see what happened.'));
    if (/api key|provider|settings|model|base url/i.test(task.error || ''))
      row.append(button('Model settings','text-button',openSettings));
    row.append(button('Details','text-button',()=>openTask(task.id)),action('Resume','resume','secondary-button'));
  } else if (task.status==='cancelled') {
    if (task.waitReason==='integration') return null;
    row.append(el('span','','Task cancelled.'));
  } else if (task.status==='paused' && task.recurrence) {
    row.append(icon('clock'), el('span','','Repeats '+task.recurrence.label+' · paused'),action('Resume','resume'));
  } else if (task.scheduledAt) {
    const repeats = task.recurrence ? ' · repeats '+task.recurrence.label : '';
    row.append(icon('clock'), el('span','','Scheduled for '+dateLabel(task.scheduledAt,true)+repeats),action(task.recurrence?'Pause':'Cancel','cancel'));
  } else if (['running','queued'].includes(task.status)) {
    row.classList.add('working-line');
    const dots=el('span','working-dots');
    for(let i=0;i<3;i++) dots.append(el('i'));
    row.append(dots,el('span','',task.status==='running'?'Working on it…':'Queued'),action('Stop','cancel'));
  } else return null;
  return row;
}
let messageFingerprint = '';
let renderedMessageConversation, welcomeMessage=null;
const messageRecords=new Map();
function renderMessages() {
  const messages = state.messages.filter(m => (!m.conversationId || m.conversationId === activeConversation) && !['tool','system'].includes(m.role));
  const tasks = state.tasks.filter(t=>t.conversationId===activeConversation);
  const byId = new Map(tasks.map(task=>[task.id,task]));
  const latest = new Map(messages.map(message=>[message.taskId,message]));
  const fingerprint = JSON.stringify([activeConversation,messages,tasks.map(t=>[t.id,t.status,t.question,t.surface?.revision,t.error,t.scheduledAt,t.browser?.active])]);
  if (fingerprint === messageFingerprint) return;
  messageFingerprint = fingerprint;
  const scroll = $('chat-scroll'); const wasAtBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 100;
  const list = $('chat-messages');
  if(renderedMessageConversation!==activeConversation){list.replaceChildren();messageRecords.clear();welcomeMessage=null;renderedMessageConversation=activeConversation;}
  $('chat-column').classList.toggle('is-empty',!messages.length);
  if(messages.length){welcomeMessage?.remove();welcomeMessage=null;}
  else if(!welcomeMessage){welcomeMessage=welcome();list.prepend(welcomeMessage);}
  const retained=new Set(), ordered=[];
  for (const [index,message] of messages.entries()) {
    const key=message.id||`${message.role}:${message.createdAt||''}:${index}`;
    let record=messageRecords.get(key);
    if(!record||record.role!==message.role){record?.entry.remove();record=createMessageRecord(message,key);messageRecords.set(key,record);}
    retained.add(key);ordered.push(record.entry);
    const taskForMessage = latest.get(message.taskId)===message ? byId.get(message.taskId) : null;
    const statusKey = JSON.stringify([taskForMessage?.status,taskForMessage?.error,taskForMessage?.scheduledAt]);
    if (record.statusKey !== statusKey) {
      record.status?.remove();
      record.status = inlineStatus(taskForMessage);
      record.statusKey = statusKey;
    }
    if (record.status) ordered.push(record.status);
    const content=String(message.content??'');
    if(record.content!==content){const body=renderText(content,message.role==='user' || Boolean(message.surfaceRevision));record.body.replaceWith(body);record.body=body;record.content=content;}
    if(record.createdAt!==message.createdAt){record.time.textContent=clockLabel(message.createdAt);if(message.createdAt)record.time.dateTime=message.createdAt;else record.time.removeAttribute('datetime');record.createdAt=message.createdAt;}
    if (message.surfaceRevision) {
      const task = state.tasks.find(t=>t.id===message.taskId && t.surface?.revision===message.surfaceRevision);
      const visible = task && (!task.surface.components.some(c=>c.component==='Button') ||
        (task.status==='waiting' && task.waitReason==='a2ui'));
      record.body.classList.toggle('hidden',Boolean(visible));
      if (!visible) { record.surface?.remove(); record.surface=null; }
      else if (!record.surface) {
        record.surface=renderSurface(task,async body=>{
          await api('/api/tasks/'+encodeURIComponent(task.id)+'/a2ui',{method:'POST',body});
          await refresh();
        });
        record.entry.append(record.surface);
      }
      continue;
    }
    const pending=state.tasks.find(t=>taskForMessage && message.role==='assistant'&&t.id===message.taskId&&t.status==='waiting'&&t.waitReason!=='a2ui'&&t.question===message.content);
    if(record.pendingTaskId!==(pending?.id||null)){
      record.replyButton?.remove();
      record.pendingTaskId = pending?.id || null;
      record.replyButton = !pending ? null : pending.waitReason === 'integration'
        ? connectionCard(pending) : button('Answer this question','message-reply',()=>selectReply(pending.id),'chat');
      if (record.replyButton) record.entry.append(record.replyButton);
    }
    if (pending?.waitReason==='question' && pending.browser?.active) {
      if (!record.viewChrome) {
        record.viewChrome=button('View Chrome','browser-control',()=>viewBrowser(pending.id),'browser');
        record.entry.append(record.viewChrome);
      }
    } else {
      record.viewChrome?.remove();
      record.viewChrome=null;
    }
  }
  for(const [key,record] of messageRecords){if(!retained.has(key)){record.entry.remove();record.status?.remove();messageRecords.delete(key);}}
  // Only insert new or actually reordered entries. Re-appending an unchanged
  // selected node would discard the browser's text selection in some browsers.
  let next=list.firstChild;
  for(const entry of ordered){if(entry===next)next=next.nextSibling;else list.insertBefore(entry,next);}
  if (wasAtBottom || submitting) requestAnimationFrame(jumpLatest);
  else updateFollowState();
}
function taskStatus(task) {
  const label = {queued:task.scheduledAt ? 'Scheduled' : 'Queued',running:'Working',waiting:({a2ui:'Choose in chat',question:'Question',budget:'Approval',integration:'Connection'})[task.waitReason] || 'Waiting',completed:'Completed',failed:'Failed',cancelled:'Cancelled',interrupted:'Interrupted',paused:'Paused'}[task.status] || task.status;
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
let endView;
function viewBrowser(id) {
  endView?.();
  const dialog = $('chrome-dialog'), image = $('chrome-frame'), status = $('chrome-status');
  const toggle = $('chrome-control'), origin = $('chrome-origin');
  const endpoint = '/api/tasks/' + encodeURIComponent(id) + '/view';
  const controller = new AbortController();
  const {signal} = controller;
  let timer, controlling = false, revision, queue = Promise.resolve();
  function mode(enabled) {
    controlling = enabled;
    toggle.textContent = enabled ? 'Stop controlling' : 'Take control';
    image.tabIndex = enabled ? 0 : -1;
    image.classList.toggle('interactive',enabled);
    status.textContent = enabled ? 'Click the page to type or scroll. Close this view and reply to resume the task.' :
      toggle.hidden ? 'View only. You can take control when tonk asks a question.' : 'Tonk is waiting for your reply.';
    if (enabled) image.focus();
  }
  async function refreshFrame() {
    if (signal.aborted) return;
    try {
      const frame = await api(endpoint,{method:'POST',body:{action:'frame'},signal});
      if (signal.aborted) return;
      if (!frame.interactive || revision !== frame.revision) controlling = false;
      revision = frame.revision;
      image.src = 'data:image/png;base64,' + frame.image;
      origin.textContent = frame.origin;
      toggle.hidden = !frame.interactive;
      if (!controlling) mode(false);
    } catch (error) {
      if (signal.aborted) return;
      toggle.hidden = true;
      mode(false);
      status.textContent = error.message;
      image.removeAttribute('src');
      if (!state.tasks.some(task => task.id === id && task.browser?.active)) return;
    }
    timer = setTimeout(refreshFrame, controlling ? 350 : 1000);
  }
  function send(input) {
    if (!controlling) return;
    const body = {...input, revision};
    queue = queue.then(async () => {
      if (!signal.aborted && controlling && revision === body.revision)
        await api(endpoint,{method:'POST',body,signal});
    }).catch(error => {
      if (!signal.aborted) { mode(false); status.textContent = error.message; }
    });
  }
  toggle.hidden = true;
  origin.textContent = 'Loading Chrome…';
  status.textContent = '';
  toggle.addEventListener('click',()=>mode(!controlling),{signal});
  image.addEventListener('click',e=>{
    const rect=image.getBoundingClientRect();
    send({action:'click',x:(e.clientX-rect.left)/rect.width,y:(e.clientY-rect.top)/rect.height});
  },{signal});
  image.addEventListener('wheel',e=>{
    if(controlling) { e.preventDefault(); send({action:'scroll',dy:e.deltaY}); }
  },{signal,passive:false});
  image.addEventListener('keydown',e=>{
    if(!controlling || e.ctrlKey || e.altKey || e.metaKey || e.key==='Escape' || e.key==='Shift') return;
    e.preventDefault();
    e.stopPropagation();
    send({action:'key',key:e.key});
  },{signal});
  endView = () => {
    controller.abort();
    clearTimeout(timer);
    image.removeAttribute('src');
    endView = null;
  };
  dialog.addEventListener('close',endView,{signal,once:true});
  dialog.showModal();
  refreshFrame();
}

function browserControls(task, {detail=false} = {}) {
  if(!task.browser?.active || ['completed','cancelled','failed'].includes(task.status))return null;
  const controls=el('div','browser-controls');
  controls.append(button('View Chrome','browser-control',()=>viewBrowser(task.id),'browser'));
  if(task.browser.mode!=='window' || !task.browser.controls)return controls;
  controls.setAttribute('role','group');
  controls.setAttribute('aria-label','Browser window controls');
  controls.dataset.browserTask=task.id;
  controls.setAttribute('aria-busy',String(browserActions.has(task.id)));
  for(const [action,label,symbol,title] of [
    ['show','Show browser','browser','Show this task’s browser window on the computer running tonk.'],
    ['minimize','Minimize browser','minimize','Minimize the window without closing this browser session.'],
  ]) {
    const control=button(label,'browser-control',()=>browserAction(task.id,action),symbol);
    control.dataset.browserTask=task.id;
    control.dataset.browserAction=action;
    control.title=title;
    control.disabled=browserActions.has(task.id);
    controls.append(control);
  }
  return controls;
}
function syncBrowserControls(id) {
  for(const control of document.querySelectorAll('[data-browser-task]')) {
    if(control.dataset.browserTask!==id)continue;
    if(control.tagName==='BUTTON')control.disabled=browserActions.has(id);
    else control.setAttribute('aria-busy',String(browserActions.has(id)));
  }
}
async function browserAction(id,action) {
  if(browserActions.has(id))return;
  browserActions.add(id);syncBrowserControls(id);
  try {
    await api(`/api/tasks/${encodeURIComponent(id)}/browser`,{method:'POST',body:{action}});
    toast(action==='show'?'Browser shown.':'Browser minimized. Your session stays open.');
  } catch(err) { toast(err.message,true); }
  finally {
    browserActions.delete(id);syncBrowserControls(id);
    await refresh();
  }
}
function taskCard(task, showConversation = false) {
  const card=el('article','task-card'); const top=el('div','task-card-top'); const time=el('time','',clockLabel(task.createdAt)); time.title=dateLabel(task.createdAt,true); top.append(taskStatus(task),time);
  card.append(top,button(task.title || task.prompt?.slice(0,100) || 'Untitled task','task-title-button',()=>openTask(task.id)));
  const verification=verificationBadge(task);if(verification)card.append(verification);
  if (showConversation || task.parentId) {
    const conversation=state.conversations.find(c=>c.id===task.conversationId);
    const project=state.projects?.find(p=>p.id===conversation?.projectId);
    const subject=conversation?.title!==task.title ? conversation?.title : null;
    const context=[task.parentId?'Delegated work':null,showConversation && (project?.name || subject)].filter(Boolean).join(' · ');
    if(context)card.append(el('p','task-card-context',context));
  }
  const actions=el('div','task-card-actions');
  if (task.scheduledAt && task.status === 'queued') card.append(el('p','task-card-result',`Starts ${dateLabel(task.scheduledAt,true)}${task.recurrence?' · repeats '+task.recurrence.label:''}`));
  if (task.status === 'paused' && task.recurrence) card.append(el('p','task-card-result',`Repeats ${task.recurrence.label} · paused`));
  if (['integration','a2ui'].includes(task.waitReason) && task.status === 'waiting') {
    actions.append(button('View in chat','view-request',async () => {
      if ($('task-dialog').open) $('task-dialog').close();
      await activateConversation(task.conversationId);
      requestAnimationFrame(()=>{
        const surface=$('chat-messages').querySelector('[data-task="'+CSS.escape(task.id)+'"]');
        surface?.scrollIntoView({block:'center',behavior:'instant'});
        surface?.querySelector('input,button,textarea')?.focus({preventScroll:true});
      });
    }));
  } else if (task.question && task.status === 'waiting') {
    const box=el('div','question-box',task.question); const form=el('form','question-form'); const input=el('input'); input.placeholder='Your answer…'; input.required=true; input.dataset.replyTask=task.id; input.setAttribute('aria-label','Answer tonk’s question'); input.value=replyDrafts.get(task.id) || ''; input.addEventListener('input',()=>replyDrafts.set(task.id,input.value));
    const submit=el('button','','Reply');submit.type='submit';form.append(input,submit);
    form.addEventListener('submit',async(e)=>{ e.preventDefault();const content=input.value.trim();if(!content)return;submit.disabled=true;try{await api(`/api/tasks/${encodeURIComponent(task.id)}/reply`,{method:'POST',body:{content}});replyDrafts.delete(task.id);toast('Answer sent. Back to it.');await refresh();}catch(err){toast(err.message,true);}finally{submit.disabled=false;}});box.append(form);card.append(box);
  } else if (task.error || task.result || task.waitReason) {
    const waitLabel={children:'Waiting for delegated work',budget:'Waiting for your approval to continue',question:'Waiting for your answer'}[task.waitReason] || task.waitReason;
    card.append(el('p','task-card-result',task.error || task.result || waitLabel));
  }
  const browser=browserControls(task);if(browser)card.append(browser);
  actions.append(button('Details','',()=>openTask(task.id)));
  if (['failed','interrupted','paused'].includes(task.status)) actions.append(button('Resume','resume-button',()=>taskAction(task.id,'resume')));
  if (!['completed','cancelled','failed'].includes(task.status)) actions.append(button('Cancel','',()=>taskAction(task.id,'cancel')));
  card.append(actions);return card;
}
let tasksFingerprint = '';
function renderTasks() {
  const fingerprint=JSON.stringify([state.tasks,state.conversations,state.projects?.map(p=>p.name),taskFilter,activeConversation]);
  if(fingerprint===tasksFingerprint)return;
  tasksFingerprint=fingerprint;
  const focused=captureReplyFocus();
  const activity=$('activity-tasks');
  const current=sortedTasks(state.tasks.filter(t=>t.conversationId===activeConversation));
  const active=current.filter(t=>!['completed','cancelled'].includes(t.status));
  const completed=current.filter(t=>t.status==='completed');
  $('activity-subtitle').textContent=active.length?`${active.length} open task${active.length===1?'':'s'}`:completed.length?`${completed.length} completed`:'No tasks yet';
  activity.replaceChildren();
  if(!current.length) {
    const box=el('div','activity-empty');
    box.append(el('h3','','Nothing in motion yet.'),el('p','','Send a task to see its progress here.'));
    activity.append(box);
  } else {
    for(const task of [...active.slice(0,12),...completed.slice(0,3)]) activity.append(taskCard(task));
  }
  const all=$('all-tasks'); all.replaceChildren();
  const filtered=sortedTasks(state.tasks.filter(t=>taskFilter==='all'||(taskFilter==='active'&&!needsAttention(t)&&['queued','running','waiting'].includes(t.status))||(taskFilter==='waiting'&&needsAttention(t))||(taskFilter==='completed'&&t.status==='completed')));
  if(!filtered.length) {
    const title=taskFilter==='all'?'Your first task starts with a conversation.':taskFilter==='waiting'?'You’re all caught up.':'Nothing here yet.';
    const description=taskFilter==='all'?'Tell tonk what you want to get done.':taskFilter==='waiting'?'Questions and tasks needing your attention will appear here.':'Tasks will appear here as the work moves along.';
    const box=empty(taskFilter==='waiting'?'check':'tasks',title,description);
    if(taskFilter==='all')box.append(button('Start a conversation','secondary-button',startNewTask,'plus'));
    all.append(box);
  }
  const groups=[
    {name:'Needs you',test:needsAttention,attention:true},
    {name:'In progress',test:t=>!needsAttention(t)&&['queued','running','waiting'].includes(t.status)},
    {name:'Completed',test:t=>t.status==='completed'},
    {name:'Cancelled',test:t=>t.status==='cancelled'},
  ];
  for(const group of groups) {
    const tasks=filtered.filter(group.test); if(!tasks.length)continue;
    const section=el('section','work-group');
    const heading=el('h2',`work-group-heading${group.attention?' attention':''}`,group.name);
    heading.append(el('span','',String(tasks.length)));
    if (taskFilter==='all' && groups.filter(g=>filtered.some(g.test)).length>1) section.append(heading);
    for(const task of tasks)section.append(taskCard(task,true));
    all.append(section);
  }
  restoreReplyFocus(focused);
}
async function taskAction(id,action) { const task=state.tasks.find(t=>t.id===id);if(action==='resume'&&task?.status==='interrupted'&&!confirm('This task was interrupted. Review its commands for actions that may already have happened before resuming. Resume this task?'))return;try { const updated=await api(`/api/tasks/${encodeURIComponent(id)}/${action}`,{method:'POST',body:{}});const notice=action==='cancel'?(updated?.status==='paused'?'Repeating task paused. Resume it anytime.':'Task cancelled.'):(updated?.recurrence?'Repeating task resumed.':'Task resumed.');toast(notice);await refresh();if($('task-dialog').open)openTask(id); } catch(err){toast(err.message,true);} }
function renderMemories() {
  const query=$('memory-search').value.toLowerCase().trim();const memories=state.memories.filter(m=>`${m.title} ${m.content} ${(m.tags||[]).join(' ')}`.toLowerCase().includes(query));const list=$('memory-list');list.replaceChildren();
  if(!memories.length){list.append(empty('memory',query?'No matching memories.':'No memories yet.',query?'Try a different word or phrase.':'Add a preference here or ask tonk to remember it in chat.'));return;}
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
async function openTask(id, {quiet=false} = {}) {
  const dialog=$('task-dialog');
  if(quiet && (!dialog.open || openTaskId!==id))return;
  openTaskId=id;
  detailTaskFingerprint=JSON.stringify([state.tasks.find(t=>t.id===id),state.events.filter(e=>e.taskId===id)]);
  const request=++taskDetailRequest;
  if(!dialog.open)dialog.showModal();
  if(!quiet)$('task-detail-content').replaceChildren(el('p','modal-description','Loading task…'));
  try{
    const data=await api(`/api/tasks/${encodeURIComponent(id)}`);
    if(request!==taskDetailRequest||openTaskId!==id||!dialog.open)return;
    const focused=captureReplyFocus(), scroll=dialog.scrollTop;
    const task=data.task||data;$('task-dialog-title').textContent=task.title||'Task details';const body=$('task-detail-content');body.replaceChildren(taskStatus(task),el('p','task-detail-prompt',task.prompt||''));const verification=verificationBadge(task);if(verification)body.append(verification);
    if(task.question&&task.status==='waiting')body.append(taskCard(task));
    if(!(task.question&&task.status==='waiting')){const browser=browserControls(task,{detail:true});if(browser)body.append(browser);}
    if(task.result||task.error){const section=el('section','task-detail-section');section.append(el('h3','',task.error?'What needs attention':'Outcome'),renderText(task.result||task.error));section.querySelector('.message-body').style.marginLeft='0';body.append(section);}
    if(data.files?.length){const section=el('section','task-detail-section');section.append(el('h3','','Files from this task'));const files=el('div','artifact-list');for(const file of data.files){const link=el('a','artifact-link');link.href=`/api/tasks/${encodeURIComponent(id)}/files?path=${encodeURIComponent(file.path)}`;link.download=file.path.split('/').at(-1);link.append(icon('file'),el('span','',file.path));if(Number.isFinite(file.size))link.append(el('small','',file.size<1024?`${file.size} B`:`${(file.size/1024).toFixed(1)} KB`));files.append(link);}section.append(files);body.append(section);}
    if(task.status==='interrupted')body.append(el('p','interrupted-note','The service stopped while this task was active. Check the command history for actions that may already have happened before resuming.'));
    const commands=data.commands||[];
    if(commands.length){const section=el('section','task-detail-section');section.append(el('h3','','Commands & evidence'));for(const command of commands){const block=el('div','command-block');const title=el('div','command-title');title.append(el('span','',command.exitCode!=null?`Exit ${command.exitCode}`:command.status||'Command'),el('time','',dateLabel(command.createdAt||command.startedAt,true)));block.append(title,el('pre','',command.command||command.input||''));if(command.output||command.stdout||command.stderr)block.append(el('pre','command-output',command.output||[command.stdout,command.stderr].filter(Boolean).join('\n')));section.append(block);}body.append(section);}
    const footer=el('div','modal-footer');if(['failed','interrupted','paused'].includes(task.status))footer.append(button('Resume task','primary-button',()=>taskAction(task.id,'resume')));if(!['completed','cancelled','failed'].includes(task.status))footer.append(button('Cancel task','text-button',()=>taskAction(task.id,'cancel')));if(footer.children.length)body.append(footer);
    if(quiet)dialog.scrollTop=scroll;
    restoreReplyFocus(focused);
  }catch(err){if(request!==taskDetailRequest||openTaskId!==id||!dialog.open)return;if(!quiet)$('task-detail-content').replaceChildren(el('p','form-error',err.message));else toast(err.message,true);}
}
function openMemory(memory={}) {$('memory-dialog-title').textContent=memory.id?'Edit memory':'Add a memory';$('memory-id').value=memory.id||'';$('memory-title').value=memory.title||'';$('memory-content').value=memory.content||'';$('memory-tags').value=(memory.tags||[]).join(', ');$('memory-error').textContent='';$('memory-dialog').showModal();}
async function deleteMemory(memory){if(!confirm(`Remove “${memory.title}” from current memory? Its Git history remains.`))return;try{await api(`/api/memories/${encodeURIComponent(memory.id)}`,{method:'DELETE'});toast('Memory removed.');snapshotLoaded=false;await refresh();}catch(err){toast(err.message,true);}}
const showSettings = modelSettings({api,refresh,toast,el,icon});
function openSettings(){ showSettings(state,!state.capabilities.configured); }
function resizeComposer(){const input=$('message-input');input.style.height='auto';input.style.height=`${Math.min(input.scrollHeight,220)}px`;}
let creatingConversation=false;
async function newConversation(projectId = projects.activeProject()?.id ?? null){
  if(creatingConversation)return;
  const chat = state.conversations.find(c=>c.id===activeConversation);
  if (!submitting && chat && !chat.updatedAt && (chat.projectId ?? null) === projectId &&
      !state.messages.length && !$('message-input').value && $('schedule-field').classList.contains('hidden')) {
    setView('chat');
    showTools(false);
    $('message-input').focus();
    return;
  }
  creatingConversation=true;
  const generation=conversationGeneration;
  try {
    const result = await api('/api/conversations',{method:'POST',body:{projectId}});
    const created = result.conversation || result;
    if (!created.id) throw new Error('Could not create the conversation.');
    if (generation === conversationGeneration) {
      await activateCreatedChat(created);
      $('message-input').focus();
    } else await refresh();
  }
  catch(err){toast(err.message,true);}
  finally{creatingConversation=false;}
}

function updateSendButton() {
  const ready = Boolean(state.capabilities.configured ?? state.settings.hasApiKey) ||
    Boolean(connectionShortcut($('message-input').value) && !replyTarget && !$('schedule-input').value);
  setHidden($('connect-model'), ready);
  setHidden($('send-button'), !ready);
}
$('message-input').addEventListener('input',updateSendButton);
$('schedule-input').addEventListener('input',updateSendButton);
$('chat-form').addEventListener('submit',async(e)=>{
  e.preventDefault();const content=$('message-input').value.trim();if(!content||submitting)return;
  if (!connectedOnce) {
    toast('Waiting for tonk to reconnect. Your draft is still here.');
    retryConnection();
    return;
  }
  updateSendButton();
  if($('send-button').classList.contains('hidden')){openSettings();toast('Connect a model first. Your message is still here.');return;}
  const scheduledValue=$('schedule-input').value;let scheduledAt;
  if(!scheduledValue && !$('schedule-field').classList.contains('hidden')){
    toast('Choose a start time or remove the schedule to send now.',true);
    $('schedule-input').focus();
    return;
  }
  let recurrence=null;
  if(scheduledValue){const date=new Date(scheduledValue);if(!Number.isFinite(+date)||+date<=Date.now()){toast('Choose a start time in the future.',true);return;}scheduledAt=date.toISOString();recurrence=recurrenceFor($('repeat-input').value,date);}
  const submittedDraft=composerDraft();
  const isSubmittedDraft=draft=>draft&&Object.keys(submittedDraft).every(key=>{
    if(draft[key]===submittedDraft[key])return true;
    // SSE may acknowledge a reply before its POST finishes and clear that target.
    return key==='replyTarget'&&draft.replyTarget===null&&submittedDraft.replyTarget&&state.tasks.some(t=>t.id===submittedDraft.replyTarget&&t.status!=='waiting');
  });
  const targetReply=replyTarget;
  let sentConversation=activeConversation;
  const generation=conversationGeneration;
  saveDraft();
  submitting=true;$('send-button').disabled=true;
  try{
    if(!sentConversation){
      const c=await api('/api/conversations',{method:'POST',body:{}});sentConversation=c.id||c.conversation?.id;if(!sentConversation)throw new Error('Could not create a conversation.');
      if(conversationGeneration===generation && activeConversation===null){activeConversation=sentConversation;rememberChat(sentConversation);}
    }
    if(targetReply&&!scheduledAt)await api(`/api/tasks/${encodeURIComponent(targetReply)}/reply`,{method:'POST',body:{content}});
    else await api('/api/chat',{method:'POST',body:{conversationId:sentConversation,content,...scheduledAt?{scheduledAt}:{},...recurrence?{recurrence}:{}}});
    const stored=conversationDrafts.get(sentConversation);
    if(isSubmittedDraft(stored))clearDraft(sentConversation);
    // A response may arrive after the user switches chats or starts another draft.
    if(activeConversation===sentConversation&&isSubmittedDraft(composerDraft())){
      replyTarget=null;dismissedReplyTarget=null;newTaskIntent=false;
      $('message-input').value='';resizeComposer();$('schedule-input').value='';$('repeat-input').value='';setHidden($('schedule-field'),true);saveDraft();
    }
    await refresh();if(scheduledAt)toast(`Scheduled for ${dateLabel(scheduledAt,true)}${recurrence?' · repeats':''}.`);
  }catch(err){toast(err.message,true);}finally{submitting=false;$('send-button').disabled=false;if(activeConversation===sentConversation&&activeView==='chat'&&!document.querySelector('dialog[open]'))$('message-input').focus();}
});
$('message-input').addEventListener('input',()=>{resizeComposer();saveDraft();});
$('message-input').addEventListener('keydown',(e)=>{
  if(e.isComposing || e.keyCode===229)return;
  if(e.key==='Backspace'&&e.metaKey&&!e.ctrlKey&&!e.altKey&&!e.shiftKey){
    e.preventDefault();
    const input=$('message-input');
    if(!input.value)return;
    input.select();
    // A native editing command preserves Undo; direct value assignment does not.
    try { document.execCommand('delete'); } catch { /* Use the selection API below when unavailable. */ }
    if(input.value){input.setRangeText('',0,input.value.length,'start');input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'deleteContentBackward'}));}
    resizeComposer();saveDraft();
    return;
  }
  if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();$('chat-form').requestSubmit();}
});
$('quick-chat').addEventListener('click',()=>newConversation());
$('new-chat').addEventListener('click',()=>newConversation());
$('new-task').addEventListener('click',startNewTask);
document.querySelectorAll('[data-view]').forEach(n=>n.addEventListener('click',()=>setView(n.dataset.view)));
document.querySelectorAll('[data-close]').forEach(n=>n.addEventListener('click',()=>$(n.dataset.close).close()));
document.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('click',e=>{if(e.target!==dialog)return;const bounds=dialog.getBoundingClientRect();if(e.clientX<bounds.left||e.clientX>bounds.right||e.clientY<bounds.top||e.clientY>bounds.bottom)dialog.close();}));
$('mobile-menu').addEventListener('click',()=>setSidebar(true));
$('close-sidebar').addEventListener('click',()=>setSidebar(false));
$('sidebar-scrim').addEventListener('click',()=>setSidebar(false));
$('toggle-activity').addEventListener('click',()=>setActivity($('toggle-activity').getAttribute('aria-expanded')!=='true'));
$('close-activity').addEventListener('click',()=>setActivity(false));
$('activity-scrim').addEventListener('click',()=>setActivity(false));
$('view-all-work').addEventListener('click',()=>{setActivity(false,false);setTaskFilter('all');setView('tasks');});
$('needs-you-button').addEventListener('click',()=>{setTaskFilter('waiting');setView('tasks');});
$('open-settings').addEventListener('click',()=>{setSidebar(false);openSettings();});$('connect-model').addEventListener('click',openSettings);
$('model-label').addEventListener('click',openSettings);
$('schedule-button').addEventListener('click',()=>{
  showTools(false);
  setHidden($('schedule-field'),false);
  saveDraft();
  $('schedule-input').focus();
});
$('schedule-input').addEventListener('input',saveDraft);
$('clear-schedule').addEventListener('click',()=>{
  $('schedule-input').value='';
  $('repeat-input').value='';
  setHidden($('schedule-field'),true);
  saveDraft();
  updateSendButton();
  $('message-input').focus();
});
$('clear-reply').addEventListener('click',startNewTask);
$('task-filters').addEventListener('click',(e)=>{const tab=e.target.closest('[data-filter]');if(tab)setTaskFilter(tab.dataset.filter);});
$('memory-search').addEventListener('input',renderMemories);$('add-memory').addEventListener('click',()=>openMemory());
$('memory-form').addEventListener('submit',async(e)=>{e.preventDefault();$('memory-error').textContent='';const submit=e.submitter;submit.disabled=true;try{const id=$('memory-id').value;await api('/api/memories',{method:'POST',body:{...id?{id}:{},title:$('memory-title').value.trim(),content:$('memory-content').value.trim(),tags:$('memory-tags').value.split(',').map(x=>x.trim()).filter(Boolean)}});$('memory-dialog').close();toast(id?'Memory updated.':'Good to remember.');snapshotLoaded=false;await refresh();}catch(err){$('memory-error').textContent=err.message;}finally{submit.disabled=false;}});
$('refresh-history').addEventListener('click',()=>{loadHistory();refresh();});
document.addEventListener('keydown',e=>{
  if(document.querySelector('dialog[open]'))return;
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();newConversation();return;}
  const sidebarOpen=$('app').classList.contains('sidebar-open');
  const activityOpen=activityOverlay.matches&&$('toggle-activity').getAttribute('aria-expanded')==='true';
  if(e.key==='Escape') {if(sidebarOpen){e.preventDefault();setSidebar(false);}else if(activityOpen){e.preventDefault();setActivity(false);}return;}
  const drawer=sidebarOpen?$('workspace-sidebar'):activityOpen?$('activity-panel'):null;
  if(e.key==='Tab'&&drawer){
    const items=[...drawer.querySelectorAll('button,a[href],input,select,textarea,[tabindex="0"]')].filter(n=>!n.disabled&&n.offsetParent!==null);
    if(!items.length)return;
    if(e.shiftKey&&(document.activeElement===items[0]||!drawer.contains(document.activeElement))){e.preventDefault();items.at(-1).focus();}
    else if(!e.shiftKey&&(document.activeElement===items.at(-1)||!drawer.contains(document.activeElement))){e.preventDefault();items[0].focus();}
  }
});
$('task-dialog').addEventListener('close',()=>{openTaskId=null;taskDetailRequest++;detailTaskFingerprint='';});
activityOverlay.addEventListener('change',()=>{render();});
window.addEventListener('hashchange',()=>{const next=location.hash.slice(1);if(['chat','tasks','memory','history'].includes(next)&&next!==activeView)setView(next);});
$('new-chat-shortcut').textContent=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘ K':'Ctrl K';
// Keep the latest answer in view when the keyboard or a narrower layout
// changes the viewport, without moving readers who scrolled up.
const chatScroll = $('chat-scroll');
let followingLatest = true;
function updateFollowState() {
  const distance = chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight;
  followingLatest = distance < 8;
  setHidden($('jump-latest'),distance < 120 || $('chat-column').classList.contains('is-empty'));
}
function jumpLatest() {
  chatScroll.scrollTo({top:chatScroll.scrollHeight,behavior:'instant'});
  updateFollowState();
}
$('jump-latest').onclick = ()=>{ jumpLatest(); $('message-input').focus({preventScroll:true}); };
chatScroll.addEventListener('scroll',updateFollowState);
new ResizeObserver(() => {
  if (followingLatest) jumpLatest();
  else updateFollowState();
}).observe(chatScroll);
enableSearch({$,button,el,api,setSidebar,activateConversation});
const projects = projectBrowser({
  $, api, button, el, dateLabel, setHidden, refresh, setSidebar, toast,
  current:()=>({projects:state.projects,conversations:state.conversations,chat:state.conversations.find(c=>c.id===activeConversation)}),
  activate:activateConversation, activateCreatedChat, chatTitle, newChat:newConversation
});
restoreDraft();
restoreConnection();
renderStarters();
setView(activeView);
refresh();
let events;
function connectEvents() {
  events = new EventSource('/api/events');
  events.addEventListener('open',refresh);
  events.addEventListener('change',()=>{snapshotLoaded=false;refresh();if(activeView==='history')loadHistory();});
  events.addEventListener('message',refresh);
  events.addEventListener('error',()=>markConnection(false));
}
connectEvents();

// Keep codes and phone text out of drafts, Markdown, task state and chat history.
const phoneDialog = $('phone-dialog'), turns = $('phone-turns');
let phoneRequest = 0, clearPhone;
function forgetPhone() {
  phoneRequest++;
  clearTimeout(clearPhone);
  turns.replaceChildren();
}
async function managePhone(action) {
  forgetPhone();
  const request = phoneRequest;
  try {
    const result = await api('/api/chat',{method:'POST',headers:{'x-tonk-phone':'manage'},body:{phone:action}});
    if (request !== phoneRequest || !phoneDialog.open) return;
    clearPhone = setTimeout(()=>phoneDialog.close(), 120000);
    if (result.pin && result.callOnly) {
      turns.append(el('p','','Enter this one-time code on the call keypad within two minutes.'), el('code','',result.pin));
      return;
    }
    if (result.code) {
      turns.append(el('p','','Text this within two minutes to pair for ten minutes.'),
        el('code','','PAIR '+result.code), el('p','','For one incoming call, enter this on the keypad.'),
        el('code','',result.pin));
      return;
    }
    if (!result.history.length) turns.append(el('p','',result.callOnly ? 'Choose New codes before calling.' : result.paired ? 'Paired. Waiting for messages.' : 'Choose New codes to pair your phone.'));
    for (const {kind,text,reply} of result.history) {
      const row = el('article');
      row.append(el('strong','',kind),el('p','',text),el('p','','Tonk · '+reply));
      turns.append(row);
    }
  } catch {
    if (request === phoneRequest) turns.textContent = 'Sign in as the owner to manage your phone.';
  }
}
$('open-phone').onclick = () => { phoneDialog.showModal(); managePhone('status'); };
phoneDialog.onclose = forgetPhone;
phoneDialog.querySelectorAll('[data-phone]').forEach(button=>button.onclick=()=>managePhone(button.dataset.phone));
