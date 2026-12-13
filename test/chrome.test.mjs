import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebTools } from '../src/web.mjs';
import { Runtime } from '../src/runtime.mjs';

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'tonk-chrome-'));
  const web = new WebTools({ dataDir, visible: false });
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(`<title>Inbox</title><h1>Inbox</h1>
      <label>Query<input></label><input type="password" value="secret123">
      <button onclick="this.textContent='Done'">Save</button>
      <iframe srcdoc="<button onclick='this.textContent=123'>Archive</button>"></iframe>
      <a download="note.txt" href="data:text/plain,example">Download note</a>
      <input aria-label="Attach" type="file" onchange="document.title=this.files[0].name">
      <p id="marker"></p>
      <script>marker.innerText=localStorage.visited || 'First visit';localStorage.visited='Returning';</script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await web.close();
    server.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  return { dataDir, web, url: 'http://127.0.0.1:' + server.address().port };
}

function ref(tree, name) {
  const line = tree.split('\n').find(line => line.includes(name) && line.includes('[ref='));
  assert.ok(line, tree);
  return line.match(/\[ref=(e\d+)\]/)[1];
}

test('Playwright snapshots, stale refs, tasks, frames and persistent profile', async t => {
  const { web, url } = await fixture(t);
  if (!web.available()) return t.skip('Chromium unavailable');
  const run = (...args) => web.browser('a', args);
  const first = await run('open',url);
  assert.match(first.snapshot, /First visit/);
  assert.doesNotMatch(first.snapshot, /secret123/);
  assert.equal(first.image, undefined);
  const field = ref(first.snapshot, 'Query');
  const save = ref(first.snapshot, 'Save');
  const result = await run('act', JSON.stringify([['fill',field,'hi'],['click',save],['wait','Done']]));
  assert.equal(result.completed,3,JSON.stringify(result));
  await assert.rejects(run('click',save), /stale/);
  const archived = await run('click',ref(result.snapshot,'Archive'));
  assert.match(archived.snapshot, /123/);
  const search = await run('find','Done');
  assert.match(search.snapshot,/Done/);
  assert.doesNotMatch(search.snapshot,/Query/);
  const shot = await run('screenshot');
  assert.equal((await readFile(shot.image)).subarray(1,4).toString(),'PNG');
  await run('new',url);
  const other = await web.browser('b',['open',url]);
  assert.match(other.snapshot,/Returning/);
  assert.equal((await run('tabs')).tabs.length,2);
  assert.equal((await web.browser('b',['tabs'])).tabs.length,1);
  await assert.rejects(web.browser('b',['switch','t2']),/Unknown task tab/);
  assert.match((await run('switch','t1')).snapshot,/Done/);
  await run('close');
  await web.releaseTask('a');
  assert.match((await web.browser('b',['text'])).text,/Returning/);
  await web.releaseTask('b');
  assert.match((await run('read',url)).content,/Returning/);
});

test('Unkernel drives real Chromium through the OpenAI MCPFS Chrome server', async t => {
  const { dataDir, web, url } = await fixture(t);
  const runtime = new Runtime({ dataDir, hostCommand: async ({taskId,args,signal}) => {
    assert.equal(args[0], 'browser');
    return web.browser(taskId,args.slice(1),signal);
  }});
  t.after(() => runtime.close());
  if (!runtime.mcpfs || !web.available()) return t.skip('Requires MCPFS and Chromium');
  const r = await runtime.execute({ taskId:'guest', command:`
    set -eo pipefail
    cd /mcp/chrome
    ./tools/open --url ${url} >/dev/null
    cat resources/chrome/page/snapshot.yaml > /tmp/before
    cat /tmp/before
    ref=$(sed -n '/Save/s/.*ref=\\(e[0-9]*\\).*/\\1/p' /tmp/before)
    ./tools/click --ref "$ref"
    grep Done resources/chrome/page/snapshot.yaml
    cat resources/chrome/page/snapshot.yaml > /tmp/download
    ref=$(sed -n '/Download note/s/.*ref=\\(e[0-9]*\\).*/\\1/p' /tmp/download)
    ./tools/download --ref "$ref" --file note.txt
    grep example /workspace/note.txt
    cat resources/chrome/page/snapshot.yaml > /tmp/upload
    ref=$(sed -n '/Attach/s/.*ref=\\(e[0-9]*\\).*/\\1/p' /tmp/upload)
    ./tools/upload --ref "$ref" --file note.txt | grep note.txt
    cat resources/chrome/page/screenshot.png > /tmp/picture
    od -An -tx1 -N4 /tmp/picture
  ` });
  assert.equal(r.exitCode,0,r.output);
  assert.match(r.stdout,/89 50 4e 47/);
  assert.doesNotMatch(r.stdout,/secret123/);
});

test('task viewer accepts human input only during a question and rejects stale frames', async t => {
  const { dataDir, web, url } = await fixture(t);
  if (!web.available()) return t.skip('Chromium unavailable');
  const { createApp } = await import('../src/server.mjs');
  const { chromium } = await import('playwright');
  const app = await createApp({dataDir, port:0, web});
  const browser = await chromium.launch({executablePath:process.env.TONK_CHROMIUM_PATH});
  try {
    const task = app.engine.createTask({conversationId:app.engine.state().conversationId, content:'Review the form'});
    await web.browser(task.id,['open',url]);
    const target = (await web.session(task.id)).page;
    const view = (body,origin=app.url) => fetch(app.url + '/api/tasks/' + task.id + '/view', {
      method:'POST', headers:{origin,'content-type':'application/json'}, body:JSON.stringify(body)
    });
    const frame = await (await view({action:'frame'})).json();
    assert.equal(frame.interactive,false);
    const key = {action:'key',key:'x',revision:frame.revision};
    assert.equal((await view(key)).status,400);
    assert.equal((await view(key,'https://other.example')).status,403);
    app.engine.store.patch('tasks',task.id,{status:'waiting',waitReason:'question',question:'Check this form'});
    const ui = await browser.newPage();
    await ui.goto(app.url + '/#tasks');
    await ui.getByRole('button',{name:'View Chrome'}).first().click();
    await ui.getByRole('button',{name:'Take control'}).click();
    const image = ui.locator('#chrome-frame');
    await ui.waitForFunction(() => document.querySelector('#chrome-frame').naturalWidth > 0);
    const box = await image.boundingBox();
    const field = await target.locator('input').first().boundingBox();
    await image.click({position:{x:(field.x+5)*box.width/1280,y:(field.y+5)*box.height/900}});
    await ui.keyboard.press('x');
    await target.waitForFunction(() => document.querySelector('input').value === 'x',null,{timeout:5000});
    await target.reload();
    assert.equal((await view(key)).status,400);
    await ui.getByRole('button',{name:'Close browser view'}).click();
    assert.equal(await ui.locator('#chrome-dialog').isVisible(),false);
  } finally {
    await browser.close();
    await app.close();
  }
});
