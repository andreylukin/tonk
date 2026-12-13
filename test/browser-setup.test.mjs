import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { browserEnv, openSetup } from '../src/browser-setup.mjs';
import { WebTools } from '../src/web.mjs';
import { createApp } from '../src/server.mjs';

async function fixture(t, opts = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'tonk-setup-'));
  const child = new EventEmitter();
  child.kill = () => child.emit('exit', 0);
  const launches = [];
  const web = new WebTools({ dataDir, visible:false, chromium: { executablePath: () => 'chromium' },
    setupLauncher: async (...args) => { launches.push(args); return child; }, ...opts });
  t.after(async () => { await web.close(); await rm(dataDir, {recursive:true, force:true}); });
  return { web, child, launches, dataDir };
}

test('desktop environment excludes password managers and application secrets', () => {
  assert.deepEqual(browserEnv({DISPLAY:':0', HOME:'/home/test', BW_SESSION:'secret', OP_SESSION_personal:'secret',
    TONK_API_KEY:'secret', OPENAI_API_KEY:'secret', NODE_OPTIONS:'secret'}), {DISPLAY:':0',HOME:'/home/test'});
});

test('setup locks the profile, publishes no task or frame, and unlocks on exit', async t => {
  const {web, child, launches, dataDir} = await fixture(t);
  await web.startSetup();
  assert.equal(web.setupStatus(), 'open');
  assert.equal(launches[0][1], join(dataDir,'browser','shared'));
  assert.equal(web.state('setup'), null);
  await assert.rejects(web.session('a'), /sign-in window/);
  await assert.rejects(web.startSetup(), /busy/);
  assert.equal(launches.length, 1);
  child.emit('exit', 0);
  assert.equal(web.setupStatus(), 'ready');
  await web.startSetup();
  await web.close();
  assert.equal(web.setupStatus(), 'ready');
});

test('setup errors are generic and retryable', async t => {
  const { web } = await fixture(t, {setupLauncher: async () => { throw Error('private path'); }});
  await assert.rejects(web.startSetup(), {message:'Could not open Chrome. Check the browser installation and desktop session.'});
  assert.equal(web.setupStatus(), 'failed');
  await assert.rejects(web.startSetup(), /Could not open/);
});

test('only a local same-origin setup request with no parameters can open Chrome', async t => {
  const {web, dataDir, launches, child} = await fixture(t);
  const app = await createApp({dataDir, web, port:0});
  try {
    const send = (origin, action, body = {}) => fetch(app.url+'/api/browser/setup', {
      method:'POST', headers:{origin, 'x-tonk-setup':action}, body:JSON.stringify(body)
    });
    assert.equal((await send('https://other.test','open')).status,403);
    assert.equal((await send(app.url,'')).status,403);
    assert.equal((await send(app.url,'open',{profile:'/other'})).status,400);
    assert.equal(launches.length,0);
    assert.deepEqual(await (await send(app.url,'open')).json(),{status:'open'});
    assert.equal(app.engine.state().capabilities.browserSetup,'open');
    child.emit('exit',1);
    assert.equal(app.engine.state().capabilities.browserSetup,'failed');
    assert.equal(app.engine.state().tasks.length,0);
  } finally { await app.close(); }
});

test('a local fixture preference survives setup and a task starts on a blank tab', async t => {
  const {web, dataDir} = await fixture(t, {chromium:undefined, setupLauncher:async (executablePath, profile) => {
    const context = await chromium.launchPersistentContext(profile, {
      executablePath, headless:true, ignoreDefaultArgs:['--password-store=basic','--use-mock-keychain']
    });
    const page = context.pages()[0];
    await page.goto(app.url);
    await page.evaluate(() => localStorage.setItem('fixture-pref','compact'));
    const child = new EventEmitter();
    child.kill = async () => { await context.close(); child.emit('exit',0); };
    return child;
  }});
  if (!web.available()) return t.skip('Chromium unavailable');
  const app = await createApp({dataDir,web,port:0});
  try {
    await web.startSetup();
    await web.setupProcess.kill();
    const {page} = await web.session('first');
    assert.equal(page.url(),'about:blank');
    await page.goto(app.url);
    assert.equal(await page.evaluate(() => localStorage.getItem('fixture-pref')), 'compact');
    await assert.rejects(web.startSetup(), /busy/);
    await web.releaseTask('first');
    assert.equal(web.setupStatus(),'ready');
  } finally { await app.close(); }
});

test('native setup starts only the private profile and local instructions', {skip:process.platform === 'win32'}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tonk desktop '));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const executable = join(dir, 'browser');
  await writeFile(executable, '#!/bin/sh\nprintf "%s\\n" "$@" > "$0.args"\n', {mode:0o700});
  const child = await openSetup(executable, dir);
  const code = await new Promise(resolve => child.once('exit',resolve));
  assert.equal(code, 0);
  const args = (await readFile(executable+'.args','utf8')).trim().split('\n');
  assert.equal(args[0], '--user-data-dir=' + dir);
  assert.equal(args.at(-1), new URL('../docs/browser-setup.html',import.meta.url).href);
  assert.ok(!args.some(arg => /remote-debugging|no-sandbox|disable-extensions/.test(arg)));
});
