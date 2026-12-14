import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createApp } from '../src/server.mjs';
import { createProxyOwnerVerifier } from '../src/phone-owner.mjs';
import { startOwnerCheck } from '../src/phone-owner-check.mjs';

const executablePath = process.env.PHONE_CHROMIUM || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : chromium.executablePath());
const ownerEmail = 'owner@synthetic.invalid';
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
async function stubProxy(t, { slow = false } = {}) {
  const seen = [];
  const s = http.createServer((req, res) => {
    seen.push({ url: req.url, forged: 'x-auth-request-email' in req.headers || 'x-forwarded-email' in req.headers });
    if (slow) return;
    const who = { owner: ownerEmail, other: 'other@synthetic.invalid' }[/(?:^|; )_oauth2_proxy=(\w+)/.exec(req.headers.cookie ?? '')?.[1]];
    if (req.url !== '/oauth2/auth' || !who) return res.writeHead(401).end();
    res.writeHead(202, { 'x-auth-request-email': who }).end();
  });
  await new Promise(r => s.listen(0, '127.0.0.1', r)); t.after(() => new Promise(r => { s.closeAllConnections(); s.close(r); }));
  return { url: `http://127.0.0.1:${s.address().port}/oauth2/auth`, seen };
}
const phoneCall = (app, action, cookie) => fetch(app.url + '/api/chat', { method: 'POST', headers: { origin: app.url, 'x-tonk-phone': 'manage', ...(cookie ? { cookie } : {}) }, body: JSON.stringify({ phone: action }) });
const state = async app => (await fetch(app.url + '/api/state')).json();
const noModel = async () => { throw new Error('phone must not reach the model'); };

test('owner verifier trusts only oauth2-proxy: no cookie, other user, forged headers, slow or dead proxy all fail', async t => {
  const p = await stubProxy(t);
  const v = createProxyOwnerVerifier({ endpoint: p.url, ownerEmail });
  assert.equal(await v('_oauth2_proxy=owner'), true);
  assert.equal(await v('_oauth2_proxy=other'), false);
  assert.equal(await v('_oauth2_proxy=nobody'), false);
  assert.equal(await v(undefined), false);
  assert.equal(await v('a=b\r\nX-Auth-Request-Email: ' + ownerEmail), false);
  assert.ok(p.seen.every(r => !r.forged && r.url === '/oauth2/auth'), 'only the cookie is forwarded, to the fixed endpoint');
  const slow = await stubProxy(t, { slow: true });
  assert.equal(await createProxyOwnerVerifier({ endpoint: slow.url, ownerEmail, timeoutMs: 100 })('_oauth2_proxy=owner'), false);
  assert.equal(await createProxyOwnerVerifier({ endpoint: 'http://127.0.0.1:65001/oauth2/auth', ownerEmail })('_oauth2_proxy=owner'), false);
  assert.throws(() => createProxyOwnerVerifier({ endpoint: 'https://clanky.chat/oauth2/auth', ownerEmail }));
});

test('login-only mode needs only the owner email, opens nothing, and never arms', async t => {
  const p = await stubProxy(t);
  assert.equal(await startOwnerCheck({}), null);
  assert.equal(await startOwnerCheck({ TONK_LIVE_PHONE: '0' }), null);
  assert.equal(await startOwnerCheck({ TONK_LIVE_PHONE: '1', TONK_PHONE_OWNER_EMAIL: ownerEmail }), null, 'live mode is not in this build and stays off');
  await assert.rejects(startOwnerCheck({ TONK_LIVE_PHONE: 'dry' }), 'owner email required');
  const live = await startOwnerCheck({ TONK_LIVE_PHONE: 'dry', TONK_PHONE_OWNER_EMAIL: ownerEmail, TONK_PHONE_AUTH_URL: p.url });
  assert.equal(live.ingress, null);
  for (const action of ['status', 'pair', 'disconnect', 'unlock', 'x']) {
    const r = await live.bridge.control('_oauth2_proxy=owner', action);
    assert.equal(r.pin, undefined); assert.equal(r.code, undefined); assert.equal(r.history[0].kind, 'Owner check');
  }
  await assert.rejects(live.bridge.control('_oauth2_proxy=other', 'status'));
  await assert.rejects(live.bridge.control(undefined, 'status'));
});

test('staging then rollback through the real server: baseline, dry run, baseline again on the same data', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tonk-login-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const p = await stubProxy(t);
  let app = await createApp({ port: 0, dataDir: dir, model: noModel });
  const base = await state(app);
  assert.equal(base.phoneEnabled, undefined);
  assert.equal((await phoneCall(app, 'status', '_oauth2_proxy=owner')).status, 403);
  await app.close();
  const live = await startOwnerCheck({ TONK_LIVE_PHONE: 'dry', TONK_PHONE_OWNER_EMAIL: ownerEmail, TONK_PHONE_AUTH_URL: p.url });
  app = await createApp({ port: 0, dataDir: dir, model: noModel, phone: live.bridge });
  assert.equal((await state(app)).phoneEnabled, true);
  const ok = await phoneCall(app, 'status', '_oauth2_proxy=owner');
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).history[0].kind, 'Owner check');
  for (const bad of [undefined, '_oauth2_proxy=other', '_oauth2_proxy=nobody']) assert.equal((await phoneCall(app, 'status', bad)).status, 403);
  assert.equal((await fetch(app.url + '/api/chat', { method: 'POST', headers: { origin: 'https://evil.invalid', 'x-tonk-phone': 'manage', cookie: '_oauth2_proxy=owner' }, body: '{"phone":"status"}' })).status, 403, 'cross-origin refused');
  assert.equal((await fetch(app.url + '/api/chat', { method: 'POST', headers: { origin: app.url, cookie: '_oauth2_proxy=owner' }, body: '{"phone":"status"}' })).status, 403, 'management header required');
  await app.close();
  app = await createApp({ port: 0, dataDir: dir, model: noModel });
  const after = await state(app);
  assert.equal(after.phoneEnabled, undefined);
  assert.equal(after.conversationId, base.conversationId);
  assert.equal((await phoneCall(app, 'status', '_oauth2_proxy=owner')).status, 403);
  await app.close();
});

test('the real server process: off by default, dry only with TONK_LIVE_PHONE=dry, "1" does nothing in this build', async t => {
  const p = await stubProxy(t);
  async function run(extra) {
    const dir = await mkdtemp(join(tmpdir(), 'tonk-proc-')); const port = await freePort();
    const child = spawn(process.execPath, ['src/server.mjs', '--port', String(port)], { cwd: process.cwd(), env: { PATH: process.env.PATH, HOME: dir, TONK_DATA_DIR: dir, TONK_PORT: String(port), ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = ''; child.stderr.on('data', d => err += d);
    t.after(async () => { child.kill(); await rm(dir, { recursive: true, force: true }); });
    let st;
    for (let i = 0; i < 100 && !st; i++) { try { st = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json(); } catch { await new Promise(r => setTimeout(r, 100)); } }
    assert.ok(st, 'server started: ' + err.slice(0, 300));
    const status = cookie => fetch(`http://127.0.0.1:${port}/api/chat`, { method: 'POST', headers: { origin: `http://127.0.0.1:${port}`, 'x-tonk-phone': 'manage', cookie }, body: '{"phone":"status"}' }).then(r => r.status);
    return { st, status, err: () => err };
  }
  const off = await run({});
  assert.equal(off.st.phoneEnabled, undefined);
  assert.equal(await off.status('_oauth2_proxy=owner'), 403);
  const dry = await run({ TONK_LIVE_PHONE: 'dry', TONK_PHONE_OWNER_EMAIL: ownerEmail, TONK_PHONE_AUTH_URL: p.url });
  assert.equal(dry.st.phoneEnabled, true);
  assert.equal(await dry.status('_oauth2_proxy=owner'), 200);
  assert.equal(await dry.status('_oauth2_proxy=other'), 403);
  const live = await run({ TONK_LIVE_PHONE: '1' });
  assert.equal(live.st.phoneEnabled, undefined, 'live mode does not exist in the login-only build');
});

test('Private phone dialog shows the owner check for the owner and refuses everyone else', { skip: !existsSync(executablePath) && 'Chromium unavailable' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tonk-login-ui-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const p = await stubProxy(t);
  const live = await startOwnerCheck({ TONK_LIVE_PHONE: 'dry', TONK_PHONE_OWNER_EMAIL: ownerEmail, TONK_PHONE_AUTH_URL: p.url });
  const app = await createApp({ port: 0, dataDir: dir, model: noModel, phone: live.bridge });
  t.after(() => app.close());
  const browser = await chromium.launch({ executablePath, args: ['--disable-background-networking'] });
  t.after(() => browser.close());
  async function open(cookieValue) {
    const page = await browser.newPage({ viewport: { width: 1140, height: 800 }, serviceWorkers: 'block' });
    await page.route('**/*', r => new URL(r.request().url()).origin === app.url ? r.continue() : r.abort());
    if (cookieValue) await page.context().addCookies([{ name: '_oauth2_proxy', value: cookieValue, url: app.url, httpOnly: true }]);
    await page.goto(app.url);
    if (await page.locator('#mobile-menu').isVisible()) await page.click('#mobile-menu');
    await page.click('#open-phone');
    return page;
  }
  const owner = await open('owner');
  await owner.getByText('Signed in as the owner through Google').waitFor({ timeout: 10000 });
  await owner.click('[data-phone=pair]');
  await owner.getByText('Signed in as the owner through Google').waitFor({ timeout: 10000 });
  assert.equal(await owner.locator('#phone-turns code').count(), 0, 'no code is ever shown');
  if (process.env.PHONE_LOGIN_SCREENSHOT) await owner.screenshot({ path: process.env.PHONE_LOGIN_SCREENSHOT });
  const stranger = await open('other');
  await stranger.getByText('Sign in as the owner to manage your phone.').waitFor({ timeout: 10000 });
  assert.equal(await stranger.getByText('Signed in as the owner').count(), 0);
});
