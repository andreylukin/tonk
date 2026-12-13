import { createChat, saveProject, withProject } from './projects.mjs';
import { updateSurface, acceptAction } from './a2ui.mjs';
import { connectionShortcut } from '../public/connections.js';
import { Integrations } from './integrations.mjs';
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { Store, id, now, atomicWrite } from './store.mjs';
import { parseRecurrence, validateRule, describeRule, firstOccurrence } from './recurrence.mjs';
import { Runtime } from './runtime.mjs';
import { complete, compactContext, buildSystemPrompt } from './model.mjs';
import { WebTools } from './web.mjs';

const mcpLabel = server => server === 'parallel' ? 'Parallel Search' : server === 'parallel-task' ? 'Parallel Task' : server;
const mcpQuestion = server => 'Connect ' + mcpLabel(server) + ' to this workspace?';
const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const MAX_ACTIONS = 100;
const text = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2);

export class Engine extends EventEmitter {
  constructor({ dataDir, model = complete, runtime, web } = {}) {
    super();
    this.store = new Store(dataDir);
    this.integrations = new Integrations(this.store.dataDir, () => this.emit('change'));
    this.model = model;
    this.active = new Map();
    this.tokens = new Map();
    this.closed = false;
    this.controlUrl = '';
    this.runtime = runtime || new Runtime({ dataDir: this.store.dataDir, hostCommand: request => this.command(request.taskId, request.args, request) });
    this.web = web || new WebTools({ dataDir: this.store.dataDir });
    this.web.on?.('change', () => { if (!this.closed) this.emit('change'); });
    for (const task of this.store.list('tasks', t => t.status === 'running' || (t.status === 'interrupted' && t.recurrence))) {
      if (task.recurrence) {
        // Never replay a recurring occurrence that was mid-flight at shutdown:
        // its side effects are unknown. Skip it and continue the series. This
        // also revives series stranded as 'interrupted' by an older version.
        this.skipOccurrence(task, 'interrupted');
        continue;
      }
      this.store.patch('tasks', task.id, { status: 'interrupted', error: 'The service stopped during execution. Review recorded actions before resuming; commands will not be replayed automatically.' });
      this.store.event('task.interrupted', task.id, { reason: 'service_restart' });
    }
    for (const command of this.store.list('commands', c => c.status === 'running')) this.store.patch('commands', command.id, { status: 'interrupted', outcome: 'unknown', error: 'Service stopped before a result was committed. Do not automatically replay this action.' });
    if (!this.store.list('conversations').length) this.createConversation();
    this.wakeParents();
  }
  changed(type, taskId = null, detail = {}) { this.store.event(type, taskId, detail); this.emit('change'); }
  skipOccurrence(task, reason, extra = {}) {
    const anchor = Date.parse(task.recurrenceAnchor || task.scheduledFor || task.createdAt);
    const scheduledAt = new Date(firstOccurrence(task.recurrence, anchor, Date.now())).toISOString();
    this.store.patch('tasks', task.id, { status: 'queued', scheduledAt, scheduledFor: scheduledAt, error: null, question: null, waitReason: null, waitRequest: null, pendingImage: null });
    this.store.event('task.occurrence_skipped', task.id, { reason, scheduledAt, ...extra });
    return scheduledAt;
  }
  createConversation(projectId = null) {
    const chat = createChat(this.store,projectId);
    this.emit('change');
    return chat;
  }
  saveProject(input,projectId) {
    const result = this.store.transaction(()=>saveProject(this.store,input,projectId));
    this.emit('change');
    return result;
  }
  createTask({ conversationId, content, parentId = null, scheduledAt = null, recurrence = null }) {
    const conversation = this.store.get('conversations', conversationId);
    if (!conversation) throw new Error('Conversation not found');
    if (typeof content !== 'string' || !content.trim() || content.length > 100000) throw new Error('Enter a message of up to 100,000 characters');
    if (recurrence) recurrence = { ...validateRule(recurrence), label: describeRule(recurrence) };
    if (scheduledAt && (!Number.isFinite(Date.parse(scheduledAt)) || (!recurrence && Date.parse(scheduledAt) <= Date.now()))) throw new Error('Choose a future date and time');
    if (recurrence && !scheduledAt) scheduledAt = new Date(firstOccurrence(recurrence, Date.now(), Date.now())).toISOString();
    const parent = parentId ? this.store.get('tasks', parentId) : null;
    if (parentId && (!parent || parent.conversationId !== conversationId)) throw new Error('Parent task not found');
    if (this.store.list('tasks', t => !TERMINAL.has(t.status)).length >= 100) throw new Error('There are already 100 open tasks. Finish or cancel some work first.');
    const taskId = id();
    const prior = !parentId ? this.store.list('messages', m => m.conversationId === conversationId).slice(-20).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })) : [];
    const task = { id: taskId, conversationId, parentId, rootId: parent?.rootId || taskId, title: content.trim().slice(0, 80), prompt: content.trim(), status: 'queued', result: null, error: null, question: null, waitReason: null, waitRequest: null, awaitedIds: [], scheduledAt, scheduledFor: scheduledAt, createdAt: now(), updatedAt: now(), transcript: [...prior, { role: 'user', content: content.trim() }], evidence: [], actionCount: 0, actionBudget: MAX_ACTIONS, verification: 'unchecked' };
    if (recurrence) Object.assign(task, { recurrence, recurrenceAnchor: scheduledAt });
    const project = parent ? parent.project : conversation.projectId && this.store.get('projects',conversation.projectId);
    if (project) task.project = project;
    // A standalone connect request works even before a model is configured.
    const shortcut = !parentId && !scheduledAt && connectionShortcut(content);
    if (shortcut) {
      const server = shortcut;
      const connected = this.integrations.isConnected(server);
      Object.assign(task, { connectionOnly:true, status:connected?'completed':'waiting',
        result:connected ? mcpLabel(server) + ' is already connected.' : null,
        waitReason:connected?null:'integration', question:connected?null:mcpQuestion(server),
        connection:connected?null:{server,nonce:id()} });
    }
    this.store.transaction(() => {
      this.store.put('tasks', task);
      if (!parentId) {
        this.store.message(conversationId, 'user', content.trim(), taskId);
        this.store.patch('conversations', conversationId, { title: conversation.title === 'New conversation' ? content.trim().slice(0, 42) : conversation.title });
      }
      if (shortcut) this.store.message(conversationId,'assistant',task.question || task.result,taskId);
      this.store.event('task.created', taskId, { title: task.title, parentId, scheduledAt });
    });
    this.store.saveTranscript(task);
    this.emit('change'); this.kick();
    return this.publicTask(task);
  }
  publicTask(task) { if (!task) return null; const { transcript, waitRequest, project, ...safe } = task; return { ...safe, browser: TERMINAL.has(task.status) ? null : this.web.state?.(task.id) || null }; }
  async browserWindow(taskId, action) {
    const task = this.store.get('tasks', taskId);
    if (!task || TERMINAL.has(task.status)) throw new Error('This task has no active browser window.');
    if (!this.web.controlWindow) throw new Error('Browser window controls are unavailable.');
    await this.web.controlWindow(taskId, action);
    return this.publicTask(this.store.get('tasks', taskId));
  }
  capabilities() { return { ...this.runtime.capabilities(), browser: this.web.available(), browserSetup: this.web.setupStatus?.() ?? 'missing', configured: !!(this.store.settings().model && (this.store.settings().apiKey || this.store.settings().provider === 'compatible')) }; }
  state(conversationId) {
    const conversations = this.store.list('conversations');
    if (!conversations.some(c=>c.id===conversationId)) conversationId = conversations.at(-1)?.id;
    const tasks = this.store.list('tasks');
    const memories = this.store.list('memories');
    return { projects:this.store.list('projects'), integrations:this.integrations.list(), conversations, conversationId, messages: this.store.list('messages', m => m.conversationId === conversationId), tasks: tasks.map(t => this.publicTask(t)).reverse(), memories: memories.reverse(), events: this.store.list('events').slice(-150).reverse(), settings: this.store.publicSettings(), capabilities: this.capabilities(), stats: { running: tasks.filter(t => t.status === 'running').length, waiting: tasks.filter(t => t.status === 'waiting').length, memoryCount: memories.length } };
  }
  kick() { if (!this.closed) queueMicrotask(() => this.drain()); }
  drain() {
    if (this.closed) return;
    clearTimeout(this.timer);
    const settings = this.store.settings();
    if (!settings.model || (!settings.apiKey && settings.provider !== 'compatible')) return;
    const queue = this.store.list('tasks', t => t.status === 'queued' && !this.active.has(t.id));
    for (const task of queue) {
      if (task.scheduledAt && Date.parse(task.scheduledAt) > Date.now()) continue;
      if (task.recurrence?.skipIfLateMinutes && task.scheduledAt && Date.now() - Date.parse(task.scheduledAt) > task.recurrence.skipIfLateMinutes * 60000) {
        // The occurrence is too stale to be useful; skip to the next grid point.
        this.skipOccurrence(task, 'stale', { missed: task.scheduledAt });
        this.emit('change');
        this.kick(); // re-arm the wake timer for the rescheduled occurrence
        continue;
      }
      if (this.active.size >= settings.maxWorkers) break;
      const controller = new AbortController();
      this.active.set(task.id, controller);
      this.run(task.id, controller).catch(error => { if (!this.closed) this.changed('engine.error', task.id, { error: error.message }); }).finally(() => { this.active.delete(task.id); this.tokens.delete(task.id); this.kick(); });
    }
    const future = queue.map(t => Date.parse(t.scheduledAt)).filter(t => t > Date.now());
    if (future.length) this.timer = setTimeout(() => this.kick(), Math.min(2147483647, Math.max(1, Math.min(...future) - Date.now())));
    this.timer?.unref();
  }
  async run(taskId, controller) {
    let task = this.store.patch('tasks', taskId, { status: 'running', error: null, question: null, waitReason: null, scheduledAt: null });
    this.changed('task.started', taskId);
    const cwd = join(this.store.dataDir, 'workspaces', taskId);
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const token = randomBytes(24).toString('hex'); this.tokens.set(taskId, token);
    try {
      while (!controller.signal.aborted && !this.closed) {
        task = this.store.get('tasks', taskId);
        const root = this.store.get('tasks', task.rootId);
        if ((root.actionCount || 0) >= (root.actionBudget || MAX_ACTIONS)) {
          await this.pause(taskId, { type: 'budget', question: 'This goal has used its current action budget. Continue with another 100 actions?' }); return;
        }
        const settings = this.store.settings();
        const historyPath = `/agent/history/${taskId}.json`;
        const messages = compactContext(task.transcript, { maxChars: 60000, keepRecent: 12, historyPath });
        const response = await this.model({ settings, messages:withProject(messages,task.project), system: buildSystemPrompt({ task: this.publicTask(task), memoryDir: '/agent/memory', workspaceDir: '/workspace', historyPath }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]) });
        if (controller.signal.aborted || this.closed) break;
        task = this.store.get('tasks', taskId);
        const transcript = [...task.transcript, { role: 'assistant', content: response.text || '', ...(response.toolCalls?.length ? { toolCalls: response.toolCalls } : {}) }];
        this.store.patch('tasks', taskId, { transcript, usage: { inputTokens: (task.usage?.inputTokens || 0) + (response.usage?.inputTokens || 0), outputTokens: (task.usage?.outputTokens || 0) + (response.usage?.outputTokens || 0) } });
        if (!response.toolCalls?.length) {
          if (!response.text?.trim()) throw new Error('The model returned an empty response. Check model/tool support in Settings.');
          this.store.transaction(() => {
            this.store.patch('tasks', taskId, { status: 'completed', result: response.text, waitRequest: null, consecutiveFailures: 0, lastError: null });
            if (!task.parentId || task.scheduledFor) this.store.message(task.conversationId, 'assistant', response.text, taskId);
            this.store.event('task.completed', taskId, { title: task.title, verification: task.verification });
            if (task.recurrence) {
              // Re-queue the same task for its next occurrence instead of
              // spawning a copy, so a series can never overlap or multiply.
              // The grid is anchored at the first occurrence, and the next
              // run is the first grid point after now: a service that was
              // down for several occurrences starts only the latest one once
              // it returns, never a back-to-back burst of stale runs.
              const anchor = Date.parse(task.recurrenceAnchor || task.scheduledFor || task.createdAt);
              const scheduledAt = new Date(firstOccurrence(task.recurrence, anchor, Date.now())).toISOString();
              this.store.patch('tasks', taskId, { status: 'queued', scheduledAt, scheduledFor: scheduledAt, result: null });
              this.store.event('task.rescheduled', taskId, { scheduledAt, repeats: describeRule(task.recurrence) });
            }
          });
          this.store.saveTranscript(this.store.get('tasks', taskId));
          this.emit('change'); this.wakeParents(taskId); return;
        }
        for (const call of response.toolCalls) {
          if (controller.signal.aborted || this.closed) break;
          const currentRoot = this.store.get('tasks', task.rootId);
          this.store.patch('tasks', task.rootId, { actionCount: (currentRoot.actionCount || 0) + 1 });
          let result;
          if (this.store.get('tasks', taskId).waitRequest) result = 'Not executed: this task requested a durable wait earlier in this batch. Resume after that wait before taking further actions.';
          else if ((currentRoot.actionCount || 0) >= (currentRoot.actionBudget || MAX_ACTIONS)) result = 'Action budget reached. Ask the user to continue.';
          else if (call.name !== 'bash' || typeof call.arguments?.command !== 'string') result = 'Invalid tool call. Use bash with a command string.';
          else {
            const execution = await this.execute(taskId, call.arguments.command, { controller, token, cwd, settings });
            result = `Exit code: ${execution.exitCode}\n${execution.output}`;
            const pending = this.store.get('tasks', taskId).pendingVerifier;
            if (pending && !controller.signal.aborted) {
              this.store.patch('tasks', taskId, { pendingVerifier: null });
              const check = await this.execute(taskId, pending, { controller, token, cwd, settings, verifier: true });
              const current = this.store.get('tasks', taskId);
              const evidence = { id: id(), command: pending, exitCode: check.exitCode, revision: check.afterRef || null, checkedAt: now(), passed: check.exitCode === 0, kind: 'command', output: check.output.slice(-12000) };
              this.store.patch('tasks', taskId, { evidence: [...current.evidence, evidence], verification: check.exitCode === 0 ? 'check_passed' : 'check_failed' });
              this.changed('task.checked', taskId, { passed: evidence.passed, command: pending, revision: evidence.revision });
              result += `\n\nVerification command: ${pending}\nExit code: ${check.exitCode}\n${check.output}\nThis is command evidence, not a proof of the whole goal.`;
            }
          }
          const current = this.store.get('tasks', taskId);
          const next = [...current.transcript, { role: 'tool', toolCallId: call.id, content: result }];
          this.store.patch('tasks', taskId, { transcript: next });
        }
        if (controller.signal.aborted || this.closed) break;
        const latest = this.store.get('tasks', taskId);
        if (latest.pendingImage) {
          const bytes = readFileSync(latest.pendingImage);
          this.store.patch('tasks', taskId, { pendingImage: null, transcript: [...latest.transcript, { role: 'user', content: 'Current browser screenshot from the preceding action.', images: [{ data: bytes.toString('base64'), mimeType: 'image/png' }] }] });
        }
        this.store.saveTranscript(this.store.get('tasks', taskId));
        const wait = this.store.get('tasks', taskId).waitRequest;
        if (wait) { await this.pause(taskId, wait); if (wait.type === 'children') this.wakeParents(); return; }
      }
    } catch (error) {
      if (this.closed || controller.signal.aborted) return;
      const message = this.redact(error.message, token);
      const task = this.store.get('tasks', taskId);
      if (task?.recurrence) {
        // A failed occurrence must not silently end the series. Re-queue the
        // next grid point; after several consecutive failures, pause and say
        // so in chat rather than looping on a permanently broken prompt.
        const failures = (task.consecutiveFailures || 0) + 1;
        if (failures >= 3) {
          this.store.transaction(() => {
            this.store.patch('tasks', taskId, { status: 'paused', scheduledAt: null, scheduledFor: null, consecutiveFailures: failures, lastError: message, error: message });
            this.store.message(task.conversationId, 'assistant', `This repeating task paused after ${failures} consecutive failed runs. Last error: ${message.slice(0, 300)}. Resume it from Work when the cause is fixed.`, taskId);
            this.store.event('task.series_paused', taskId, { reason: 'consecutive_failures', failures, error: message.slice(0, 500) });
          });
        } else {
          const anchor = Date.parse(task.recurrenceAnchor || task.scheduledFor || task.createdAt);
          const scheduledAt = new Date(firstOccurrence(task.recurrence, anchor, Date.now())).toISOString();
          this.store.patch('tasks', taskId, { status: 'queued', scheduledAt, scheduledFor: scheduledAt, consecutiveFailures: failures, lastError: message, error: message });
          this.store.event('task.occurrence_failed', taskId, { failures, error: message.slice(0, 500), next: scheduledAt });
        }
        this.emit('change'); this.wakeParents(taskId);
        return;
      }
      this.store.patch('tasks', taskId, { status: 'failed', error: message });
      this.changed('task.failed', taskId, { error: message }); this.wakeParents(taskId);
    } finally {
      const state = this.store.get('tasks', taskId)?.status;
      await Promise.allSettled([
        this.runtime.releaseTask?.(taskId),
        state !== 'waiting' ? this.web.releaseTask?.(taskId) : undefined,
        TERMINAL.has(state) ? this.runtime.discardCheckpoint?.(taskId) : undefined
      ]);
    }
  }
  redact(value, token) { let result = String(value || ''); for (const secret of [token, this.store.settings().apiKey]) if (secret) result = result.split(secret).join('[redacted]'); return result; }
  async execute(taskId, command, { controller, token, cwd, settings, verifier = false }) {
    const commandId = id();
    this.store.put('commands', { id: commandId, taskId, command: this.redact(command, token), status: 'running', verifier, createdAt: now() });
    this.changed('command.started', taskId, { id: commandId, command: this.redact(command, token).slice(0, 500), verifier });
    let result;
    try {
      result = await this.runtime.execute({ taskId, command, cwd, backend: settings.backend, signal: controller.signal, env: { TONK_MEMORY_DIR: this.store.memoryDir, TONK_HISTORY_DIR: this.store.transcriptDir } });
    } catch (error) { result = { exitCode: 1, output: error.message, error: error.message }; }
    result.output = this.redact(result.output ?? `${result.stdout || ''}${result.stderr || ''}`, token);
    for (const key of ['stdout', 'stderr', 'error']) if (result[key]) result[key] = this.redact(result[key], token);
    const record = this.store.patch('commands', commandId, { ...result, status: 'finished', finishedAt: now() });
    const task = this.store.get('tasks', taskId);
    const evidence = task.evidence.at(-1);
    if (!verifier && evidence && (!result.afterRef || result.snapshotErrors?.length || evidence.revision !== result.afterRef)) this.store.patch('tasks', taskId, { verification: 'stale' });
    // Each command has its own immutable episode even if its file tree is unchanged.
    const episodes = join(this.store.memoryDir, 'episodes'); mkdirSync(episodes, { recursive: true, mode: 0o700 });
    atomicWrite(join(episodes, `${commandId}.json`), JSON.stringify(record, null, 2));
    const history = this.store.commitMemory(`Command: ${task.title.slice(0, 70)}`);
    this.changed('command.finished', taskId, { id: commandId, exitCode: result.exitCode, beforeRef: result.beforeRef, afterRef: result.afterRef, ...history });
    return result;
  }
  async pause(taskId, request) {
    // Save a quiescent guest before announcing the wait. The user can reply
    // immediately, or stop the service as soon as the question is visible.
    try { await this.runtime.checkpoint?.(taskId); }
    catch (error) {
      this.changed('guest.checkpoint_failed', taskId, { error: this.redact(error.message) });
    }
    if (this.closed || this.store.get('tasks', taskId)?.status !== 'running') {
      await this.runtime.discardCheckpoint?.(taskId);
      return;
    }
    const task = this.store.patch('tasks', taskId, { status: 'waiting', waitReason: request.type, surface: request.surface ?? this.store.get('tasks', taskId).surface, connection: request.connection || null, question: request.question || null, awaitedIds: request.ids || [], waitRequest: null });
    if (request.question) this.store.message(task.conversationId, 'assistant', request.question, taskId, request.surface?.revision);
    this.changed('task.waiting', taskId, { reason: request.type, question: request.question });
  }
  // Bind a grant to one particular wait. Recheck after the provider round trip.
  connectionGuard({taskId, nonce, id:server}) {
    if (!taskId) return;
    const waiting = () => {
      const task = this.store.get('tasks',taskId);
      if (task?.status !== 'waiting' || task.waitReason !== 'integration' ||
          task.connection?.server !== server || task.connection.nonce !== nonce)
        throw new Error('This connection request is no longer active.');
      return task;
    };
    waiting();
    return {validate:waiting, resume:() => {
      const task = waiting();
      const message = mcpLabel(server) + ' connected.';
      this.store.transaction(() => {
        const prompt = this.store.list('messages',m => m.taskId === taskId && m.content === task.question && m.role === 'assistant').at(-1);
        if (prompt) this.store.patch('messages',prompt.id,{content:message});
        this.store.patch('tasks',taskId,{status:task.connectionOnly?'completed':'queued',
          waitReason:null,question:null,connection:null,result:task.connectionOnly?message:null,
          transcript:[...task.transcript,{role:'user',content:'[Tonk connection event] '+message+' Continue the original request within its authorized scope.'}]});
        this.store.event('integration.connected',taskId,{server});
      });
      this.emit('change');
      this.kick();
    }};
  }

  reply(taskId, content, submission) {
    const task = this.store.get('tasks', taskId);
    let summary, surface = task?.surface;
    if (submission !== undefined) {
      if (task?.status !== 'waiting' || task.waitReason !== 'a2ui' || !surface || surface.revision !== submission?.revision)
        throw new Error('This surface is no longer active');
      const action = acceptAction(surface, submission.message);
      content = action.content;
      summary = action.summary;
      surface = { ...surface, data: action.data };
    } else if (!task || task.status !== 'waiting' || !['question', 'budget'].includes(task.waitReason)) throw new Error('This task is not waiting for an answer');
    if (typeof content !== 'string' || !content.trim() || content.length > 100000) throw new Error('Enter an answer');
    if (task.waitReason === 'budget' && !/^(?:yes|continue|go|resume|proceed|ok|okay|sure)\b/i.test(content.trim())) {
      this.store.message(task.conversationId, 'user', content, taskId);
      this.cancel(taskId); return;
    }
    this.store.transaction(() => {
      if (task.waitReason === 'budget') { const root = this.store.get('tasks', task.rootId); this.store.patch('tasks', root.id, { actionBudget: (root.actionBudget || MAX_ACTIONS) + MAX_ACTIONS }); }
      this.store.patch('tasks', taskId, { status: 'queued', surface, question: null, waitReason: null, transcript: [...task.transcript, { role: 'user', content }] });
      this.store.message(task.conversationId, 'user', summary ?? content, taskId);
      this.store.event('task.answered', taskId);
    });
    this.emit('change'); this.kick();
  }
  resume(taskId) {
    const task = this.store.get('tasks', taskId);
    if (!task || !['interrupted', 'failed'].includes(task.status)) throw new Error('Only interrupted or failed tasks can be resumed');
    const transcript = task.transcript.slice();
    // Repair a tool batch interrupted by a crash; never re-execute its recorded calls.
    const lastAssistant = transcript.findLastIndex(m => m.role === 'assistant');
    for (const call of transcript[lastAssistant]?.toolCalls || []) if (!transcript.slice(lastAssistant + 1).some(m => m.toolCallId === call.id)) transcript.push({ role: 'tool', toolCallId: call.id, content: 'Execution was interrupted. Outcome may be unknown. Inspect command records and external state before taking another action.' });
    transcript.push({ role: 'user', content: 'Resume this task. Inspect recorded evidence first; previous external actions may already have happened. Do not blindly replay them.' });
    this.store.patch('tasks', taskId, { status: 'queued', error: null, transcript }); this.changed('task.resumed', taskId); this.kick();
  }
  cancel(taskId) {
    const task = this.store.get('tasks', taskId);
    if (!task) throw new Error('Task not found');
    if (task.recurrence && task.status === 'queued') {
      // Cancelling a pending occurrence of a repeating task pauses the series;
      // resume starts it again from the next occurrence.
      this.store.patch('tasks', taskId, { status: 'paused', scheduledAt: null, scheduledFor: null });
      this.changed('task.paused', taskId, { repeats: describeRule(task.recurrence) });
      return;
    }
    if (TERMINAL.has(task.status)) return;
    if (task.waitReason === 'integration') {
      const prompt = this.store.list('messages',m => m.taskId === taskId && m.content === task.question && m.role === 'assistant').at(-1);
      if (prompt) this.store.patch('messages',prompt.id,{content:'Connection cancelled.'});
    }
    this.store.patch('tasks', taskId, { status: 'cancelled', surface: null, question: null, waitRequest: null, connection:null });
    this.active.get(taskId)?.abort();
    this.runtime.discardCheckpoint?.(taskId).catch(() => {});
    this.web.releaseTask?.(taskId).catch(() => {});
    for (const child of this.store.list('tasks', t => t.parentId === taskId && !TERMINAL.has(t.status))) this.cancel(child.id);
    this.changed('task.cancelled', taskId); this.wakeParents(taskId);
  }
  resumeSchedule(taskId) {
    const task = this.store.get('tasks', taskId);
    if (!task || task.status !== 'paused' || !task.recurrence) throw new Error('Only a paused repeating task can be resumed');
    const anchor = task.recurrence.kind === 'interval' ? Date.parse(task.recurrenceAnchor || task.createdAt) : Date.parse(task.createdAt);
    const scheduledAt = new Date(firstOccurrence(task.recurrence, anchor, Date.now())).toISOString();
    this.store.patch('tasks', taskId, { status: 'queued', scheduledAt, scheduledFor: scheduledAt, consecutiveFailures: 0, error: null });
    this.changed('task.schedule_resumed', taskId, { scheduledAt });
    this.kick();
    return this.publicTask(this.store.get('tasks', taskId));
  }
  wakeParents() {
    for (const parent of this.store.list('tasks', t => t.status === 'waiting' && t.waitReason === 'children')) {
      const children = parent.awaitedIds.map(key => this.store.get('tasks', key));
      if (children.every(child => child && TERMINAL.has(child.status))) {
        const summary = children.map(child => ({ id: child.id, title: child.title, status: child.status, result: child.result, error: child.error, evidence: child.evidence }));
        this.store.patch('tasks', parent.id, { status: 'queued', waitReason: null, transcript: [...parent.transcript, { role: 'user', content: `Delegated work finished. Inspect and integrate these results; completion is not independent verification.\n${JSON.stringify(summary)}` }] });
        this.changed('task.children_finished', parent.id, { ids: parent.awaitedIds });
      }
    }
    this.kick();
  }
  async command(taskId, args, request = {}) {
    const task = this.store.get('tasks', taskId);
    if (!task || task.status !== 'running') throw new Error('This task is no longer running');
    const [area, operation, ...rest] = args;
    const flags = list => { const out = {}; for (let i = 0; i < list.length; i += 2) { if (!list[i]?.startsWith('--') || list[i + 1] === undefined) throw new Error('Expected --name value'); out[list[i].slice(2)] = list[i + 1]; } return out; };
    if (area === 'mcp' && operation === 'connect') {
      const [server] = rest;
      if (rest.length !== 1 || !/^[a-z][a-z0-9-]{0,39}$/.test(server) || ['chrome','tonk'].includes(server))
        throw new Error('Use tonk mcp connect SERVER with a lowercase name only.');
      if (this.integrations.isConnected(server)) return server + ' is already connected.';
      this.store.patch('tasks',taskId,{waitRequest:{type:'integration',question:mcpQuestion(server),connection:{server,nonce:id()}}});
      return 'Connection requested in chat. The task will resume automatically after approval.';
    }
    if (area === 'mcp') return text(await this.integrations.command(args.slice(1),request.signal));
    if (area === 'memory') {
      if (operation === 'list') return text(this.store.list('memories').map(({ id, title, tags }) => ({ id, title, tags })));
      if (operation === 'search') { const q = rest.join(' ').toLowerCase(); return text(this.store.list('memories', m => `${m.title} ${m.content} ${m.tags.join(' ')}`.toLowerCase().includes(q))); }
      if (operation === 'get') { if (rest[1] === '--at') return text(this.store.recallRevision(rest[2], rest[0])); return text(this.store.get('memories', rest[0]) || { error: 'Memory not found' }); }
      if (operation === 'history') return text(this.store.history(rest[0]));
      if (operation === 'write') { const f = flags(rest); const m = this.store.saveMemory({ title: f.title, content: f.content, tags: f.tags?.split(',') || [], sourceTaskId: taskId, id: f.id }); this.emit('change'); return text(m); }
    }
    if (area === 'delegate') { const child = this.createTask({ conversationId: task.conversationId, content: args.slice(1).join(' '), parentId: taskId }); return text({ id: child.id, status: child.status, message: 'Runs in its own workspace. Use tonk wait to suspend until results arrive.' }); }
    if (area === 'wait') {
      const ids = args.length > 1 ? args.slice(1) : this.store.list('tasks', t => t.parentId === taskId).map(t => t.id);
      if (ids.some(key => this.store.get('tasks', key)?.parentId !== taskId)) throw new Error('You can wait only for your direct children');
      if (!ids.length) return 'No delegated tasks to wait for.';
      this.store.patch('tasks', taskId, { waitRequest: { type: 'children', ids } }); return 'Wait registered. This turn will suspend after the command; child completion resumes it without model polling.';
    }
    if (area === 'a2ui') {
      if (args.length !== 2) throw new Error('Provide one quoted A2UI JSON batch');
      const surface = updateSurface(task.surface, operation);
      const question = surface?.components.find(c => c.component === 'Text' && typeof c.text === 'string')?.text || 'Review options';
      if (surface?.components.some(c => c.component === 'Button')) {
        this.store.patch('tasks', taskId, { waitRequest: { type:'a2ui', question, surface } });
        return 'Surface ready. Waiting for a user action.';
      }
      this.store.patch('tasks', taskId, { surface });
      if (surface) this.store.message(task.conversationId,'assistant',question,taskId,surface.revision);
      this.emit('change');
      return surface ? 'Displayed.' : 'Surface deleted.';
    }
    if (area === 'ask') { const question = args.slice(1).join(' ').trim(); if (!question) throw new Error('A question is required'); this.store.patch('tasks', taskId, { waitRequest: { type: 'question', question } }); return 'Question saved. This turn will suspend after the command; the answer resumes this task.'; }
    if (area === 'schedule') {
      if (operation === 'every') {
        // tonk schedule every 'RULE' [in 'IANA/timezone'] [at 'ISO-8601 start'] [skip-if-late MINUTES] 'TASK'
        const [ruleText, ...tail] = rest;
        const rule = parseRecurrence(ruleText);
        let scheduledAt;
        while (tail.length) {
          if (tail[0] === 'in') {
            if (!tail[1]) throw new Error('Name an IANA timezone after "in", for example in America/New_York');
            rule.timezone = tail[1]; tail.splice(0, 2);
          } else if (tail[0] === 'at') {
            if (!tail[1] || !Number.isFinite(Date.parse(tail[1]))) throw new Error('Use an ISO-8601 timestamp with timezone after "at"');
            scheduledAt = new Date(Date.parse(tail[1])).toISOString(); tail.splice(0, 2);
          } else if (tail[0] === 'skip-if-late') {
            if (!tail[1] || !Number.isFinite(Number(tail[1]))) throw new Error('Give skip-if-late a number of minutes');
            rule.skipIfLateMinutes = Number(tail[1]); tail.splice(0, 2);
          } else break;
        }
        if (rule.kind !== 'interval' && !rule.timezone) rule.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const recurring = this.createTask({ conversationId: task.conversationId, content: tail.join(' '), scheduledAt, recurrence: rule, parentId: taskId });
        return text({ id: recurring.id, scheduledAt: recurring.scheduledAt, repeats: describeRule(rule) });
      }
      const scheduled = this.createTask({ conversationId: task.conversationId, content: args.slice(2).join(' '), scheduledAt: operation, parentId: taskId }); return text({ id: scheduled.id, scheduledAt: scheduled.scheduledAt });
    }
    if (area === 'verify') { const command = args.slice(1).join(' '); if (!command) throw new Error('Provide a verification command'); this.store.patch('tasks', taskId, { pendingVerifier: command }); return 'Check registered. The host will run it after this invocation and attach its actual result. This acknowledgement is not evidence.'; }
    if (area === 'task') { const other = this.store.get('tasks', operation || taskId); if (!other || other.rootId !== task.rootId) throw new Error('Task not found in this goal'); return text(this.publicTask(other)); }
    if (area === 'history') {
      if (operation === 'list') return text(this.store.list('commands', c => !rest[0] || c.taskId === rest[0]).slice(-60).map(({ id, taskId, command, status, exitCode, beforeRef, afterRef }) => ({ id, taskId, command, status, exitCode, beforeRef, afterRef })));
      if (operation === 'read') { const record = this.store.get('commands', rest[0]); if (!record) throw new Error('Command record not found'); return text(record); }
      if (operation === 'files' || operation === 'show') {
        const [ref, path] = rest;
        if (!/^[a-f0-9]{40}$/.test(ref || '') || !this.store.list('commands', c => c.beforeRef === ref || c.afterRef === ref).length) throw new Error('Use a snapshot revision from tonk history list');
        if (operation === 'show' && (!path || path.startsWith('/') || path.split('/').some(p => p === '..'))) throw new Error('Use a relative file path');
        const env = Object.fromEntries(['PATH', 'LANG', 'SystemRoot'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
        const output = execFileSync('git', ['--git-dir', join(this.store.dataDir, 'snapshots.git'), ...(operation === 'files' ? ['ls-tree', '-r', '--name-only', ref] : ['show', `${ref}:${path}`])], { env, maxBuffer: 1024 * 1024, timeout: 15000 });
        return output.subarray(0, 128 * 1024).toString('utf8');
      }
    }
    if (area === 'web' && !['read','search'].includes(operation)) throw new Error('Use tonk web read URL or tonk web search QUERY');
    if (area === 'browser' || area === 'web') {
      const result = await this.web.browser(taskId, args.slice(1), request.signal);
      if (result.image) {
        this.store.patch('tasks', taskId, { pendingImage: result.image });
        return text({ url: result.url, browser: result.browser, screenshot: 'Captured' });
      }
      return text(result);
    }
    if (area === 'help' || !area) return 'tonk mcp list|connect SERVER|tools SERVER|call SERVER TOOL JSON\ntonk memory list|search QUERY|get ID [--at REV]|history [ID]|write --title TITLE --content CONTENT [--tags a,b] [--id ID]\ntonk delegate TASK\ntonk wait [CHILD_ID ...]\ntonk a2ui JSON\ntonk ask QUESTION\ntonk schedule ISO_TIME TASK\ntonk schedule every N minutes|hours|days|weeks [at ISO_TIME] TASK\ntonk schedule every day|WEEKDAYS at HH:MM [in TZ] [at ISO_TIME] [skip-if-late MINUTES] TASK\ntonk verify CHECK_COMMAND\ntonk task [ID]\ntonk history list [TASK_ID]|read COMMAND_ID|files REV|show REV PATH\ntonk web read URL|search QUERY\ntonk browser open URL|snapshot|find TEXT|text|click REF|fill REF TEXT|type REF TEXT|press KEY|scroll PIXELS|wait TEXT|act JSON|upload REF FILE|download REF FILE|screenshot|tabs|new [URL]|switch TAB|close';
    throw new Error('Unknown command. Run tonk help.');
  }
  async close() {
    this.closed = true; clearTimeout(this.timer);
    for (const [key, controller] of this.active) {
      const task = this.store.get('tasks', key);
      if (task?.status === 'running' && task.recurrence) this.skipOccurrence(task, 'interrupted');
      else if (task?.status === 'running') this.store.patch('tasks', key, { status: 'interrupted', error: 'Service stopped; inspect actions before resuming.' });
      controller.abort();
    }
    await this.runtime.close(); await this.web.close();
    // Await in-flight cancellation before closing SQLite.
    while (this.active.size) await new Promise(resolve => setTimeout(resolve, 10));
    await this.integrations.close();
    this.store.close();
  }
}
