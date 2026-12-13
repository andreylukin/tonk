import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebTools } from '../src/web.mjs';

// Fake only the Chromium boundary; exercise WebTools' actual session and window lifecycle.
function chromiumFixture({ windowState = 'maximized', launchGate, onLaunch } = {}) {
  const contexts = [], launches = [], commands = [];
  const chromium = {
    async launchPersistentContext(profile, options) {
      const context = new EventEmitter();
      context.closed = false; context.closeCount = 0; context.windowState = windowState;
      const page = {
        url: () => 'about:blank',
        foregroundCount: 0, navigationCount: 0,
        setDefaultTimeout() {},
        isClosed: () => context.closed,
        async bringToFront() { this.foregroundCount++; },
        async goto() { this.navigationCount++; },
      };
      context.newPage = async () => page;
      context.pages = () => [];
      context.close = async () => { if (!context.closed) { context.closed = true; context.closeCount++; context.emit('close'); } };
      context.newCDPSession = async target => {
        assert.equal(target, page);
        return {
          async send(method, params) {
            commands.push({ method, params });
            if (method === 'Browser.getWindowForTarget') return { windowId: contexts.indexOf(context) + 1, bounds: { windowState: context.windowState } };
            if (method === 'Browser.setWindowBounds') { context.windowState = params.bounds.windowState; return {}; }
            throw new Error(`Unexpected CDP command: ${method}`);
          },
          async detach() {},
        };
      };
      context.page = page; contexts.push(context); launches.push({ profile, options });
      onLaunch?.(context); if (launchGate) await launchGate;
      return context;
    },
  };
  return { chromium, contexts, launches, commands };
}

async function fixture(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'tonk-web-controls-'));
  const chrome = chromiumFixture(options);
  const web = new WebTools({ dataDir, chromium: chrome.chromium, visible: options.visible ?? true });
  t.after(async () => { await web.close(); await rm(dataDir, { recursive: true, force: true }); });
  return { web, ...chrome };
}

test('minimize and show preserve the same browser and restore its previous window state', async t => {
  const f = await fixture(t);
  const session = await f.web.session('task');
  assert.deepEqual(f.web.state('task'), { active: true, mode: 'window', controls: true });
  await f.web.controlWindow('task', 'minimize');
  assert.equal(session.context.windowState, 'minimized');
  // A repeated click must not forget that the window was maximized.
  await f.web.controlWindow('task', 'minimize');
  await f.web.controlWindow('task', 'show');
  assert.equal(session.context.windowState, 'maximized');
  assert.equal(await f.web.session('task'), session);
  assert.equal(f.launches.length, 1);
  assert.equal(session.context.closeCount, 0);
  assert.equal(session.page.navigationCount, 0);
  assert.equal(session.page.foregroundCount, 1);
  assert.deepEqual(f.commands.filter(command => command.method === 'Browser.setWindowBounds').map(command => command.params.bounds.windowState), ['minimized', 'normal', 'maximized']);
});

test('headless and missing sessions reject window controls without launching a browser', async t => {
  const f = await fixture(t, { visible: false });
  await assert.rejects(f.web.controlWindow('missing', 'show'), /no open browser/);
  await assert.rejects(f.web.controlWindow('missing', 'close'), /show or minimize/);
  assert.equal(f.launches.length, 0);
  await f.web.session('task');
  assert.deepEqual(f.web.state('task'), { active: true, mode: 'headless', controls: false });
  await assert.rejects(f.web.controlWindow('task', 'show'), /headless/);
  assert.equal(f.launches.length, 1);
  assert.equal(f.commands.length, 0);
  assert.equal(f.contexts[0].closeCount, 0);
});

test('manual browser closure removes stale state and a later browser action can open a new session', async t => {
  const f = await fixture(t);
  const states = [];
  f.web.on('change', taskId => states.push(f.web.state(taskId)));
  const first = await f.web.session('task');
  await first.context.close();
  assert.equal(f.web.state('task'), null);
  assert.equal(states.at(-1), null);
  await assert.rejects(f.web.controlWindow('task', 'show'), /no open browser/);
  assert.equal(f.launches.length, 1);
  const second = await f.web.session('task');
  assert.notEqual(second, first);
  assert.equal(f.launches.length, 2);
  assert.equal(f.launches[1].profile, f.launches[0].profile, 'intentional reopening preserves this task profile');
  assert.equal(f.web.state('task').active, true);
});

test('cancellation during browser startup closes the late window without publishing a live session', async t => {
  let finishLaunch, signalLaunch;
  const launchGate = new Promise(resolve => { finishLaunch = resolve; });
  const launched = new Promise(resolve => { signalLaunch = resolve; });
  const f = await fixture(t, { launchGate, onLaunch: signalLaunch });
  const states = [];
  f.web.on('change', taskId => states.push(f.web.state(taskId)));
  const starting = f.web.session('task');
  const rejected = assert.rejects(starting, /session was closed/);
  await launched;
  const released = f.web.releaseTask('task');
  finishLaunch();
  await Promise.all([released, rejected]);
  assert.equal(f.contexts[0].closeCount, 1);
  assert.equal(f.web.state('task'), null);
  assert.ok(states.every(state => state === null));
  await assert.rejects(f.web.controlWindow('task', 'show'), /no open browser/);
  assert.equal(f.launches.length, 1);
});

test('page creation failure closes the launched context and permits a clean retry', async t => {
  const failure = new Error('Page creation failed');
  let failFirst = true;
  const f = await fixture(t, { onLaunch(context) {
    if (!failFirst) return;
    failFirst = false;
    context.pages = () => [];
    context.newPage = async () => { throw failure; };
  } });
  const states = [];
  f.web.on('change', taskId => states.push(f.web.state(taskId)));
  await assert.rejects(f.web.session('task'), error => error === failure);
  assert.equal(f.contexts[0].closeCount, 1);
  assert.equal(f.web.state('task'), null);
  assert.equal(f.web.sessions.size, 0);
  assert.ok(states.every(state => state === null));
  const session = await f.web.session('task');
  assert.equal(f.launches.length, 2);
  assert.equal(session.context, f.contexts[1]);
  assert.equal(session.context.closeCount, 0);
  assert.equal(f.web.state('task').active, true);
});

test('Chrome restored tabs cannot become the first task tab', async t => {
  let closed = 0;
  const f = await fixture(t, {onLaunch(context) {
    context.pages = () => [{url: () => 'https://login.example.test', close: async () => { closed++; }}];
    context.newPage = async () => context.page;
  }});
  const session = await f.web.session('task');
  assert.equal(closed, 1);
  assert.equal(session.page.url(), 'about:blank');
  assert.equal(session.tabs.size, 1);
  assert.ok(!f.launches[0].options.ignoreDefaultArgs.includes('--disable-extensions'));
});
