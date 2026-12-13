import { createRequire } from 'node:module';
import { mkdir, writeFile, open, copyFile } from 'node:fs/promises';
import { constants, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { browserEnv, desktopAvailable, openSetup } from './browser-setup.mjs';
import { EventEmitter } from 'node:events';

const require = createRequire(import.meta.url);
function getMimeType(name) {
  const types = {'.txt':'text/plain','.md':'text/markdown','.csv':'text/csv','.json':'application/json',
    '.pdf':'application/pdf','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png'};
  return types[extname(name).toLowerCase()] || 'application/octet-stream';
}

const sensitive = 'input[type=password],input[autocomplete*=one-time-code],input[autocomplete*=cc-]';
const stale = 'Unknown or stale element reference. Take a fresh snapshot.';
function webURL(input) {
  const url = new URL(input);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Use an http(s) URL without credentials');
  return url.href;
}

function track(session, page) {
  const id = 't' + ++session.sequence;
  session.tabs.set(id, page);
  page.setDefaultTimeout(15000);
  page.on?.('popup', popup => {
    if (session.active) track(session, popup);
    else popup.close().catch(() => {});
  });
  page.on?.('framenavigated', () => {
    if (session.page === page) { session.invalidate(); }
  });
  page.on?.('close', () => {
    session.tabs.delete(id);
    if (session.page === page) {
      session.invalidate();
      session.page = session.tabs.values().next().value || page;
    }
  });
  return page;
}

function tabList(session) {
  return [...session.tabs].map(([id,page]) => ({ id, url: page.url(), active: page === session.page }));
}

export class WebTools extends EventEmitter {
  constructor({ dataDir, chromium, setupLauncher = openSetup, visible = process.env.TONK_BROWSER_VISIBLE === '1' }) {
    super();
    this.dataDir = dataDir;
    this.profile = join(dataDir, 'browser', 'shared');
    this.setupLauncher = setupLauncher;
    this.setupProcess = null;
    this.setupFailed = false;
    this.chromium = chromium;
    this.visible = visible;
    this.sessions = new Map();
    this.liveSessions = new Map();
    this.lifecycle = Promise.resolve();
    this.nextRef = 0;
    this.nextRevision = 0;
  }
  available() { try { const chromium = this.chromium || require('playwright').chromium; return !!this.chromium || existsSync(process.env.TONK_CHROMIUM_PATH || chromium.executablePath()); } catch { return false; } }
  state(taskId) { const session = this.liveSessions.get(taskId); return session?.active ? { active: true, mode: session.headless ? 'headless' : 'window', controls: !session.headless } : null; }

  // Chrome takes an exclusive profile lock. Serialize launch, tab allocation and
  // teardown, while allowing actions in different tasks to run concurrently.
  exclusive(fn) {
    const result = this.lifecycle.then(fn);
    this.lifecycle = result.catch(() => {});
    return result;
  }

  setupStatus() {
    if (this.setupProcess) return 'open';
    if (!this.setupLauncher || !this.available()) return 'missing';
    if (this.setupLauncher === openSetup && !desktopAvailable()) return 'headless';
    if (this.sessions.size || this.context) return 'busy';
    return this.setupFailed ? 'failed' : 'ready';
  }

  startSetup() {
    return this.exclusive(async () => {
      if (!['ready','failed'].includes(this.setupStatus())) throw new Error('Browser setup is unavailable or busy.');
      const chromium = this.chromium || require('playwright').chromium;
      await mkdir(this.profile, { recursive:true, mode:0o700 });
      try {
        const executable = process.env.TONK_CHROMIUM_PATH || chromium.executablePath();
        const child = await this.setupLauncher(executable, this.profile);
        this.setupProcess = child;
        this.setupFailed = false;
        child.once('exit', code => {
          this.setupProcess = null;
          this.setupFailed = code !== 0;
          this.emit('change');
        });
        this.emit('change');
      } catch {
        this.setupFailed = true;
        this.emit('change');
        throw new Error('Could not open Chrome. Check the browser installation and desktop session.');
      }
    });
  }

  async launch() {
    const chromium = this.chromium || (await import('playwright')).chromium;
    await mkdir(this.profile, { recursive: true, mode: 0o700 });
    const context = await chromium.launchPersistentContext(this.profile, {
      headless: !this.visible, executablePath: process.env.TONK_CHROMIUM_PATH || undefined,
      env: browserEnv(),
      // Match the desktop browser's OS key store. Keep extensions disabled.
      ignoreDefaultArgs: ['--password-store=basic', '--use-mock-keychain'],
      viewport: { width: 1280, height: 900 }
    });
    this.context = context;
    context.on('close', () => {
      if (this.context === context) this.context = null;
      for (const [id, session] of this.liveSessions) {
        if (session.context !== context) continue;
        session.active = false;
        this.liveSessions.delete(id);
        this.sessions.delete(id);
        this.emit('change', id);
      }
    });
    return context;
  }

  async session(taskId) {
    if (this.sessions.has(taskId)) return this.sessions.get(taskId);
    if (!this.available()) throw new Error('Install Chromium with npx playwright install chromium or set TONK_CHROMIUM_PATH.');
    const promise = this.exclusive(async () => {
      if (this.setupProcess) throw new Error('Close the browser sign-in window before running browser tasks.');
      const fresh = !this.context;
      const context = this.context || await this.launch();
      let page;
      try {
        if (this.sessions.get(taskId) !== promise) throw new Error('Browser session was closed.');
        // Never assign restored sign-in tabs to an agent.
        const initial = fresh ? context.pages() : [];
        page = await context.newPage();
        await Promise.all(initial.map(p => p.close()));
        if (this.sessions.get(taskId) !== promise || context.isClosed?.() || page.isClosed()) throw new Error('Browser session was closed.');
        // Reopening the same task must never make a previous viewer frame valid.
        const session = {
          context, page, taskId, headless: !this.visible, active: true,
          tabs: new Map(), sequence: 0, refs: new Map(), queue: Promise.resolve(),
          revision: ++this.nextRevision,
          invalidate: () => {
            session.refs.clear();
            session.revision = ++this.nextRevision;
          }
        };
        track(session, page);
        this.liveSessions.set(taskId, session);
        this.emit('change', taskId);
        return session;
      } catch (error) {
        if (fresh) await context.close().catch(() => {});
        else await page?.close().catch(() => {});
        throw error;
      }
    });
    this.sessions.set(taskId, promise);
    promise.catch(() => { if (this.sessions.get(taskId) === promise) this.sessions.delete(taskId); });
    return promise;
  }
  async controlWindow(taskId, action) {
    if (!['show', 'minimize'].includes(action)) throw new Error('Choose show or minimize for the browser window.');
    const session = this.liveSessions.get(taskId);
    if (!session?.active) throw new Error('This task has no open browser window.');
    if (session.headless) throw new Error('This browser is headless. Restart tonk with TONK_BROWSER_VISIBLE=1 to use a desktop window.');
    // Serialize UI requests without stopping the task or replacing its browser profile.
    const operation = (session.windowQueue || Promise.resolve()).catch(() => {}).then(async () => {
      if (!session.active || this.liveSessions.get(taskId) !== session) throw new Error('This browser window has closed.');
      const page = !session.page.isClosed() ? session.page : [...session.tabs.values()].find(page => !page.isClosed());
      if (!page) throw new Error('This browser window has closed.');
      const client = await session.context.newCDPSession(page);
      try {
        const { windowId, bounds } = await client.send('Browser.getWindowForTarget');
        if (action === 'minimize') {
          if (bounds.windowState !== 'minimized') {
            session.restoreWindowState = bounds.windowState || 'normal';
            if (bounds.windowState === 'fullscreen') await client.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
            await client.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
          }
        } else {
          if (bounds.windowState === 'minimized') await client.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
          if (bounds.windowState === 'minimized' && ['maximized', 'fullscreen'].includes(session.restoreWindowState)) await client.send('Browser.setWindowBounds', { windowId, bounds: { windowState: session.restoreWindowState } });
          await page.bringToFront();
        }
        this.emit('change', taskId);
        return this.state(taskId);
      } finally { await client.detach().catch(() => {}); }
    });
    session.windowQueue = operation;
    return operation;
  }

  async snapshot(session, query = '', limit = 16000) {
    const { page } = session;
    const tree = await page.ariaSnapshot({ mode: 'ai', timeout: 8000 });
    // Keep browser-generated IDs private. A ref from an old tab or document
    // must never silently resolve to the same numbered control in a new one.
    const refs = new Map();
    let snapshot = tree.replace(/^(\s*- (?:textbox|searchbox|combobox)\b.*?\[ref=[^\]]+\].*?): .+$/gm, '$1: [value omitted]')
      .replace(/\[ref=((?:f\d+)*e\d+)\]/g, (_, native) => {
        const ref = 'e' + ++this.nextRef;
        refs.set(ref, native);
        return '[ref=' + ref + ']';
      });
    session.refs = refs;
    if (query) snapshot = snapshot.split('\n').filter(line => line.toLowerCase().includes(query.toLowerCase())).join('\n');
    return { url: page.url(), title: await page.title(), snapshot: snapshot.slice(0,limit), truncated: snapshot.length > limit };
  }

  async capture(page) {
    const mask = page.frames().map(frame => frame.locator(sensitive));
    return page.screenshot({ mask, timeout: 10000 });
  }

  async step(session, [action, ...args]) {
    const { page } = session;
    const value = args.join(' ');
    const locate = () => {
      const native = session.refs.get(args[0]);
      if (!native) throw new Error(stale);
      return page.getByRef(native);
    };
    switch (action) {
      case 'click': await locate().click({ timeout: 5000 }); break;
      case 'fill': case 'type': {
        const field = locate();
        if (await field.evaluate((el, selector) => el.matches(selector), sensitive, { timeout: 3000 }))
          throw new Error('Use manual handoff for sensitive inputs.');
        await field.fill(args.slice(1).join(' '), { timeout: 5000 });
        break;
      }
      case 'upload': case 'download': {
        // A single workspace filename avoids traversing symlinked subdirectories.
        const name = args[1];
        if (!name || !/^[\w -][\w .()-]{0,199}$/.test(name)) throw new Error('Use a plain workspace filename');
        const file = join(this.dataDir, 'workspaces', session.taskId, name);
        const target = locate();
        if (action === 'upload') {
          const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
          try {
            const info = await handle.stat();
            if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('Upload requires a regular file up to 16 MiB');
            await target.setInputFiles({ name, mimeType: getMimeType(name), buffer: await handle.readFile() });
          } finally { await handle.close(); }
        } else {
          const [download] = await Promise.all([
            page.waitForEvent('download', { timeout: 15000 }),
            target.click({timeout:5000})
          ]);
          const source = await download.path();
          await copyFile(source, file, constants.COPYFILE_EXCL);
          await download.delete();
        }
        break;
      }
      case 'press': await page.keyboard.press(value); break;
      case 'wait':
        if (!value) throw new Error('Expected visible text to wait for');
        await page.getByText(value).first().waitFor({ state: 'visible', timeout: 15000 });
        break;
      case 'scroll': {
        const pixels = Number(value);
        if (!Number.isFinite(pixels)) throw new Error('Expected vertical pixels');
        await page.mouse.wheel(0, pixels);
        break;
      }
      default: throw new Error('Expected click, fill, type, press, wait or scroll');
    }
  }

  async run(session, [action, ...args]) {
    if (!session.active) throw new Error('Browser session was closed.');
    const value = args.join(' ');
    const url = action === 'open' || (action === 'new' && value) ? webURL(value) : null;
    if (session.page.isClosed()) {
      session.invalidate();
      session.page = track(session, await session.context.newPage());
    }
    const { page } = session;
    switch (action) {
      case 'tabs': return { tabs: tabList(session) };
      case 'new':
        session.page = track(session, await session.context.newPage());
        session.invalidate();
        if (url) await session.page.goto(url, { waitUntil: 'domcontentloaded' });
        break;
      case 'switch': {
        const target = session.tabs.get(value);
        if (!target) throw new Error('Unknown task tab');
        session.page = target;
        session.invalidate();
        await target.bringToFront();
        break;
      }
      case 'close':
        if (session.tabs.size < 2) throw new Error('Cannot close the last task tab');
        await page.close();
        break;
      case 'open':
        session.invalidate();
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        break;
      case 'snapshot': break;
      case 'find':
        if (!value) throw new Error('Provide text to find');
        return this.snapshot(session, value);
      case 'text': return { url: page.url(), text: (await page.locator('body').innerText()).slice(0,40000) };
      case 'screenshot': {
        const dir = join(this.dataDir, 'browser', 'captures');
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const image = join(dir, session.taskId + '.png');
        await writeFile(image, await this.capture(page), { mode: 0o600 });
        return { url: page.url(), image };
      }
      case 'resource':
        switch (value) {
          case 'snapshot.yaml': return (await this.snapshot(session, '', 256000)).snapshot;
          case 'page.txt': return (await page.locator('body').innerText()).slice(0,256000);
          case 'url.txt': return page.url();
          case 'tabs.json': return JSON.stringify(tabList(session));
          case 'screenshot.png': return (await this.capture(page)).toString('base64');
          default: throw new Error('Unknown Chrome resource');
        }
      case 'act': {
        const steps = JSON.parse(value);
        if (!Array.isArray(steps) || !steps.length || steps.length > 8 ||
            steps.some(step => !Array.isArray(step) || !step.length || step.some(v => typeof v !== 'string') ||
              !['click','fill','type','press','scroll','wait'].includes(step[0]))) throw new Error('Expected 1–8 browser action arrays');
        let completed = 0;
        for (const step of steps) {
          try { await this.step(session, step); completed++; }
          catch (error) {
            return { completed, error: error.message.slice(0,300), ...await this.snapshot(session, '', 4000) };
          }
        }
        return { completed, ...await this.snapshot(session, '', 4000) };
      }
      case 'read': case 'search': {
        if (!value.trim()) throw new Error('URL or search query required');
        const target = action === 'read' ? webURL(value) : 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(value);
        const response = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30000 });
        if (response && !response.ok()) throw new Error('Website returned HTTP ' + response.status());
        const fetchedAt = new Date().toISOString();
        if (action === 'read') {
          const content = await page.locator('body').innerText();
          return { url: page.url(), title: await page.title(), content: content.slice(0,40000), truncated: content.length > 40000, fetchedAt };
        }
        const results = await page.locator('a.result__a').evaluateAll(links => links.slice(0,8).map(a => ({
          title: a.innerText, url: new URL(a.href).searchParams.get('uddg') || a.href
        })));
        if (!results.length) throw new Error('No search results. Inspect the browser snapshot.');
        return { query: value, results, fetchedAt };
      }
      default: await this.step(session, [action, ...args]);
    }
    return this.snapshot(session);
  }

  async browser(taskId, args, signal) {
    if (signal?.aborted) throw new Error('Browser action cancelled');
    const abort = () => { this.releaseTask(taskId).catch(() => {}); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const session = await this.session(taskId);
      const work = session.queue.then(() => {
        signal?.throwIfAborted();
        return this.run(session, args);
      });
      session.queue = work.catch(() => {});
      const result = await work;
      return typeof result === 'string' ? result : { ...result, browser: this.state(taskId) };
    } finally { signal?.removeEventListener('abort', abort); }
  }

  // Human interaction never runs through the model, shell or transcript.
  async view(taskId, input, canControl) {
    const session = this.liveSessions.get(taskId);
    if (!session?.active || session.page.isClosed()) throw new Error('No active task browser');
    const page = session.page;
    const revision = session.revision;
    if (input.action === 'frame') {
      const bytes = await this.capture(page);
      if (!session.active || page !== session.page || revision !== session.revision) throw new Error('Page changed');
      return { revision, origin: new URL(page.url()).origin, image: bytes.toString('base64'), interactive: canControl() };
    }
    if (!canControl() || input.revision !== revision) throw new Error('Browser control requires a current view and a waiting task.');
    session.refs.clear();
    if (input.action === 'click' && [input.x,input.y].every(n => Number.isFinite(n) && n >= 0 && n < 1)) {
      const { width, height } = page.viewportSize();
      await page.mouse.click(input.x * width, input.y * height);
    } else if (input.action === 'key' && typeof input.key === 'string') {
      if ([...input.key].length === 1) await page.keyboard.insertText(input.key);
      else if (/^(Enter|Backspace|Delete|Tab|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End)$/.test(input.key))
        await page.keyboard.press(input.key);
      else throw new Error('Unsupported key');
    } else if (input.action === 'scroll' && Number.isFinite(input.dy)) {
      await page.mouse.wheel(0, Math.max(-900, Math.min(900,input.dy)));
    } else throw new Error('Unsupported browser input');
    return { ok: true };
  }

  async releaseTask(taskId) {
    const live = this.liveSessions.get(taskId);
    if (!this.sessions.delete(taskId)) return;
    this.liveSessions.delete(taskId);
    if (live) live.active = false;
    this.emit('change', taskId);
    await this.exclusive(async () => {
      if (!live) return;
      if (!this.liveSessions.size && this.context === live.context) await live.context.close();
      else await Promise.allSettled([...live.tabs.values()].map(page => page.close()));
    });
  }
  async close() {
    await Promise.allSettled([...this.sessions.keys()].map(id => this.releaseTask(id)));
    await this.exclusive(() => this.setupProcess?.kill());
  }
}
