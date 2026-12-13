import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WebTools } from '../src/web.mjs';

function site(req, res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (req.url === '/missing') { res.writeHead(404); return res.end('Not found'); }
  if (req.url === '/redirect') { res.writeHead(302, {location:'/long'}); return res.end(); }
  if (req.url === '/long') return res.end('<title>Long story</title><p>' + 'a'.repeat(42000) + '</p><button>End of story</button>');
  if (req.url === '/child') return res.end('<title>Receipt</title><p>Payment received</p>');
  res.end(`<!doctype html><title>Checkout</title>
    <label>Notes<input id="notes"></label>
    <label>Password<input type="password" value="local-password"></label>
    <label>Code<input autocomplete="one-time-code" value="local-code"></label>
    <label>Card<input autocomplete="cc-number" value="local-card"></label>
    <button onclick="document.title='Saved '+(++window.saves)">Save draft</button>
    <button onclick="setTimeout(() => this.textContent='Ready!', 50)">Prepare</button>
    <a href="/child" target="_blank">View receipt</a>
    <a download href="data:text/plain,receipt">Download</a>
    <input type="file" aria-label="Attachment">
    <script>window.saves=0</script>`);
}

function ref(tree, label) {
  const line = tree.split('\n').find(s => s.includes('"' + label + '"') && s.includes('[ref='));
  const match = line?.match(/\[ref=(e\d+)\]/);
  assert.ok(match, 'Missing browser reference for ' + label);
  return match[1];
}

const available = new WebTools({ dataDir: tmpdir() }).available();
describe('Chromium journeys on a loopback website', { skip: !available && 'Chromium unavailable' }, () => {
  let root, web, origin, server, counter = 0;
  before(async () => {
    root = await mkdtemp(join(tmpdir(),'tonk-journeys-'));
    web = new WebTools({ dataDir: root, visible: false });
    server = createServer(site);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
    // Keep one blank tab so each case can have a fresh task without a cold launch.
    await web.session('keeper');
  });
  after(async () => {
    try {
      await web?.close();
    } finally {
      if (server?.listening) await new Promise(resolve => server.close(resolve));
      if (root) await rm(root, { recursive: true, force: true });
    }
  });

  async function checkout(t) {
    const id = 'order-' + ++counter;
    t.after(() => web.releaseTask(id));
    const run = (...args) => web.browser(id,args);
    const { snapshot } = await run('open',origin);
    const { page } = await web.session(id);
    return { id, run, page, snapshot };
  }

  for (const action of ['open','new']) {
    it('invalid ' + action + ' preserves the active tab and usable controls', async t => {
      const {run,snapshot} = await checkout(t);
      const original = await run('tabs');
      await assert.rejects(run(action,'about:blank'),/http/);
      assert.deepEqual(await run('tabs'),original);
      assert.equal((await run('click',ref(snapshot,'Save draft'))).title,'Saved 1');
    });
  }

  for (const label of ['Password','Code','Card']) {
    it(label + ' stays out of text snapshots and requires manual input', async t => {
      const {run,page,snapshot} = await checkout(t);
      for (const text of [snapshot, await run('resource','snapshot.yaml'), await run('resource','page.txt')])
        assert.doesNotMatch(text,/local-(password|code|card)/);
      const control = page.getByLabel(label);
      const before = await control.inputValue();
      const current = await run('snapshot');
      await assert.rejects(run('fill',ref(current.snapshot,label),'replacement'),/handoff/);
      assert.equal(await control.inputValue(),before);
    });
  }

  it('sensitive edits leave the masked screenshot unchanged in both the viewer and guest', async t => {
    const { id, run, page } = await checkout(t);
    const frame = () => web.view(id, { action:'frame' }, () => false);
    const before = await frame();
    // Change only the displayed text. A missing mask on any one field changes pixels.
    await page.locator('input').evaluateAll(fields => {
      for (const field of fields.slice(1, 4)) field.value = 'x';
    });
    assert.equal((await frame()).image === before.image, true, 'Viewer exposed a sensitive edit');
    assert.equal((await run('resource', 'screenshot.png')) === before.image, true, 'Guest exposed a sensitive edit');
    await page.getByLabel('Notes').evaluate(field => { field.value = 'ordinary edit'; });
    assert.equal((await frame()).image === before.image, false, 'Viewer must still update ordinary content');
  });

  it('a failed batch reports its successful prefix and skips the remaining actions', async t => {
    const {run,snapshot,page} = await checkout(t);
    const save = ['click',ref(snapshot,'Save draft')];
    const result = await run('act',JSON.stringify([save,['click','e999999'],save]));
    assert.equal(result.completed,1);
    assert.match(result.error,/stale/);
    assert.equal(await page.title(),'Saved 1');
    assert.equal((await run('click',ref(result.snapshot,'Save draft'))).title,'Saved 2');
  });

  it('invalid and oversized batches fail before performing their first action', async t => {
    const {run,snapshot,page} = await checkout(t);
    const save = ['click',ref(snapshot,'Save draft')];
    for (const steps of [[],[save,['unknown']], [save,['press',123]],Array(9).fill(save)]) {
      await assert.rejects(run('act',JSON.stringify(steps)),/action arrays/);
      assert.equal(await page.title(),'Checkout');
    }
    assert.equal((await run('act', JSON.stringify(Array(8).fill(save)))).completed,8);
    assert.equal(await page.title(),'Saved 8');
  });

  it('a conditional wait observes asynchronous changes and returns fresh controls', async t => {
    const {run,snapshot} = await checkout(t);
    const batch = [['click', ref(snapshot,'Prepare')], ['wait','Ready!']];
    const result = await run('act',JSON.stringify(batch));
    assert.equal(result.completed,2);
    assert.match(result.snapshot,/Ready!/);
    assert.doesNotMatch(result.snapshot,/Prepare/);
  });

  it('two simultaneous requests using the same ref cannot submit twice', async t => {
    const {run,page,snapshot} = await checkout(t);
    const save = ref(snapshot,'Save draft');
    const outcomes = await Promise.allSettled([run('click',save),run('click',save)]);
    assert.equal(outcomes.filter(o => o.status === 'fulfilled').length,1);
    assert.match(outcomes.find(o => o.status === 'rejected').reason.message,/stale/);
    assert.equal(await page.title(),'Saved 1');
  });

  it('a popup belongs only to its opener task and closes back to the original page', async t => {
    const {run,page,snapshot} = await checkout(t);
    const other = await checkout(t);
    const [popup] = await Promise.all([page.waitForEvent('popup'),run('click',ref(snapshot,'View receipt'))]);
    await popup.waitForLoadState('domcontentloaded');
    const tabs = JSON.parse(await run('resource','tabs.json'));
    assert.equal(tabs.length,2);
    const receipt = tabs.find(tab => tab.url === origin + '/child');
    assert.ok(receipt);
    await assert.rejects(other.run('switch',receipt.id),/Unknown task tab/);
    assert.equal((await run('switch',receipt.id)).title,'Receipt');
    assert.equal((await run('close')).title,'Checkout');
    await assert.rejects(run('close'),/last task tab/);
    assert.equal((await other.run('tabs')).tabs.length,1);
  });

  it('a cancelled wait releases just its own task and leaves adjacent work usable', async t => {
    const {id,page} = await checkout(t);
    const other = await checkout(t);
    const abort = new AbortController();
    const closed = page.waitForEvent('close');
    const waiting = web.browser(id,['wait','Unavailable state'],abort.signal);
    const rejected = assert.rejects(waiting, /abort|closed|cancel/i);
    abort.abort();
    await Promise.all([rejected,closed]);
    assert.equal(web.state(id),null);
    assert.equal((await other.run('click',ref(other.snapshot,'Save draft'))).title,'Saved 1');
  });

  it('read follows redirects and find can reach a control beyond the snapshot budget', async t => {
    const {run} = await checkout(t);
    const read = await run('read',origin + '/redirect');
    assert.equal(read.url,origin + '/long');
    assert.equal(read.truncated,true);
    assert.equal(read.content.length,40000);
    assert.equal((await run('snapshot')).truncated,true);
    assert.match((await run('find','END OF STORY')).snapshot,/End of story/);
    await assert.rejects(run('read',origin + '/missing'),/404/);
    assert.equal((await run('open',origin)).title,'Checkout');
  });

  it('a manual edit invalidates agent references and preserves Unicode', async t => {
    const {id,run,page,snapshot} = await checkout(t);
    const field = page.getByLabel('Notes');
    await field.focus();
    const {revision} = await web.view(id,{action:'frame'},() => true);
    for (const key of '東京 🦊') await web.view(id,{action:'key',key,revision},() => true);
    assert.equal(await field.inputValue(),'東京 🦊');
    await assert.rejects(run('click',ref(snapshot,'Save draft')),/stale/);
    await assert.rejects(web.view(id,{action:'key',key:'z',revision},() => false),/waiting task/);
    assert.equal(await field.inputValue(),'東京 🦊');
    assert.doesNotMatch((await run('snapshot')).snapshot,/東京/);
  });

  it('a stale view cannot type into a reopened task browser', async t => {
    const {id,run} = await checkout(t);
    const {revision} = await web.view(id,{action:'frame'},() => true);
    await web.releaseTask(id);
    await run('open',origin);
    const input = (await web.session(id)).page.getByLabel('Notes');
    await input.focus();
    await assert.rejects(web.view(id,{action:'key',key:'a',revision},() => true),/current view/);
    assert.equal(await input.inputValue(),'');
  });

  it('downloads preserve existing files and upload exposes the intended name, MIME type and bytes', async t => {
    const {id,run,page,snapshot} = await checkout(t);
    const workspace = join(root,'workspaces',id);
    await mkdir(workspace,{recursive:true});
    const filename = 'quote (1).csv';
    const file = join(workspace,filename);
    const csv = 'city,price\nTokyo,250';
    await writeFile(file,csv);
    await assert.rejects(run('download',ref(snapshot,'Download'),filename),/EEXIST|already exists/);
    assert.equal(await readFile(file,'utf8'),csv);
    const fresh = await run('snapshot');
    await run('upload',ref(fresh.snapshot,'Attachment'),filename);
    const actual = await page.getByLabel('Attachment').evaluate(async input => {
      const file = input.files[0];
      return [file.name,file.type,await file.text()];
    });
    assert.deepEqual(actual,[filename,'text/csv',csv]);
  });
});
