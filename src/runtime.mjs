import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { mkdir, readFile, readdir, lstat, readlink, writeFile, rename, rm } from 'node:fs/promises';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mountMcp, serveMcp } from './mcpfs.mjs';
import path from 'node:path';

const defaultDriver = fileURLToPath(new URL('../.tonk-tools/mcpfs-fusefs', import.meta.url));
const require = createRequire(import.meta.url);
const OUTPUT_LIMIT = 256 * 1024;
const FILE_LIMIT = 16 * 1024 * 1024;
const EXCLUDED_DIRS = new Set(['.git', '.jj', 'node_modules', '.venv', '__pycache__', '.ssh', '.aws', '.azure']);
const EXCLUDED_FILES = new Set(['.npmrc', '.netrc', '.pypirc']);
const SECRET_NAME = /^(?:\.env(?:\..*)?|secrets?(?:\..*)?|credentials?(?:\..*)?|id_(?:rsa|ed25519)(?:\.pub)?|.*\.(?:pem|key|p12|pfx))$/i;
const cleanEnv = () => Object.fromEntries(['PATH', 'LANG', 'LC_ALL', 'TERM', 'TZ', 'SystemRoot'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
const now = () => new Date().toISOString();

function installed(name) { try { require.resolve(name); return true; } catch { return false; } }
function hasGit() { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } }

function collector() {
  let size = 0, truncated = false;
  const stdout = [], stderr = [], all = [];
  return {
    push(kind, bytes) {
      const buf = Buffer.from(bytes), remaining = Math.max(0, OUTPUT_LIMIT - size);
      if (buf.length > remaining) truncated = true;
      const take = buf.subarray(0, remaining); size += take.length;
      (kind === 'stderr' ? stderr : stdout).push(take); all.push(take);
    },
    result() {
      const suffix = truncated ? '\n[Output truncated at 256 KiB; redirect verbose output to a file.]\n' : '';
      return { stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString(), output: Buffer.concat(all).toString() + suffix, truncated };
    }
  };
}

/** One Linux guest per task and workspace, released at task boundaries. */
export class Runtime {
  constructor({ dataDir, onCommand, hostCommand, mcpfs = process.env.TONK_MCPFS_PATH ?? (existsSync(defaultDriver) ? defaultDriver : null) } = {}) {
    if (!dataDir) throw new Error('Runtime requires dataDir');
    this.dataDir = path.resolve(dataDir);
    this.gitDir = path.join(this.dataDir, 'snapshots.git');
    this.onCommand = onCommand;
    this.hostCommand = hostCommand;
    this.mcpfs = mcpfs;
    this.locks = new Map(); this.vms = new Map(); this.controllers = new Set();
    this.git = hasGit(); this.closed = false;
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    if (this.git) {
      try { execFileSync('git', ['init', '--bare', '--object-format=sha1', this.gitDir], { env: cleanEnv(), stdio: 'ignore' }); }
      catch { this.git = false; }
    }
  }

  capabilities() { return { mcpfs: Boolean(this.mcpfs), git: this.git, unkernel: installed('unkernel'), browser: installed('playwright') || installed('playwright-core') }; }

  /** Serialize commands touching the same canonical workspace; independent task workspaces run concurrently. */
  async execute({ taskId, command, cwd, backend = 'unkernel', signal, timeoutMs = 120000, env = {} }) {
    if (this.closed) throw new Error('Runtime is closed');
    if (!taskId || !/^[A-Za-z0-9_-]{1,200}$/.test(taskId)) throw new Error('Invalid task id');
    if (typeof command !== 'string' || !command.trim()) throw new Error('Command is required');
    if (backend !== 'unkernel') throw new Error(`Unknown backend: ${backend}`);
    cwd = path.resolve(cwd || path.join(this.dataDir, 'workspaces', taskId));
    // Register the canonical lock before yielding so callers retain submission order.
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    cwd = realpathSync(cwd);
    const previous = this.locks.get(cwd) || Promise.resolve();
    const run = previous.catch(() => {}).then(() => this._execute({ taskId, command, cwd, backend, signal, timeoutMs, env }));
    this.locks.set(cwd, run);
    try { return await run; }
    finally { if (this.locks.get(cwd) === run) this.locks.delete(cwd); }
  }

  async _execute(options) {
    const { taskId, command, cwd, backend, signal, env } = options;
    if (this.closed) throw new Error('Runtime is closed');
    const startedAt = now(), snapshotErrors = [];
    const snapshot = async phase => {
      if (!this.git) { if (!snapshotErrors.length) snapshotErrors.push('Git unavailable: workspace snapshots were not saved.'); return null; }
      try { return await this._snapshot(cwd, taskId, phase); }
      catch (e) { snapshotErrors.push(`${phase}: ${e.message}`); return null; }
    };
    const beforeRef = await snapshot('before');
    const controller = new AbortController(); this.controllers.add(controller);
    const abort = () => controller.abort(signal?.reason || new Error('Cancelled'));
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(new Error('Command timed out')); }, Math.max(1, options.timeoutMs));
    let value;
    try {
      value = controller.signal.aborted
        ? { exitCode: 130, stdout: '', stderr: 'Command cancelled before execution.', output: 'Command cancelled before execution.', truncated: false }
        : await this._unkernel({ taskId, command, cwd, env, signal: controller.signal });
    } catch (e) {
      const error = controller.signal.aborted ? String(controller.signal.reason?.message || 'Command cancelled') : e.message;
      value = { exitCode: controller.signal.aborted ? 130 : 127, stdout: '', stderr: error, output: error, truncated: false };
    } finally {
      clearTimeout(timer); signal?.removeEventListener('abort', abort); this.controllers.delete(controller);
    }
    const afterRef = await snapshot('after');
    let changedPaths = [];
    if (beforeRef && afterRef && beforeRef !== afterRef) {
      try { changedPaths = this._git(['diff', '--name-only', '-z', beforeRef, afterRef]).toString().split('\0').filter(Boolean); }
      catch (e) { snapshotErrors.push(`diff: ${e.message}`); }
    }
    const result = { ...value, exitCode: timedOut ? 124 : value.exitCode, timedOut, cancelled: !timedOut && controller.signal.aborted, startedAt, finishedAt: now(), cwd, backend, beforeRef, afterRef, changedPaths, snapshotErrors };
    if (timedOut) result.output += '\n[Command timed out; its guest was stopped.]';
    else if (result.cancelled) result.output += '\n[Command cancelled; its guest was stopped.]';
    await this.onCommand?.({ taskId, command, ...result });
    return result;
  }

  async _kernel({ taskId, cwd, env, signal }) {
    const key = `${taskId}:${cwd}`;
    if (this.vms.has(key)) return this.vms.get(key);
    if (!installed('unkernel')) throw new Error('Unkernel is not installed. Run npm ci.');
    const promise = (async () => {
      const { createKernel, fetchDistro, nodeFs, decodeSnapshot } = await import('unkernel');
      const distro = await fetchDistro('debian', { signal });
      const useMcp = this.mcpfs && this.hostCommand;
      const invoke = async (c, args) => {
        if (!this.hostCommand) throw new Error('Tonk host command bridge is unavailable');
        const result = await this.hostCommand({ taskId, args, signal: c.signal,
          cwd: useMcp ? '/workspace' : c.cwd, stdin: useMcp ? undefined : c.stdin });
        return typeof result === 'string' ? result : JSON.stringify(result ?? {}) + '\n';
      };
      const commands = useMcp ? {
        'tonk-args': c => JSON.stringify({ args: c.args }),
        'tonk-mcp': c => serveMcp(c, args => invoke(c, args), c.args[0] === 'chrome')
      } : { tonk: c => invoke(c, c.args) };
      // Restore requires precisely the same paths and read-only flags.
      const mounts = { '/workspace': nodeFs(cwd) };
      if (env.TONK_MEMORY_DIR) mounts['/agent/memory'] = { fs: nodeFs(env.TONK_MEMORY_DIR), readOnly: true };
      if (env.TONK_HISTORY_DIR) mounts['/agent/history'] = { fs: nodeFs(env.TONK_HISTORY_DIR), readOnly: true };
      if (useMcp) mounts['/opt/tonk'] = { fs: { 'mcpfs-fusefs': await readFile(this.mcpfs) }, readOnly: true };
      const file = this.checkpointFile(taskId);
      const restore = existsSync(file) ? decodeSnapshot(await readFile(file)) : undefined;
      const vm = await createKernel({
        worker: true, distro, signal, commands, mounts, restore,
        net: { kind: 'net', backend: { kind: 'direct' } }
      });
      vm.onOutput(() => {});
      try {
        const check = await vm.exec('sh', ['-c', 'command -v bash'], { user: 'root' });
        if (check.exitCode !== 0) throw new Error('The Unkernel Debian image does not contain Bash. Check the installed Unkernel release.');
        if (useMcp) await mountMcp(vm);
        if (restore) await rm(file);
        vm.exited.then(() => { if (this.vms.get(key) === promise) this.vms.delete(key); }).catch(() => {});
        return vm;
      } catch (e) { vm.stop(); throw e; }
    })();
    this.vms.set(key, promise);
    promise.catch(() => { if (this.vms.get(key) === promise) this.vms.delete(key); });
    return promise;
  }

  async _unkernel({ taskId, command, cwd, env, signal }) {
    const key = `${taskId}:${cwd}`, vmPromise = this._kernel({ taskId, cwd, env, signal });
    let vm, child, cancelled = false, bootAbort;
    const abort = () => { cancelled = true; this.vms.delete(key); if (vm) vm.stop(); };
    signal.addEventListener('abort', abort, { once: true });
    try {
      vm = await Promise.race([vmPromise, new Promise((_, reject) => {
        if (signal.aborted) reject(signal.reason);
        else { bootAbort = () => reject(signal.reason); signal.addEventListener('abort', bootAbort, { once: true }); }
      })]);
      signal.removeEventListener('abort', bootAbort);
      if (cancelled || signal.aborted) { vm.stop(); throw signal.reason; }
      const guestEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !['PATH','HOME','TMPDIR'].includes(key) && !/(?:API_KEY|TOKEN|SECRET)/.test(key)).map(([key,val]) => [key,String(val)]));
      guestEnv.TONK_TASK_ID = taskId;
      if (env.TONK_MEMORY_DIR) guestEnv.TONK_MEMORY_DIR = '/agent/memory';
      if (env.TONK_HISTORY_DIR) guestEnv.TONK_HISTORY_DIR = '/agent/history';
      child = await vm.spawn('bash', ['--noprofile', '--norc', '-c', command], { pty: false, user: 'root', cwd: '/workspace', env: guestEnv });
      const out = collector();
      const drain = async (stream, kind) => { if (!stream) return; const reader = stream.getReader(); try { while (true) { const {done, value} = await reader.read(); if (done) break; out.push(kind, value); } } finally { reader.releaseLock(); } };
      const stdout = drain(child.stdout, 'stdout'), stderr = drain(child.stderr, 'stderr');
      const completion = Promise.all([child.ended, stdout, stderr]);
      completion.catch(() => {}); // A cancellation can close pipes while stdin is closing.
      if (child.stdin) { const writer = child.stdin.getWriter(); try { await writer.close(); } finally { writer.releaseLock(); } }
      const [ended] = await completion;
      return { exitCode: ended.code ?? (ended.signal ? 128 : 0), ...out.result() };
    } finally {
      signal.removeEventListener('abort', abort);
      if (bootAbort) signal.removeEventListener('abort', bootAbort);
      if (cancelled) {
        if (vm) { vm.stop(); await vm.exited.catch(() => {}); }
        else vmPromise.then(kernel => kernel.stop()).catch(() => {});
      }
    }
  }

  _git(args, input) { return execFileSync('git', ['--git-dir', this.gitDir, ...args], { env: cleanEnv(), input, maxBuffer: 8 * 1024 * 1024, stdio: ['pipe','pipe','pipe'] }); }

  async _object(kind, bytes) {
    const data = Buffer.concat([Buffer.from(`${kind} ${bytes.length}\0`), bytes]);
    const hash = createHash('sha1').update(data).digest('hex');
    const dir = path.join(this.gitDir, 'objects', hash.slice(0, 2));
    await mkdir(dir, { recursive: true });
    const target = path.join(dir, hash.slice(2)), temp = `${target}.${randomUUID()}.tmp`;
    try { await writeFile(temp, deflateSync(data), { mode: 0o444, flag: 'wx' }); await rename(temp, target); }
    finally { await rm(temp, { force: true }); }
    return hash;
  }

  async _snapshot(cwd, taskId, phase) {
    const skipped = [];
    const walk = async dir => {
      const entries = [];
      for (const name of await readdir(dir)) {
        if (EXCLUDED_DIRS.has(name) || EXCLUDED_FILES.has(name) || SECRET_NAME.test(name)) continue;
        const file = path.join(dir, name);
        if (file === this.gitDir) continue;
        const stat = await lstat(file);
        let mode, hash;
        if (stat.isDirectory()) { mode = '40000'; hash = await walk(file); }
        else if (stat.isSymbolicLink()) { mode = '120000'; hash = await this._object('blob', await readlink(file, { encoding: 'buffer' })); }
        else if (stat.isFile()) {
          if (stat.size > FILE_LIMIT) { skipped.push(path.relative(cwd, file)); continue; }
          mode = stat.mode & 0o111 ? '100755' : '100644'; hash = await this._object('blob', await readFile(file));
        } else continue;
        entries.push({ name, mode, hash, sort: Buffer.from(name + (mode === '40000' ? '/' : '')) });
      }
      entries.sort((a,b) => Buffer.compare(a.sort,b.sort));
      return this._object('tree', Buffer.concat(entries.map(e => Buffer.concat([Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.hash, 'hex')]))));
    };
    const tree = await walk(cwd);
    const ref = `refs/tonk/${createHash('sha256').update(cwd).digest('hex').slice(0,32)}`;
    let parent;
    try { parent = this._git(['rev-parse', '--verify', ref]).toString().trim(); } catch {}
    if (parent && this._git(['rev-parse', `${parent}^{tree}`]).toString().trim() === tree) {
      if (skipped.length) throw new Error(`Partial snapshot ${parent}: files over 16 MiB excluded (${skipped.slice(0,5).join(', ')})`);
      return parent;
    }
    const time = Math.floor(Date.now() / 1000);
    const text = `tree ${tree}\n${parent ? `parent ${parent}\n` : ''}author tonk <tonk@localhost> ${time} +0000\ncommitter tonk <tonk@localhost> ${time} +0000\n\n${taskId} ${phase}\n${skipped.length ? `\nSkipped files over 16 MiB: ${skipped.join(', ')}\n` : ''}`;
    const commit = await this._object('commit', Buffer.from(text));
    this._git(['update-ref', ref, commit, ...(parent ? [parent] : [])]);
    if (skipped.length) throw new Error(`Partial snapshot ${commit}: files over 16 MiB excluded (${skipped.slice(0,5).join(', ')})`);
    return commit;
  }

  checkpointFile(taskId) {
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(taskId)) throw new Error('Invalid task id');
    return path.join(this.dataDir, 'guests', taskId + '.snap');
  }

  async checkpoint(taskId) {
    const file = this.checkpointFile(taskId);
    const { encodeSnapshot } = await import('unkernel');
    for (const [key, pending] of this.vms) {
      if (!key.startsWith(taskId + ':')) continue;
      const vm = await pending;
      // The MCP stdio transport cannot survive a snapshot. Restart it on restore.
      if (this.mcpfs && this.hostCommand) {
        const unmount = await vm.exec('umount', ['/mcp'], { user: 'root' });
        if (unmount.exitCode) throw new Error('Could not unmount MCPFS: ' + unmount.stderr);
      }
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const temp = file + '.' + randomUUID();
      try {
        await vm.snapshot({ commit: async snapshot => {
          await writeFile(temp, encodeSnapshot(snapshot), { mode: 0o600 });
          await rename(temp, file);
        } });
        this.vms.delete(key);
        await vm.exited;
      } finally { await rm(temp, {force:true}); }
    }
  }

  async discardCheckpoint(taskId) {
    await rm(this.checkpointFile(taskId), { force: true });
  }

  async close() {
    this.closed = true;
    for (const controller of this.controllers) controller.abort(new Error('Runtime shutting down'));
    const stops = [...this.vms.values()].map(async pending => { const vm = await pending; vm.stop(); await vm.exited; });
    this.vms.clear();
    await Promise.allSettled([...this.locks.values(), ...stops]);
  }

  /** Release a finished/waiting task's VM; files remain durable in its mounted workspace. */
  async releaseTask(taskId) {
    const stops = [];
    for (const [key, pending] of this.vms) {
      if (key.startsWith(`${taskId}:`)) {
        this.vms.delete(key);
        stops.push((async () => { const vm = await pending; vm.stop(); await vm.exited; })());
      }
    }
    await Promise.allSettled(stops);
  }
}
