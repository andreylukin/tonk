import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { request as httpRequest } from 'node:http';
import { EventEmitter } from 'node:events';
import { createApp } from '../src/server.mjs';
import { WebTools } from '../src/web.mjs';

const tool = (id, command) => ({id, name:'bash', arguments:{command}});
const reply = (text = '', toolCalls = []) => ({text, toolCalls, usage:{inputTokens:1,outputTokens:1}});
async function request(app, route, { method = 'GET', data, headers = {} } = {}) {
  return fetch(`${app.url}${route}`, {method, headers:{...(data ? {'content-type':'application/json'} : {}),...headers}, ...(data ? {body:JSON.stringify(data)} : {}), signal:AbortSignal.timeout(10000)});
}
async function api(app, route, options) {
  const response = await request(app,route,options), data = await response.json();
  assert.ok(response.ok,`${response.status} ${route}: ${JSON.stringify(data)}`);
  return data;
}
function waitForTask(app, taskId, status) {
  return new Promise((resolve,reject) => {
    const done = (error,value) => { clearTimeout(timer); app.engine.off('change',check); error ? reject(error) : resolve(value); };
    const check = () => {
      const task = app.engine.store.get('tasks',taskId);
      if (task?.status === status) return done(null,task);
      if (task?.status === 'failed') done(new Error(task.error || 'Task failed'));
    };
    const timer = setTimeout(() => done(new Error(`Timed out waiting for ${status}: ${JSON.stringify(app.engine.store.get('tasks',taskId))}`)),60000);
    app.engine.on('change',check); check();
  });
}
async function configure(app, extra = {}) {
  return api(app,'/api/settings',{method:'PUT',data:{provider:'compatible',model:'deterministic-test-fixture',backend:'unkernel',...extra}});
}

test('real HTTP/CLI loop records memory and checks, pauses for an answer, resumes, downloads an artifact and survives restart', async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'tonk-server-flow-'));
  let modelCalls = 0;
  // This is an injected deterministic TEST fixture, never a production model or simulated browser service.
  const model = async ({messages}) => {
    modelCalls++;
    if (modelCalls === 1) return reply('',[
      tool('prepare','printf "Plan\\n" > report.txt; tonk memory write --title "Weekend preference" --content "Quiet places"; tonk verify "test -s report.txt"; tonk ask "Which day?"'),
      tool('must-skip','printf unexpected > should-not-exist.txt')
    ]);
    if (modelCalls === 2) {
      assert.ok(messages.some(message => message.role === 'user' && message.content === 'Saturday'));
      assert.ok(messages.some(message => message.toolCallId === 'must-skip' && message.content.includes('Not executed')));
      return reply('',[tool('finish','printf "Saturday\\n" >> report.txt; tonk verify "grep -q Saturday report.txt"')]);
    }
    assert.equal(modelCalls,3);
    return reply('Your Saturday plan is saved in report.txt.');
  };
  let app = await createApp({dataDir:dir,port:0,model});
  t.after(async () => { await app.close(); await rm(dir,{recursive:true,force:true}); });
  await configure(app);
  const initial = await api(app,'/api/state');
  const task = await api(app,'/api/chat',{method:'POST',data:{conversationId:initial.conversationId,content:'Make a weekend plan and ask which day.'}});
  const waiting = await waitForTask(app,task.id,'waiting');
  assert.equal(waiting.waitReason,'question'); assert.equal(waiting.question,'Which day?'); assert.equal(modelCalls,1);
  assert.equal(waiting.verification,'check_passed'); assert.equal(waiting.evidence.length,1);
  const waitingDetails = await api(app,`/api/tasks/${task.id}`);
  assert.equal(waitingDetails.commands.length,2); // Main command plus actual separate verification subprocess.
  assert.equal(waitingDetails.commands.filter(c => c.verifier && c.exitCode === 0).length,1);
  assert.ok(waitingDetails.commands.every(c => c.beforeRef && c.afterRef));
  assert.deepEqual(waitingDetails.files.map(file => file.path),['report.txt']);
  const memoryState = await api(app,'/api/state');
  assert.equal(memoryState.memories.length,1); assert.equal(memoryState.memories[0].content,'Quiet places');
  assert.ok(memoryState.messages.some(message => message.content === 'Which day?'));
  const memoryHistory = await api(app,`/api/memories/${memoryState.memories[0].id}/history`);
  assert.ok(memoryHistory.length > 0);
  await api(app,`/api/tasks/${task.id}/reply`,{method:'POST',data:{content:'Saturday'}});
  const completed = await waitForTask(app,task.id,'completed');
  assert.equal(completed.verification,'check_passed'); assert.equal(completed.evidence.length,2); assert.equal(modelCalls,3);
  const artifact = await request(app,`/api/tasks/${task.id}/files?path=report.txt`);
  assert.equal(artifact.status,200); assert.match(artifact.headers.get('content-disposition'),/attachment/);
  assert.equal(await artifact.text(),'Plan\nSaturday\n');
  const history = await api(app,'/api/history'); assert.ok(history.snapshots.length >= 3);
  await app.close();
  app = await createApp({dataDir:dir,port:0,model:async()=>{throw new Error('Completed work must not replay on restart');}});
  const restarted = await api(app,'/api/state');
  assert.equal(restarted.tasks.find(item => item.id === task.id).status,'completed');
  assert.equal(restarted.memories[0].content,'Quiet places');
  assert.ok(restarted.messages.some(message => message.content === 'Your Saturday plan is saved in report.txt.'));
});

test('HTTP rejects hostile hosts/origins and worker tokens, keeps API keys private, and confines artifact downloads', async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'tonk-server-security-'));
  const app = await createApp({dataDir:dir,port:0,model:async()=>reply('Test artifact ready.')});
  t.after(async () => { await app.close(); await rm(dir,{recursive:true,force:true}); });
  const key = 'test-only-private-key-936cb428';
  const saved = await configure(app,{apiKey:key});
  assert.equal(saved.hasApiKey,true); assert.equal('apiKey' in saved,false);
  for (const route of ['/api/settings','/api/state']) {
    const response = await request(app,route), body = await response.text();
    assert.equal(response.status,200); assert.equal(body.includes(key),false); assert.equal(body.includes('"apiKey"'),false);
  }
  assert.ok((await readFile(path.join(dir,'settings.json'),'utf8')).includes(key));
  // Fetch normalizes Host; use raw HTTP so this actually exercises the server's DNS-rebinding boundary.
  const hostileHost = await new Promise((resolve,reject) => {
    const req = httpRequest(`${app.url}/api/state`,{headers:{host:'attacker.invalid'}},res => { res.resume(); res.on('end',() => resolve(res.statusCode)); });
    req.on('error',reject); req.end();
  });
  assert.equal(hostileHost,403);
  for (const origin of ['https://attacker.invalid','null']) {
    const blocked = await request(app,'/api/conversations',{method:'POST',data:{},headers:{origin}});
    assert.equal(blocked.status,403); await blocked.arrayBuffer();
  }
  const unauthorized = await request(app,'/internal/command',{method:'POST',headers:{authorization:'Bearer wrong-token'},data:{taskId:'unknown',args:['memory','list']}});
  assert.equal(unauthorized.status,401); await unauthorized.arrayBuffer();
  const state = await api(app,'/api/state');
  assert.equal(state.conversations.length,1);
  const task = await api(app,'/api/chat',{method:'POST',data:{conversationId:state.conversationId,content:'Create a test artifact'}});
  await waitForTask(app,task.id,'completed');
  const workspace = path.join(dir,'workspaces',task.id);
  await writeFile(path.join(workspace,'report.txt'),'safe artifact');
  await writeFile(path.join(workspace,'.env'),'hidden secret');
  await writeFile(path.join(dir,'outside.txt'),'outside private data');
  await symlink(path.join(dir,'outside.txt'),path.join(workspace,'escape.txt'));
  for (const file of ['../../outside.txt',path.join(dir,'outside.txt'),'escape.txt','.env']) {
    const response = await request(app,`/api/tasks/${task.id}/files?path=${encodeURIComponent(file)}`);
    assert.equal(response.status,400,`Should reject ${file}`);
    const body = await response.text(); assert.equal(body.includes('outside private data'),false); assert.equal(body.includes('hidden secret'),false);
  }
  const listing = await api(app,`/api/tasks/${task.id}`);
  assert.deepEqual(listing.files.map(file => file.path),['report.txt']);
  const valid = await request(app,`/api/tasks/${task.id}/files?path=report.txt`);
  assert.equal(valid.status,200); assert.equal(await valid.text(),'safe artifact');
  const privateRoute = await request(app,'/.tonk/settings.json');
  assert.equal(privateRoute.status,404); assert.equal((await privateRoute.text()).includes(key),false);
});

test('a browser handoff keeps the task and session open through window controls and a normal user reply', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tonk-browser-handoff-'));
  let launches = 0, closed = false, signedIn = false, windowState = 'normal', modelCalls = 0, snapshots = 0, navigationCount = 0, closeCount = 0;
  let signalClosed;
  const browserClosed = new Promise(resolve => { signalClosed = resolve; });
  const context = new EventEmitter();
  // This fixture replaces only Chromium and the model. No requests go to Google or other sites.
  const page = {
    setDefaultTimeout() {},
    isClosed: () => closed,
    async goto(url) { assert.equal(url, 'https://accounts.example.test/login'); navigationCount++; },
    async bringToFront() {},
    async ariaSnapshot() { snapshots++; return signedIn ? 'Inbox fixture' : 'Sign in fixture'; },
    async screenshot({ path: file }) { await writeFile(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=', 'base64')); },
    locator: () => ({ innerText: async () => signedIn ? 'Inbox fixture' : 'Sign in fixture' }),
    url: () => 'https://accounts.example.test/login',
    title: async () => signedIn ? 'Inbox fixture' : 'Sign in fixture',
  };
  context.newPage = async () => page;
  context.pages = () => [];
  context.close = async () => { if (!closed) { closed = true; closeCount++; context.emit('close'); signalClosed(); } };
  context.newCDPSession = async target => {
    assert.equal(target, page);
    return {
      async send(method, params) {
        if (method === 'Browser.getWindowForTarget') return { windowId: 1, bounds: { windowState } };
        if (method === 'Browser.setWindowBounds') { windowState = params.bounds.windowState; return {}; }
        throw new Error(`Unexpected CDP command: ${method}`);
      },
      async detach() {},
    };
  };
  const web = new WebTools({ dataDir: dir, visible: true, chromium: { async launchPersistentContext() { launches++; return context; } } });
  // A scripted model tests the host handoff contract; it does not establish live-model prompt compliance.
  const model = async ({ messages }) => {
    modelCalls++;
    if (modelCalls === 1) return reply('', [tool('open-browser', "tonk browser open 'https://accounts.example.test/login'")]);
    if (modelCalls === 2) return reply('', [tool('request-login', "tonk ask 'Please sign in in the browser, then tell me when you are done.'")]);
    if (modelCalls === 3) {
      assert.ok(messages.some(message => message.role === 'user' && message.content === 'Done'));
      return reply('', [tool('check-login', 'tonk browser snapshot')]);
    }
    assert.equal(modelCalls, 4);
    assert.ok(messages.some(message => message.toolCallId === 'check-login' && message.content.includes('Inbox fixture')));
    return reply('The fixture inbox is open.');
  };
  const app = await createApp({ dataDir: dir, port: 0, model, web });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  await configure(app);
  const initial = await api(app, '/api/state');
  const task = await api(app, '/api/chat', { method: 'POST', data: { conversationId: initial.conversationId, content: 'Open Gmail' } });
  await waitForTask(app, task.id, 'waiting');
  const waiting = await api(app, `/api/tasks/${task.id}`);
  assert.equal(waiting.task.waitReason, 'question');
  assert.deepEqual(waiting.task.browser, { active: true, mode: 'window', controls: true });
  assert.equal(closed, false);
  assert.equal(modelCalls, 2);
  await api(app, `/api/tasks/${task.id}/browser`, { method: 'POST', data: { action: 'minimize' } });
  assert.equal(windowState, 'minimized');
  await api(app, `/api/tasks/${task.id}/browser`, { method: 'POST', data: { action: 'show' } });
  assert.equal(windowState, 'normal');
  assert.equal(modelCalls, 2, 'window controls must not resume or poll the model');
  assert.equal(launches, 1);
  assert.equal(navigationCount, 1);
  assert.equal(snapshots, 1);
  assert.equal(closed, false);
  signedIn = true; // Simulates the human completing login directly in the same browser.
  await api(app, `/api/tasks/${task.id}/reply`, { method: 'POST', data: { content: 'Done' } });
  await waitForTask(app, task.id, 'completed');
  await browserClosed;
  assert.equal(modelCalls, 4);
  assert.equal(snapshots, 2, 'the resumed task observes the same browser again');
  assert.equal(launches, 1);
  assert.equal(closeCount, 1);
  assert.equal(app.engine.store.list('tasks').length, 1);
  const finished = await api(app, `/api/tasks/${task.id}`);
  assert.equal(finished.task.browser, null);
  const staleControl = await request(app, `/api/tasks/${task.id}/browser`, { method: 'POST', data: { action: 'show' } });
  assert.equal(staleControl.status, 400);
  assert.match((await staleControl.json()).error, /no active browser window/);
});

test('legacy native settings migrate to Unkernel and cannot re-enable host execution', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'tonk-settings-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await writeFile(path.join(dataDir, 'settings.json'), JSON.stringify({ backend: 'native', maxWorkers: 2 }));
  const app = await createApp({ dataDir, port: 0 });
  try {
    const settings = await api(app, '/api/settings');
    assert.equal(settings.backend, 'unkernel');
    assert.equal(settings.maxWorkers, 2);
    const rejected = await request(app, '/api/settings', { method: 'PUT', data: { backend: 'native' } });
    assert.equal(rejected.status, 400);
    assert.equal((await api(app, '/api/settings')).backend, 'unkernel');
  } finally { await app.close(); }
});

test('model setup keeps a saved key only for the original provider and endpoint',async t=>{
  const dataDir=await mkdtemp(path.join(tmpdir(),'tonk-destination-'));
  const app=await createApp({dataDir,port:0});
  t.after(async()=>{await app.close();await rm(dataDir,{recursive:true,force:true});});
  const save=data=>api(app,'/api/settings',{method:'PUT',data});
  const original={provider:'openai',model:'test-model',apiKey:'local-fixture-key',baseUrl:'https://api.openai.com/v1'};
  await save(original);
  assert.equal((await save({model:'other',baseUrl:original.baseUrl+'/'})).hasApiKey,true);
  for (const baseUrl of ['http://example.com','https://example.org/?key=invalid','https://user@example.com']) {
    assert.equal((await request(app,'/api/settings',{method:'PUT',data:{baseUrl}})).status,400);
    assert.equal(app.engine.store.publicSettings().hasApiKey,true);
  }
  assert.equal((await save({baseUrl:'https://example.org/v1'})).hasApiKey,false);
  await save(original);
  const local=await save({provider:'compatible',baseUrl:'http://localhost:11434/v1'});
  assert.equal(local.hasApiKey,false);
  assert.equal((await save({provider:'anthropic',apiKey:'second-fixture-key'})).baseUrl,'');
});
