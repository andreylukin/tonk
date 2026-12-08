import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { mkdir, readFile, readdir, lstat, readlink, writeFile, rename, rm, realpath } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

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

/** A local executor with an optional real Linux-in-WASM backend. Native execution is not a sandbox. */
export class Runtime {
  constructor({ dataDir, onCommand, hostCommand } = {}) {
    if (!dataDir) throw new Error('Runtime requires dataDir');
    this.dataDir = path.resolve(dataDir);
    this.gitDir = path.join(this.dataDir, 'snapshots.git');
    this.onCommand = onCommand;
    this.hostCommand = hostCommand;
    this.locks = new Map(); this.vms = new Map(); this.controllers = new Set();
    this.git = hasGit(); this.closed = false;
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    if (this.git) {
      try { execFileSync('git', ['init', '--bare', '--object-format=sha1', this.gitDir], { env: cleanEnv(), stdio: 'ignore' }); }
      catch { this.git = false; }
    }
  }

  capabilities() { return { git: this.git, unkernel: installed('unkernel'), browser: installed('playwright') || installed('playwright-core') }; }

  /** Serialize commands touching the same canonical workspace; independent task workspaces run concurrently. */
  async execute({ taskId, command, cwd, backend = 'native', signal, timeoutMs = 120000, env = {} }) {
    if (this.closed) throw new Error('Runtime is closed');
    if (!taskId || !/^[A-Za-z0-9_-]{1,200}$/.test(taskId)) throw new Error('Invalid task id');
    if (typeof command !== 'string' || !command.trim()) throw new Error('Command is required');
    if (!['native', 'unkernel'].includes(backend)) throw new Error(`Unknown backend: ${backend}`);
    cwd = path.resolve(cwd || path.join(this.dataDir, 'workspaces', taskId));
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    cwd = await realpath(cwd);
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
        : await (backend === 'native' ? this._native({ taskId, command, cwd, env, signal: controller.signal }) : this._unkernel({ taskId, command, cwd, env, signal: controller.signal }));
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
    if (timedOut) result.output += '\n[Command timed out; its process group was stopped.]';
    else if (result.cancelled) result.output += '\n[Command cancelled; its process group was stopped.]';
    await this.onCommand?.({ taskId, command, ...result });
    return result;
  }

  async _native({ taskId, command, cwd, env, signal }) {
    // Only cwd is snapshotted. Per-task HOME and temporary files are deliberately outside Git history.
    const home = path.join(this.dataDir, 'homes', taskId), temp = path.join(this.dataDir, 'tmp', taskId);
    await mkdir(home, { recursive: true, mode: 0o700 }); await mkdir(temp, { recursive: true, mode: 0o700 });
    const supplied = Object.fromEntries(Object.entries(env).filter(([k, v]) => v != null && !/^(?:OPENAI|ANTHROPIC|AZURE_OPENAI|GEMINI)_API_KEY$/.test(k)).map(([k,v]) => [k, String(v)]));
    const childEnv = { ...cleanEnv(), HOME: home, TMPDIR: temp, ...supplied, TONK_TASK_ID: taskId };
    return await new Promise(resolve => {
      const out = collector(); let done = false, killTimer;
      const child = spawn('bash', ['--noprofile', '--norc', '-c', command], { cwd, env: childEnv, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
      const kill = sig => {
        try { process.platform === 'win32' ? child.kill(sig) : process.kill(-child.pid, sig); } catch {}
      };
      const abort = () => { kill('SIGTERM'); killTimer = setTimeout(() => kill('SIGKILL'), 500); };
      const finish = code => {
        if (done) return; done = true; clearTimeout(killTimer); signal.removeEventListener('abort', abort);
        // Do not leave daemonized shell children holding pipes or consuming capacity.
        kill('SIGKILL'); resolve({ exitCode: Number.isInteger(code) ? code : signal.aborted ? 130 : 1, ...out.result() });
      };
      child.stdout.on('data', data => out.push('stdout', data)); child.stderr.on('data', data => out.push('stderr', data));
      child.on('error', error => { out.push('stderr', error.message); finish(127); });
      child.on('close', finish);
      // 'exit' can precede 'close' indefinitely if a background child inherited stdout.
      child.on('exit', () => { kill('SIGKILL'); });
      signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort();
    });
  }

  async _kernel({ taskId, cwd, env, signal }) {
    const key = `${taskId}:${cwd}`;
    if (this.vms.has(key)) return this.vms.get(key);
    if (!installed('unkernel')) throw new Error('Unkernel is not installed. Run npm install, or select Native in Settings.');
    const promise = (async () => {
      const { createKernel, fetchDistro, nodeFs } = await import('unkernel');
      const distro = await fetchDistro('debian', { signal });
      const vm = await createKernel({ worker: true, distro, signal, net: { kind: 'net', backend: { kind: 'direct' } }, mounts: { '/workspace': nodeFs(cwd) }, commands: {
        tonk: async c => {
          if (!this.hostCommand) throw new Error('Tonk host command bridge is unavailable');
          // stdin is deliberately passed as a stream: commands which do not consume it must not wait for EOF.
          const result = await this.hostCommand({ taskId, args: c.args, stdin: c.stdin, signal: c.signal, cwd: c.cwd });
          return typeof result === 'string' ? result : `${JSON.stringify(result ?? {})}\n`;
        }
      } });
      vm.onOutput(() => {});
      try {
        if (env.TONK_MEMORY_DIR) await vm.mount('/agent/memory', nodeFs(env.TONK_MEMORY_DIR), { readOnly: true });
        if (env.TONK_HISTORY_DIR) await vm.mount('/agent/history', nodeFs(env.TONK_HISTORY_DIR), { readOnly: true });
        const check = await vm.exec('sh', ['-c', 'command -v bash'], { user: 'root' });
        if (check.exitCode !== 0) throw new Error('The Unkernel Debian image does not contain Bash. Check the installed Unkernel release.');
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
