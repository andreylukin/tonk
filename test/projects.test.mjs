import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {createApp} from '../src/server.mjs';

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(),'tonk-project-'));
  const calls = [];
  const start = () => createApp({dataDir,port:0,model:async({messages})=>{
    calls.push(messages);
    return {text:'Ready for '+ messages.at(-1).content,toolCalls:[]};
  }});
  let app = await start();
  t.after(async()=>{await app.close(); await rm(dataDir,{recursive:true,force:true});});
  return {app,calls,restart:async()=>{await app.close();app=await start();return app;}};
}

test('project setup is atomic, revision checked and persistent across restarts',async t=>{
  const {app,restart}=await fixture(t);
  const e = app.engine;
  const before = e.state().conversations.length;
  const {project,conversation} = e.saveProject({name:'  Weekend  ',instructions:'Use miles',notes:'Train timetable'});
  assert.equal(conversation.projectId,project.id);
  assert.equal(project.name,'Weekend');
  for(const data of [{name:'  '},{name:'weekend'},{name:'Too much',notes:'x'.repeat(12001)},{name:'Bad',id:'x'}])
    assert.throws(()=>e.saveProject(data));
  assert.throws(()=>e.createConversation('unknown'));
  assert.equal(e.state().conversations.length,before+1);
  const task=e.createTask({conversationId:conversation.id,content:'Plan a walk'});
  const changed=e.saveProject({name:'Hikes',instructions:'Use km',revision:project.revision},project.id);
  assert.throws(()=>e.saveProject({name:'Old',revision:project.revision},project.id),/changed/);
  const child=e.createTask({conversationId:conversation.id,content:'Find routes',parentId:task.id});
  const next=e.createTask({conversationId:conversation.id,content:'New request'});
  assert.equal(e.store.get('tasks',task.id).project.instructions,'Use miles');
  assert.equal(e.store.get('tasks',child.id).project.instructions,'Use miles');
  assert.equal(e.store.get('tasks',next.id).project.instructions,'Use km');
  assert.ok(!e.state().tasks.some(t=>t.project));
  const resumed = await restart();
  assert.deepEqual(resumed.engine.state().projects,[changed.project]);
  assert.equal(resumed.engine.state().conversations.at(-1).projectId,project.id);
});

test('project setup, notes import, new chat, editing and return to personal on desktop and mobile',async t=>{
  const {app,calls}=await fixture(t);
  if(!app.engine.web.available()) return t.skip('Requires Chromium');
  app.engine.store.saveSettings({provider:'compatible',model:'fixture'});
  const browser=await chromium.launch({executablePath:process.env.TONK_CHROMIUM_PATH||undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1360,height:860}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(6000);
  const snap=async name=>{
    if(process.env.TONK_PROJECT_SHOTS) await page.screenshot({path:join(process.env.TONK_PROJECT_SHOTS,name+'.png'),animations:'disabled'});
  };
  const send=async message=>{
    await page.fill('#message-input',message);
    await page.click('#send-button');
    await page.locator('#chat-messages').getByText('Ready for '+message,{exact:true}).waitFor();
  };
  await page.goto(app.url);
  await page.waitForSelector('#send-button');
  const before = app.engine.state().conversations.length;
  await page.click('#quick-chat');
  await page.keyboard.press('Control+k');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'message-input');
  assert.equal(app.engine.state().conversations.length,before,'New chat reuses a pristine composer');
  await page.fill('#message-input','Personal draft');
  await page.click('#switch-project');
  await page.click('#create-project');
  await page.fill('#project-name','Japan in October');
  await page.fill('#project-instructions','Use trains and show fares in yen.');
  await page.click('#project-reference summary');
  await page.setInputFiles('#notes-file',{name:'trip.md',mimeType:'text/markdown',buffer:Buffer.from('Three nights in Kyoto')});
  await page.waitForFunction(()=>document.querySelector('#project-notes').value.includes('Kyoto'));
  await snap('create');
  // Keep SSE from hiding an activation race on a slow network.
  const gate=Promise.withResolvers();
  await page.route('**/api/state*',async route=>{await gate.promise;await route.continue();});
  try {
    await page.click('#save-project');
    await page.locator('.welcome h1').getByText('Japan in October').waitFor({timeout:1800});
    const id=await page.evaluate(()=>sessionStorage.getItem('tonk.conversation'));
    assert.equal(await page.locator('.conversation-item.active').getAttribute('data-conversation',{timeout:1200}),id);
  } finally {
    gate.resolve();
    await page.unrouteAll({behavior:'wait'});
  }
  await page.locator('.welcome h1').getByText('Japan in October').waitFor();
  await snap('project');
  await send('Kyoto itinerary');
  assert.match(calls[0][0].content,/yen/);
  assert.match(calls[0][0].content,/Three nights/);
  await page.click('#quick-chat');
  await page.waitForSelector('.welcome');
  await page.reload();
  await page.waitForSelector('#project-context');
  await send('Find a train');
  assert.match(calls[1][0].content,/Three nights/);
  assert.ok(!JSON.stringify(calls[1]).includes('Kyoto itinerary'));
  await page.setViewportSize({width:360,height:740});
  await page.click('#switch-project');
  await page.waitForSelector('#edit-project');
  await snap('home');
  await page.click('#edit-project');
  await page.fill('#project-name','Travel');
  await page.click('#save-project');
  await page.getByRole('heading',{name:'Travel',exact:true}).waitFor();
  await page.click('#project-back');
  await page.locator('#project-list').getByText('Personal chats').click();
  assert.equal(await page.textContent('#project-chats .project-row strong'),'Draft · Personal draft');
  assert.ok(!JSON.stringify(app.engine.state().conversations).includes('Personal draft'));
  await page.locator('#project-chats .project-row').first().click();
  assert.equal(await page.inputValue('#message-input'),'Personal draft');
  await send('Personal check');
  assert.doesNotMatch(JSON.stringify(calls[2]),/yen|Kyoto/);
  await page.keyboard.press('Control+Shift+F');
  await page.fill('#chat-search','Three nights');
  await page.getByText('No chats found. Try another word.').waitFor();
  await page.fill('#chat-search','KYOTO ITINERARY');
  await page.locator('#chat-results .chat-result').waitFor();
  await snap('results');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.locator('.message.assistant:focus').waitFor();
  assert.equal(await page.textContent('#project-label'),'Travel');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.deepEqual(errors,[]);
});

test('failure recovery, resume and stopping work remain in the conversation',async t=>{
  const {app}=await fixture(t);
  if (!app.engine.web.available()) return t.skip('Requires Chromium');
  app.engine.store.saveSettings({provider:'compatible',model:'fixture'});
  let turn=0;
  app.engine.model=async ({signal})=>{
    if (++turn===1) throw new Error('The provider rejected the API key.');
    if (turn===2) return {text:'Resumed the request.',toolCalls:[]};
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  };
  const browser=await chromium.launch({executablePath:process.env.TONK_CHROMIUM_PATH||undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:720}});
  page.setDefaultTimeout(8000);
  await page.goto(app.url);
  await page.fill('#message-input','Test recovery');
  await page.click('#send-button');
  const chat=page.locator('#chat-messages');
  await chat.getByText('The provider rejected the API key.').waitFor();
  await chat.getByText('Model settings').click();
  await page.locator('#settings-dialog').waitFor();
  await page.keyboard.press('Escape');
  await chat.getByText('Resume',{exact:true}).click();
  await chat.getByText('Resumed the request.').waitFor();
  assert.equal(await chat.locator('.chat-error').count(),0);
  await page.fill('#message-input','A long-running request');
  await page.click('#send-button');
  await chat.getByText('Stop',{exact:true}).click();
  await chat.getByText('Task cancelled.').waitFor();
  assert.equal(app.engine.state().tasks[0].status,'cancelled');
});

test('long project titles, history navigation and scroll position survive live updates',async t=>{
  const {app}=await fixture(t);
  if(!app.engine.web.available()) return t.skip('Requires Chromium');
  const e=app.engine;
  e.store.saveSettings({provider:'compatible',model:'fixture'});
  const {conversation,project}=e.saveProject({name:'A'.repeat(72)});
  e.store.patch('conversations',conversation.id,{title:'Travel research'});
  for(let i=0;i<100;i++) e.store.message(conversation.id,i%2?'assistant':'user','Message '+i+' '+('Example '.repeat(8)));
  e.createConversation(project.id);
  const browser=await chromium.launch({executablePath:process.env.TONK_CHROMIUM_PATH||undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:680},reducedMotion:'reduce'});
  page.setDefaultTimeout(8000);
  await page.goto(app.url);
  await page.locator('#project-recent').getByText('Travel research').waitFor();
  for(const width of [320,360,700,1024,1360]){
    await page.setViewportSize({width,height:680});
    const overflow=await page.evaluate(()=>['.topbar','.chat-column','.composer-wrap','.chat-messages'].filter(s=>{
      const el=document.querySelector(s); return el.scrollWidth>el.clientWidth+1;
    }));
    assert.deepEqual(overflow,[],String(width));
  }
  await page.locator('#project-recent').getByText('Travel research').click();
  await page.waitForFunction(()=>document.querySelector('#chat-scroll').scrollTop>100);
  await page.locator('#chat-scroll').evaluate(n=>n.scrollTo({top:100,behavior:'instant'}));
  await page.waitForSelector('#jump-latest');
  e.store.message(conversation.id,'assistant','Newest answer');
  e.emit('change');
  await page.getByText('Newest answer').waitFor();
  assert.equal(await page.locator('#chat-scroll').evaluate(n=>n.scrollTop),100);
  await page.click('#jump-latest');
  await page.waitForFunction(()=>{const n=document.querySelector('#chat-scroll');return n.scrollHeight-n.scrollTop-n.clientHeight<2;});
  assert.equal(await page.locator('#jump-latest').isVisible(),false);
});

test('formatted replies stay readable on mobile and leave remote media inert',async t=>{
  const {app}=await fixture(t);
  if(!app.engine.web.available()) return t.skip('Requires Chromium');
  const e=app.engine;
  const chat=e.state().conversationId;
  e.store.message(chat,'user','**literal** [text](https://example.org)');
  e.store.message(chat,'assistant',[
    '## Trip options','','- **Local train** with a transfer','- Direct express','',
    '| Route | Price | Duration | Changes |','|---|---|---|---|','| A | ¥2000 | 2h | 1 |','',
    '[Timetable](https://example.org) [Unsafe](javascript:alert(1))','',
    '![Map](https://example.org/image.jpg)','',
    '<img src="https://example.org/image.jpg" onerror="alert(1)">','',
    '```text','<script>unsafe</script>','```'
  ].join('\n'));
  const browser=await chromium.launch({executablePath:process.env.TONK_CHROMIUM_PATH||undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:360,height:800}});
  const outbound=[];
  page.on('request',r=>{if(!r.url().startsWith(app.url)) outbound.push(r.url());});
  page.setDefaultTimeout(6000);
  await page.goto(app.url);
  const body=page.locator('.assistant .message-body');
  await body.getByRole('heading',{name:'Trip options'}).waitFor();
  assert.equal(await body.locator('li').count(),2);
  assert.equal(await body.locator('th').count(),4);
  assert.equal(await body.locator('a').count(),1);
  assert.equal(await body.locator('a').getAttribute('rel'),'noopener noreferrer');
  assert.equal(await body.locator('script,img,iframe').count(),0);
  assert.equal(await page.locator('.user .message-body a').count(),0);
  assert.equal(await body.locator('pre code').textContent(),'<script>unsafe</script>');
  assert.equal(await page.evaluate(()=>document.querySelector('#chat-scroll').scrollWidth<=innerWidth),true);
  assert.deepEqual(outbound,[]);
  if (process.env.TONK_PROJECT_SHOTS) await page.screenshot({path:join(process.env.TONK_PROJECT_SHOTS,'format.png'),animations:'disabled'});
});

test('two tabs retain their own chat and draft through refreshes and sends',async t=>{
  const {app}=await fixture(t);
  if(!app.engine.web.available())return t.skip('Requires Chromium');
  app.engine.store.saveSettings({provider:'compatible',model:'fixture'});
  const browser=await chromium.launch({executablePath:process.env.TONK_CHROMIUM_PATH||undefined});
  t.after(()=>browser.close());
  const context=await browser.newContext();
  context.setDefaultTimeout(8000);
  const study=await context.newPage();
  const trip=await context.newPage();
  for(const [page,name] of [[study,'Study'],[trip,'Trip']]){
    await page.goto(app.url);
    await page.waitForSelector('#send-button');
    await page.click('#mobile-menu');
    await page.click('#open-projects');
    await page.click('#create-project');
    await page.fill('#project-name',name);
    await page.click('#save-project');
    await page.locator('.welcome h1').getByText(name,{exact:true}).waitFor();
    await page.fill('#message-input',name+' draft');
  }
  await Promise.all([study.reload(),trip.reload()]);
  for(const [page,name] of [[study,'Study'],[trip,'Trip']]){
    await page.locator('.welcome h1').getByText(name,{exact:true}).waitFor();
    assert.equal(await page.inputValue('#message-input'),name+' draft');
  }
  await study.click('#send-button');
  await study.locator('#chat-messages').getByText('Ready for Study draft').waitFor();
  await Promise.all([study.reload(),trip.reload()]);
  await study.locator('#chat-messages').getByText('Ready for Study draft').waitFor();
  assert.equal(await study.inputValue('#message-input'),'');
  assert.equal(await trip.inputValue('#message-input'),'Trip draft');
});

test('first-load recovery preserves early typing and never auto-sends a failed request',async t=>{
  const {app,calls}=await fixture(t);
  if(!app.engine.web.available()) return t.skip('Requires Chromium');
  app.engine.store.saveSettings({provider:'compatible',model:'fixture'});
  const browser=await chromium.launch({executablePath:process.env.TONK_CHROMIUM_PATH||undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:320,height:568}});
  page.setDefaultTimeout(9000);
  let available=false;
  await page.route('**/api/state*',route=>available ? route.continue() : route.fulfill({status:503,json:{error:'Starting'}}));
  await page.goto(app.url);
  await page.waitForSelector('#retry-connection');
  await page.fill('#message-input','Keep this until I send it');
  available=true;
  await page.click('#retry-connection');
  await page.waitForSelector('#send-button');
  await page.waitForSelector('#offline-banner',{state:'hidden'});
  assert.equal(await page.inputValue('#message-input'),'Keep this until I send it');
  await page.route('**/api/chat',route=>route.abort(),{times:1});
  await page.click('#send-button');
  await page.getByText(/Couldn’t reach tonk/).waitFor();
  await page.reload();
  await page.waitForSelector('#send-button');
  assert.equal(await page.inputValue('#message-input'),'Keep this until I send it');
  assert.equal(calls.length,0);
  await page.click('#send-button');
  await page.locator('#chat-messages').getByText('Ready for Keep this until I send it').waitFor();
  assert.equal(calls.length,1);
});

test('project drafts survive dismissal, isolate stale edits and respect navigation during save',async t=>{
  const {app}=await fixture(t);
  if (!app.engine.web.available()) return t.skip('Requires Chromium');
  const browser=await chromium.launch({executablePath:process.env.TONK_CHROMIUM_PATH||undefined});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:360,height:740}});
  page.setDefaultTimeout(8000);
  const openNew=async()=>{
    await page.click('#switch-project');
    await page.click('#create-project');
  };
  await page.goto(app.url);
  await page.waitForSelector('#connect-model');
  await openNew();
  await page.fill('#project-name','Gardening');
  await page.fill('#project-instructions','Use native plants.');
  await page.click('#project-reference summary');
  await page.setInputFiles('#notes-file',{name:'yard.txt',mimeType:'text/plain',buffer:Buffer.from('Full sun')});
  await page.waitForFunction(()=>document.querySelector('#project-notes').value==='Full sun');
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForSelector('#connect-model');
  await openNew();
  assert.equal(await page.inputValue('#project-name'),'Gardening');
  assert.equal(await page.inputValue('#project-notes'),'Full sun');
  const gate=Promise.withResolvers();
  await page.route('**/api/projects',async route=>{await gate.promise;await route.continue();});
  try {
    await page.click('#save-project');
    await page.locator('#save-project:disabled').waitFor();
    await page.keyboard.press('Escape');
    await page.fill('#message-input','Still personal');
    await openNew();
    await page.fill('#project-name','Next idea');
  } finally { gate.resolve(); }
  await page.getByText('Saved Gardening.').waitFor();
  assert.equal(await page.inputValue('#project-name'),'Next idea');
  assert.equal(await page.inputValue('#message-input'),'Still personal');
  assert.equal(await page.textContent('#project-label'),'Projects');
  await page.click('#cancel-project');
  await page.click('#create-project');
  assert.equal(await page.inputValue('#project-name'),'');
  await page.click('#project-back');
  await page.locator('#project-list').getByText('Gardening').click();
  await page.click('#edit-project');
  await page.fill('#project-instructions','My unsaved version');
  await page.keyboard.press('Escape');
  const [project]=app.engine.state().projects;
  app.engine.saveProject({name:project.name,instructions:'Another tab',revision:project.revision},project.id);
  await page.reload();
  await page.waitForSelector('#connect-model');
  await page.click('#switch-project');
  await page.locator('#project-list').getByText('Gardening').click();
  await page.click('#edit-project');
  assert.equal(await page.inputValue('#project-instructions'),'My unsaved version');
  assert.equal(await page.isDisabled('#save-project'),true);
  await page.click('#cancel-project');
  await page.click('#edit-project');
  assert.equal(await page.inputValue('#project-instructions'),'Another tab');
  assert.equal(await page.isDisabled('#save-project'),false);
});
