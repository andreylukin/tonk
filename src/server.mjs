import { searchChats } from './projects.mjs';
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFile, readdir, stat, realpath } from 'node:fs/promises';
import { join, resolve, dirname, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Engine } from './engine.mjs';

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const equal = (a, b) => !!a && !!b && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
async function body(req) {
  let value = ''; for await (const chunk of req) { value += chunk; if (Buffer.byteLength(value) > 1024 * 1024) throw new Error('Request too large'); }
  try { return value ? JSON.parse(value) : {}; } catch { throw new Error('Expected JSON request body'); }
}
function json(res, data, status = 200) { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)); }
async function filesIn(dir, prefix = '', result = []) {
  let entries; try { entries = await readdir(join(dir, prefix), { withFileTypes: true }); } catch { return result; }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || ['node_modules', '__pycache__', 'secrets', 'credentials'].includes(entry.name) || /\.(pem|key|p12|pfx)$/i.test(entry.name)) continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory() && prefix.split('/').length < 5) await filesIn(dir, path, result);
    else if (entry.isFile()) { const s = await stat(join(dir, path)); result.push({ path, size: s.size }); }
    if (result.length >= 200) break;
  }
  return result;
}

export async function createApp({ dataDir = process.env.TONK_DATA_DIR || join(project, '.tonk'), port = Number(process.env.TONK_PORT || 3210), model, runtime, web, phone } = {}) {
  const engine = new Engine({ dataDir, model, runtime, web });
  let stopping = false;
  const subscribers = new Set();
  const changed = () => { for (const response of subscribers) response.write('event: change\ndata: {}\n\n'); };
  engine.on('change', changed);
  const server = http.createServer(async (req, res) => {
    if (stopping) return json(res, { error: 'Tonk is shutting down' }, 503);
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    // A local development proxy may preserve its own loopback port in Host.
    // Keep DNS-rebinding protection and require mutations to share that exact origin.
    const loopbackHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/;
    const tonkHost = process.env.TONK_HOST || '';
    const reqHost = req.headers.host || '';
    if (reqHost !== tonkHost && !loopbackHost.test(reqHost)) return json(res, { error: 'Tonk accepts local connections only' }, 403);
    const origin = req.headers.origin;
    if (origin && origin !== `http://${reqHost}` && origin !== `https://${tonkHost}`) return json(res, { error: 'Cross-origin requests are not allowed' }, 403);
    try {
      const url = new URL(req.url, `http://${req.headers.host}`), path = url.pathname, method = req.method;
      if (path === '/internal/command' && method === 'POST') {
        const input = await body(req), token = req.headers.authorization?.replace(/^Bearer /, '');
        if (!equal(token, engine.tokens.get(input.taskId))) return json(res, { error: 'Invalid worker token' }, 401);
        if (!Array.isArray(input.args) || input.args.length > 200 || !input.args.every(a => typeof a === 'string')) throw new Error('Expected command arguments');
        const output = await engine.command(input.taskId, input.args, { signal: engine.active.get(input.taskId)?.signal });
        return json(res, { output });
      }
      if (path === '/api/events' && method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write('event: change\ndata: {}\n\n'); subscribers.add(res);
        const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 25000); heartbeat.unref();
        req.on('close', () => { clearInterval(heartbeat); subscribers.delete(res); }); return;
      }
      if (path === '/api/state' && method === 'GET') {
        const state = engine.state(url.searchParams.get('conversationId'));
        if (phone) state.phoneEnabled = true;
        return json(res, state);
      }
      const appOrigin = reqHost === tonkHost ? 'https://' + reqHost : 'http://' + reqHost;
      if (path === '/oauth/mcp/callback' && method === 'GET') {
        let success = false;
        try {
          await engine.integrations.callback(url.searchParams, appOrigin);
          success = true;
        } catch { /* Never echo a provider error or code in the page. */ }
        res.writeHead(303, {location: success ? '/?mcp=connected#chat' : '/?mcp=failed#chat', 'cache-control':'no-store', 'referrer-policy':'no-referrer'});
        return res.end();
      }
      if (path === '/api/mcp/servers') {
        if (method === 'GET') return json(res, engine.integrations.list());
        if (origin !== appOrigin || req.headers['x-tonk-mcp'] !== 'manage')
          return json(res, {error:'Manage integrations in tonk chat.'},403);
        if (method === 'POST') {
          const input = await body(req);
          return json(res, await engine.integrations.connect(input,appOrigin,engine.connectionGuard(input)));
        }
        if (method === 'DELETE') {
          engine.integrations.disconnect((await body(req)).id);
          return json(res,{ok:true});
        }
      }
      if (path === '/api/browser/setup' && method === 'POST') {
        if (!loopbackHost.test(reqHost) || origin !== 'http://' + reqHost || req.headers['x-tonk-setup'] !== 'open')
          return json(res, { error: 'Open Settings on the local tonk desktop.' }, 403);
        if (Object.keys(await body(req)).length) throw new Error('Browser setup takes no arguments.');
        await engine.web.startSetup();
        return json(res, { status: engine.web.setupStatus() });
      }
      if (path === '/api/settings' && method === 'GET') return json(res, engine.store.publicSettings());
      if (path === '/api/settings' && method === 'PUT') { const result = engine.store.saveSettings(await body(req)); engine.changed('settings.updated'); engine.kick(); return json(res, result); }
      if (path === '/api/chats/search' && method === 'POST') return json(res, searchChats(engine.store,(await body(req)).query));
      if (path === '/api/projects' && method === 'POST') return json(res, engine.saveProject(await body(req)), 201);
      const projectRoute = path.match(/^\/api\/projects\/([\w-]+)$/);
      if (projectRoute && method === 'PUT') return json(res, engine.saveProject(await body(req),projectRoute[1]));
      if (path === '/api/conversations' && method === 'POST') return json(res, engine.createConversation((await body(req)).projectId), 201);
      if (path === '/api/chat' && method === 'POST') {
        const input = await body(req);
        if (Object.hasOwn(input, 'phone')) {
          if (phone && origin === appOrigin && req.headers['x-tonk-phone'] === 'manage') {
            try { return json(res, await phone.control(req.headers.cookie, input.phone)); }
            catch { /* Never expose verifier failures. */ }
          }
          return json(res, {error:'Authenticated owner session required.'}, 403);
        }
        return json(res, engine.createTask(input), 202);
      }
      if (path === '/api/memories' && method === 'POST') { const memory = engine.store.saveMemory(await body(req)); engine.emit('change'); return json(res, memory, 201); }
      const memory = path.match(/^\/api\/memories\/([\w-]+)(\/history)?$/);
      if (memory && method === 'DELETE' && !memory[2]) { const result = engine.store.removeMemory(memory[1]); engine.emit('change'); return json(res, { ok: true, ...result }); }
      if (memory && method === 'GET') return json(res, memory[2] ? engine.store.history(memory[1]) : engine.store.get('memories', memory[1]));
      if (path === '/api/history' && method === 'GET') return json(res, { snapshots: engine.store.history().map(({ revision, title, createdAt }) => ({ hash: revision, message: title, createdAt })) });
      const taskRoute = path.match(/^\/api\/tasks\/([\w-]+)(?:\/(reply|a2ui|cancel|resume|files|browser|view))?$/);
      if (taskRoute) {
        const [, taskId, action] = taskRoute, task = engine.store.get('tasks', taskId);
        if (!task) return json(res, { error: 'Task not found' }, 404);
        if (method === 'GET' && !action) return json(res, { task: engine.publicTask(task), commands: engine.store.list('commands', c => c.taskId === taskId), events: engine.store.list('events', e => e.taskId === taskId), files: await filesIn(join(engine.store.dataDir, 'workspaces', taskId)) });
        if (method === 'POST') {
          if (action === 'view') {
            if (!origin || !req.headers['content-type']?.startsWith('application/json')) return json(res, {error:'Same-origin browser required'}, 403);
            const canControl = () => {
              const current = engine.store.get('tasks', taskId);
              return current?.status === 'waiting' && current.waitReason === 'question';
            };
            return json(res, await engine.web.view(taskId, await body(req), canControl));
          }
          if (action === 'browser') return json(res, await engine.browserWindow(taskId, (await body(req)).action));
          if (action === 'a2ui') {
            if (origin !== appOrigin || !req.headers['content-type']?.startsWith('application/json')) return json(res, {error:'Same-origin browser required'}, 403);
            engine.reply(taskId, null, await body(req));
          } else if (action === 'reply') engine.reply(taskId, (await body(req)).content);
          else if (action === 'cancel') engine.cancel(taskId);
          else if (action === 'resume') {
            const current = engine.store.get('tasks', taskId);
            if (current.status === 'paused' && current.recurrence) return json(res, engine.resumeSchedule(taskId));
            engine.resume(taskId);
          }
          else return json(res, { error: 'Unknown task action' }, 404);
          return json(res, engine.publicTask(engine.store.get('tasks', taskId)));
        }
        if (method === 'GET' && action === 'files') {
          const base = await realpath(join(engine.store.dataDir, 'workspaces', taskId));
          const requested = url.searchParams.get('path') || '';
          if (requested.split('/').some(part => part.startsWith('.') || /^(secrets?|credentials?)(\.|$)/i.test(part)) || /\.(pem|key|p12|pfx)$/i.test(requested)) throw new Error('This file is not exposed as an artifact');
          const target = await realpath(resolve(base, requested));
          if (!target.startsWith(base + sep)) throw new Error('Invalid artifact path');
          const file = await stat(target); if (!file.isFile() || file.size > 32 * 1024 * 1024) throw new Error('Artifact must be a file no larger than 32 MiB');
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${target.split(sep).at(-1).replace(/[^\w. -]/g, '_')}"`, 'content-length': file.size }); res.end(await readFile(target)); return;
        }
      }
      if (path.startsWith('/api/') || path.startsWith('/internal/')) return json(res, { error: 'Not found' }, 404);
      if (method !== 'GET' && method !== 'HEAD') return json(res, { error: 'Method not allowed' }, 405);
      const filename = path === '/' ? 'index.html' : path.slice(1);
      if (!['index.html', 'app.js', 'connections.js', 'a2ui.js', 'projects.js', 'settings.js', 'search.js', 'messages.js', 'marked.js', 'theme.js', 'styles.css', 'tank.svg'].includes(filename)) return json(res, { error: 'Not found' }, 404);
      const source = filename === 'marked.js' ? fileURLToPath(import.meta.resolve('marked')) : join(project,'public',filename);
      const data = await readFile(source);
      res.writeHead(200, { 'content-type': MIME[extname(filename)] || 'application/octet-stream', 'cache-control': 'no-cache', 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" });
      res.end(method === 'HEAD' ? undefined : data);
    } catch (error) { if (!res.headersSent) json(res, { error: engine.redact(error.message) }, error.code === 'ENOENT' ? 404 : 400); else res.end(); }
  });
  await new Promise((accept, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', accept); });
  engine.controlUrl = `http://127.0.0.1:${server.address().port}`;
  engine.kick();
  return { server, engine, url: engine.controlUrl, async close() { stopping = true; for (const response of subscribers) response.end(); subscribers.clear(); const stopped = new Promise(resolve => server.close(resolve)); await engine.close(); await stopped; } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { port: { type: 'string' }, host: { type: 'string' }, strictPort: { type: 'boolean' } } });
  if (values.host && values.host !== '127.0.0.1' && values.host !== 'localhost') throw new Error('This version supports local loopback hosting only');
  const port = values.port === undefined ? Number(process.env.TONK_PORT || 3210) : Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port must be an integer between 1 and 65535');
  // Login-only staging: the phone surface is off unless TONK_LIVE_PHONE=dry. It then only shows the owner check.
  const { startOwnerCheck } = await import('./phone-owner-check.mjs');
  const live = await startOwnerCheck(process.env);
  const app = await createApp({ port, phone: live?.bridge });
  console.log(`\n  tonk · your personal agent\n  ${app.url}\n  Data: ${app.engine.store.dataDir}\n\n  Open Settings to connect a model. Keep this process running for scheduled work.\n`);
  let closing = false;
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { if (closing) return; closing = true; await app.close(); await live?.close(); process.exit(0); });
}
