import { modelEndpoint } from './model.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync, readFileSync, readdirSync, existsSync, chmodSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

export const now = () => new Date().toISOString();
export const id = () => randomUUID();
const TABLES = new Set(['projects', 'conversations', 'messages', 'tasks', 'memories', 'commands', 'events']);
export function atomicWrite(path, content) {
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, content, { mode: 0o600 });
  renameSync(temp, path);
}

export class Store {
  constructor(dataDir) {
    this.dataDir = resolve(dataDir);
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    chmodSync(this.dataDir, 0o700);
    this.memoryDir = join(this.dataDir, 'memory');
    this.transcriptDir = join(this.dataDir, 'transcripts');
    for (const dir of [this.memoryDir, this.transcriptDir, join(this.dataDir, 'workspaces')]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(this.dataDir, 'tonk.sqlite'));
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
    for (const table of TABLES) this.db.exec(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL);`);
    this.gitAvailable = true;
    try {
      if (!existsSync(join(this.memoryDir, '.git'))) this.git(['init', '-q']);
      this.git(['config', 'user.name', 'tonk']);
      this.git(['config', 'user.email', 'tonk@localhost']);
      this.git(['config', 'commit.gpgsign', 'false']);
    } catch { this.gitAvailable = false; }
    // SQLite is authoritative; recover materialized views after interrupted writes.
    const memories = this.list('memories');
    const liveFiles = new Set(memories.map(memory => `${memory.id}.json`));
    for (const filename of readdirSync(this.memoryDir)) if (/^[a-f0-9-]{36}\.json$/.test(filename) && !liveFiles.has(filename)) unlinkSync(join(this.memoryDir, filename));
    for (const memory of memories) this.writeMemoryFile(memory);
    if (memories.length || this.history().length) this.commitMemory('Recover memory views');
  }
  table(name) { if (!TABLES.has(name)) throw new Error('Unknown record type'); return name; }
  get(table, key) { const row = this.db.prepare(`SELECT data FROM ${this.table(table)} WHERE id=?`).get(key); return row ? JSON.parse(row.data) : null; }
  list(table, predicate = () => true) { return this.db.prepare(`SELECT data FROM ${this.table(table)} ORDER BY created_at, rowid`).all().map(r => JSON.parse(r.data)).filter(predicate); }
  put(table, record) {
    this.db.prepare(`INSERT INTO ${this.table(table)} (id,data,created_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`).run(record.id, JSON.stringify(record), record.createdAt || now());
    return record;
  }
  patch(table, key, changes) { const before = this.get(table, key); if (!before) throw new Error('Record not found'); return this.put(table, { ...before, ...changes, updatedAt: now() }); }
  delete(table, key) { this.db.prepare(`DELETE FROM ${this.table(table)} WHERE id=?`).run(key); }
  transaction(fn) { this.db.exec('BEGIN IMMEDIATE'); try { const result = fn(); this.db.exec('COMMIT'); return result; } catch (error) { this.db.exec('ROLLBACK'); throw error; } }
  event(type, taskId = null, detail = {}) { return this.put('events', { id: id(), type, taskId, detail, createdAt: now() }); }
  message(conversationId, role, content, taskId = null, surfaceRevision) { return this.put('messages', { ...(surfaceRevision ? { surfaceRevision } : {}), id: id(), conversationId, role, content, taskId, createdAt: now() }); }
  git(args) { const env = Object.fromEntries(['PATH', 'LANG', 'LC_ALL', 'SystemRoot'].filter(k => process.env[k]).map(k => [k, process.env[k]])); return execFileSync('git', ['-C', this.memoryDir, ...args], { env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 }).trim(); }
  writeMemoryFile(memory) { atomicWrite(join(this.memoryDir, `${memory.id}.json`), JSON.stringify(memory, null, 2) + '\n'); }
  commitMemory(message) {
    if (!this.gitAvailable) return { warning: 'Git unavailable; memory is saved in SQLite without a history commit.' };
    try {
      this.git(['add', '--all']);
      if (this.git(['status', '--porcelain'])) this.git(['commit', '-q', '-m', message]);
      return { revision: this.git(['rev-parse', 'HEAD']) };
    } catch (error) { return { warning: `History commit failed: ${error.message.split('\n')[0]}` }; }
  }
  saveMemory({ title, content, tags = [], sourceTaskId = null, id: memoryId }) {
    if (typeof title !== 'string' || !title.trim() || typeof content !== 'string' || !content.trim()) throw new Error('Memory needs a title and content');
    if (title.length > 300 || content.length > 100000) throw new Error('Memory is too large');
    const existing = memoryId ? this.get('memories', memoryId) : null;
    if (memoryId && !existing) throw new Error('Memory not found');
    const memory = { id: existing?.id || id(), title: title.trim(), content: content.trim(), tags: Array.isArray(tags) ? tags.slice(0, 20).map(String) : [], sourceTaskId, createdAt: existing?.createdAt || now(), updatedAt: now() };
    this.transaction(() => { this.put('memories', memory); this.event('memory.saved', sourceTaskId, { id: memory.id, title: memory.title }); });
    this.writeMemoryFile(memory);
    return { ...memory, ...this.commitMemory(`Remember: ${memory.title.slice(0, 100)}`) };
  }
  removeMemory(key) {
    if (!this.get('memories', key)) throw new Error('Memory not found');
    this.transaction(() => { this.delete('memories', key); this.event('memory.deleted', null, { id: key }); });
    try { unlinkSync(join(this.memoryDir, `${key}.json`)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return this.commitMemory('Remove a memory from the current view');
  }
  history(memoryId) {
    if (!this.gitAvailable) return [];
    try {
      const args = ['log', '-80', '--format=%H%x09%aI%x09%s'];
      if (memoryId) { if (!/^[\w-]+$/.test(memoryId)) throw new Error('Invalid memory id'); args.push('--', `${memoryId}.json`); }
      return this.git(args).split('\n').filter(Boolean).map(line => { const [revision, createdAt, title] = line.split('\t'); return { revision, createdAt, title }; });
    } catch { return []; }
  }
  recallRevision(revision, memoryId) {
    if (!/^[a-f0-9]{7,40}$/.test(revision) || !/^[\w-]+$/.test(memoryId)) throw new Error('Invalid revision or memory id');
    return JSON.parse(this.git(['show', `${revision}:${memoryId}.json`]));
  }
  saveTranscript(task) { atomicWrite(join(this.transcriptDir, `${task.id}.json`), JSON.stringify(task.transcript || [], null, 2)); }
  settings() {
    let disk = {};
    try { disk = JSON.parse(readFileSync(join(this.dataDir, 'settings.json'), 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return { provider: process.env.TONK_PROVIDER || 'openai', model: process.env.TONK_MODEL || '', baseUrl: process.env.TONK_BASE_URL || '', maxWorkers: 3, ...disk, backend: 'unkernel', ...(process.env.TONK_API_KEY ? { apiKey: process.env.TONK_API_KEY } : {}) };
  }
  publicSettings() { const { apiKey, ...safe } = this.settings(); return { ...safe, hasApiKey: !!apiKey, keyFromEnvironment: !!process.env.TONK_API_KEY }; }
  saveSettings(input) {
    const previous = this.settings();
    const settings = { ...previous };
    for (const field of ['provider', 'model', 'baseUrl', 'backend']) if (input[field] !== undefined) settings[field] = String(input[field]).trim();
    if (!['openai', 'anthropic', 'compatible'].includes(settings.provider)) throw new Error('Unsupported provider');
    if (settings.backend !== 'unkernel') throw new Error('Unsupported worker backend');
    if (input.maxWorkers !== undefined) settings.maxWorkers = Math.max(1, Math.min(8, Math.floor(Number(input.maxWorkers) || 3)));
    if (settings.provider !== previous.provider && input.baseUrl === undefined) settings.baseUrl = '';
    if (settings.baseUrl) modelEndpoint(settings);
    const destinationChanged = settings.provider !== previous.provider ||
      settings.baseUrl.replace(/\/+$/, '') !== previous.baseUrl.replace(/\/+$/, '');
    if (destinationChanged && process.env.TONK_API_KEY)
      throw new Error('Change the environment key and provider together before switching endpoints.');
    if (destinationChanged) delete settings.apiKey;
    if (typeof input.apiKey === 'string' && input.apiKey.trim()) settings.apiKey = input.apiKey.trim();
    if (input.clearApiKey) delete settings.apiKey;
    const disk = { ...settings };
    if (process.env.TONK_API_KEY) delete disk.apiKey;
    atomicWrite(join(this.dataDir, 'settings.json'), JSON.stringify(disk, null, 2));
    return this.publicSettings();
  }
  close() { this.db.close(); }
}
