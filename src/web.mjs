import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';

const require = createRequire(import.meta.url);
const decode = value => value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
const plain = html => decode(html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ').replace(/\n\s*\n/g, '\n').trim();
function webURL(input) { const url = new URL(input); if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Use an http(s) URL without credentials'); return url.href; }

export class WebTools extends EventEmitter {
  constructor({ dataDir, fetchImpl = fetch, chromium, visible = process.env.TONK_BROWSER_VISIBLE === '1' }) { super(); this.dataDir = dataDir; this.fetch = fetchImpl; this.chromium = chromium; this.visible = visible; this.sessions = new Map(); this.liveSessions = new Map(); }
  available() { try { const chromium = this.chromium || require('playwright').chromium; return !!this.chromium || existsSync(process.env.TONK_CHROMIUM_PATH || chromium.executablePath()); } catch { return false; } }
  state(taskId) { const session = this.liveSessions.get(taskId); return session?.active ? { active: true, mode: session.headless ? 'headless' : 'window', controls: !session.headless } : null; }
  async read(url, signal) {
    const response = await this.fetch(webURL(url), { headers: { 'User-Agent': 'Tonk/0.1 (+local personal assistant)' }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`Website returned HTTP ${response.status}`);
    const type = response.headers.get('content-type') || '';
    if (!/text|json|xml/.test(type)) throw new Error('This URL is not a text page. Use a browser or download the file with Bash.');
    const chunks = []; let size = 0;
    for await (const chunk of response.body) { size += chunk.length; if (size > 2 * 1024 * 1024) throw new Error('Web page exceeds the 2 MiB text limit'); chunks.push(chunk); }
    const body = Buffer.concat(chunks).toString('utf8');
    return { url: response.url || url, title: decode(body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || ''), content: (/html/.test(type) ? plain(body) : body).slice(0, 40000), truncated: body.length > 40000, fetchedAt: new Date().toISOString(), html: body };
  }
  async command(args, signal) {
    const [action, ...rest] = args;
    if (action === 'read') { const { html, ...result } = await this.read(rest[0], signal); return JSON.stringify(result, null, 2); }
    if (action === 'search') {
      const query = rest.join(' '); if (!query.trim()) throw new Error('Search query required');
      const page = await this.read(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, signal);
      const results = [];
      for (const match of page.html.matchAll(/<a\b(?=[^>]*class=["'][^"']*result__a)[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
        let url = decode(match[1]); try { const parsed = new URL(url, 'https://duckduckgo.com'); url = parsed.searchParams.get('uddg') || parsed.href; } catch { continue; }
        results.push({ title: plain(match[2]), url }); if (results.length >= 8) break;
      }
      if (!results.length) throw new Error('Search returned no readable results (the search service may require a browser). Use tonk browser open or a known source URL.');
      return JSON.stringify({ query, results, fetchedAt: page.fetchedAt }, null, 2);
    }
    throw new Error('Use tonk web read URL or tonk web search QUERY');
  }
  async session(taskId) {
    if (this.sessions.has(taskId)) return this.sessions.get(taskId);
    if (!this.available()) throw new Error('Browser support is not installed. Run npm install, then npx playwright install chromium.');
    const promise = (async () => {
      const chromium = this.chromium || (await import('playwright')).chromium;
      const dir = join(this.dataDir, 'browser', taskId); await mkdir(dir, { recursive: true, mode: 0o700 });
      const executablePath = process.env.TONK_CHROMIUM_PATH || undefined;
      let context;
      try { context = await chromium.launchPersistentContext(dir, { headless: !this.visible, executablePath, viewport: { width: 1280, height: 900 } }); }
      catch { throw new Error('Chromium could not start. Run npx playwright install chromium, or set TONK_CHROMIUM_PATH to your browser executable.'); }
      try {
        // Cancellation may arrive while Chromium is starting. Never publish that window as live.
        if (this.sessions.get(taskId) !== promise) throw new Error('Browser session was closed.');
        const page = context.pages()[0] || await context.newPage();
        if (this.sessions.get(taskId) !== promise || context.isClosed?.() || page.isClosed()) throw new Error('Browser session was closed.');
        page.setDefaultTimeout(15000);
        const session = { context, page, dir, headless: !this.visible, active: true };
        context.on('close', () => {
          session.active = false;
          if (this.sessions.get(taskId) === promise) this.sessions.delete(taskId);
          if (this.liveSessions.get(taskId) === session) this.liveSessions.delete(taskId);
          this.emit('change', taskId);
        });
        this.liveSessions.set(taskId, session); this.emit('change', taskId);
        return session;
      } catch (error) {
        // A launched context still needs cleanup when creating or initializing its page fails.
        await context.close().catch(() => {});
        throw error;
      }
    })();
    this.sessions.set(taskId, promise); promise.catch(() => { if (this.sessions.get(taskId) === promise) this.sessions.delete(taskId); }); return promise;
  }
  async controlWindow(taskId, action) {
    if (!['show', 'minimize'].includes(action)) throw new Error('Choose show or minimize for the browser window.');
    const session = this.liveSessions.get(taskId);
    if (!session?.active) throw new Error('This task has no open browser window.');
    if (session.headless) throw new Error('This browser is headless. Restart tonk with TONK_BROWSER_VISIBLE=1 to use a desktop window.');
    // Serialize UI requests without stopping the task or replacing its browser profile.
    const operation = (session.windowQueue || Promise.resolve()).catch(() => {}).then(async () => {
      if (!session.active || this.liveSessions.get(taskId) !== session) throw new Error('This browser window has closed.');
      const page = !session.page.isClosed() ? session.page : session.context.pages().find(page => !page.isClosed());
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
  async snapshot(session) {
    const { page, dir } = session;
    // IDs describe visible actionable elements and are refreshed after every action.
    const elements = await page.evaluate(() => {
      document.querySelectorAll('[data-tonk-ref]').forEach(el => el.removeAttribute('data-tonk-ref'));
      return Array.from(document.querySelectorAll('a,button,input,textarea,select,[role="button"],[role="link"],[contenteditable="true"]')).filter(el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; }).slice(0, 180).map((el, i) => { const ref = `e${i + 1}`; el.setAttribute('data-tonk-ref', ref); return { ref, role: el.getAttribute('role') || el.tagName.toLowerCase(), name: (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.getAttribute('name') || '').trim().slice(0, 180), href: el.tagName === 'A' ? el.href : undefined, type: el.getAttribute('type') || undefined }; });
    });
    const screenshot = join(dir, 'latest.png'); await page.screenshot({ path: screenshot, fullPage: false });
    const body = await page.locator('body').innerText({ timeout: 5000 }).catch(() => '');
    return { url: page.url(), title: await page.title(), elements, text: body.slice(0, 16000), image: screenshot };
  }
  async browser(taskId, args, signal) {
    if (signal?.aborted) throw new Error('Browser action cancelled');
    const abort = () => { this.releaseTask(taskId).catch(() => {}); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
    const session = await this.session(taskId), { page } = session;
    if (signal?.aborted) { await this.releaseTask(taskId); throw new Error('Browser action cancelled'); }
    const [action, ...rest] = args;
    const ref = value => { if (!/^e\d+$/.test(value || '')) throw new Error('Use an element ref from the latest snapshot, such as e3'); return page.locator(`[data-tonk-ref="${value}"]`); };
    if (action === 'open') await page.goto(webURL(rest[0]), { waitUntil: 'domcontentloaded', timeout: 30000 });
    else if (action === 'click') await ref(rest[0]).click();
    else if (action === 'type') await ref(rest[0]).fill(rest.slice(1).join(' '));
    else if (action === 'press') await page.keyboard.press(rest.join(' '));
    else if (!['snapshot', 'screenshot'].includes(action)) throw new Error('Use tonk browser open URL|snapshot|click REF|type REF TEXT|press KEY|screenshot');
    return { ...await this.snapshot(session), browser: this.state(taskId) };
    } finally { signal?.removeEventListener('abort', abort); }
  }
  async releaseTask(taskId) { const promise = this.sessions.get(taskId), live = this.liveSessions.get(taskId); this.sessions.delete(taskId); this.liveSessions.delete(taskId); if (live) live.active = false; if (promise || live) this.emit('change', taskId); if (promise) { const session = await promise.catch(() => null); await session?.context.close(); } }
  async close() { await Promise.allSettled([...this.sessions.keys()].map(id => this.releaseTask(id))); }
}
