import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Engine } from '../src/engine.mjs';

// Scripted model fixtures exercise the real durable engine, SQLite, Bash, and Git.
// They are deterministic tests, not a substitute provider or a product demo mode.
const answer = content => ({ text: content, toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } });
const command = (id, value) => ({ text: '', toolCalls: [{ id, name: 'bash', arguments: { command: value } }], usage: { inputTokens: 1, outputTokens: 1 } });
const stubWeb = () => ({ available: () => false, close: async () => {}, releaseTask: async () => {} });
const taskFor = (engine, prompt) => engine.store.list('tasks', task => task.prompt === prompt)[0];

async function fixture(t, handler) {
  const dataDir = await mkdtemp(join(tmpdir(), 'tonk-engine-test-'));
  const engines = [];
  const open = model => {
    let engine;
    engine = new Engine({ dataDir, model: request => model(request, engine), web: stubWeb() });
    engine.store.saveSettings({ provider: 'compatible', model: 'deterministic-test-fixture', baseUrl: 'http://localhost:9999/v1', maxWorkers: 1 });
    engines.push(engine);
    return engine;
  };
  t.after(async () => {
    for (const engine of engines) if (!engine.closed) await engine.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  return { dataDir, engine: open(handler), open };
}

function waitFor(engine, predicate, label, timeout = 60000) {
  return new Promise((resolve, reject) => {
    const finish = (error, result) => {
      clearTimeout(timer);
      engine.off('change', inspect);
      error ? reject(error) : resolve(result);
    };
    const inspect = () => {
      try { const result = predicate(); if (result) finish(null, result); }
      catch (error) { finish(error); }
    };
    const timer = setTimeout(() => {
      const tasks = engine.store.list('tasks').map(({ title, status, waitReason, error }) => ({ title, status, waitReason, error }));
      finish(new Error(`Timed out waiting for ${label}: ${JSON.stringify(tasks)}`));
    }, timeout);
    engine.on('change', inspect);
    inspect();
  });
}

function status(engine, taskId, expected) {
  return waitFor(engine, () => {
    const task = engine.store.get('tasks', taskId);
    return task?.status === expected && task;
  }, `task to become ${expected}`);
}

test('a question survives restart and the answer resumes the same task with file evidence', async t => {
  let firstCalls = 0;
  const f = await fixture(t, async (request, engine) => {
    firstCalls++;
    if (firstCalls === 1) return command('write-note', 'printf "question persisted" > note.txt');
    const task = taskFor(engine, 'Choose a meeting time');
    await engine.command(task.id, ['ask', 'Which time works for you?']);
    return command('ask-record', 'printf "question already registered by the test host bridge"');
  });
  const conversationId = f.engine.state().conversationId;
  const created = f.engine.createTask({ conversationId, content: 'Choose a meeting time' });
  const waiting = await status(f.engine, created.id, 'waiting');
  assert.equal(waiting.waitReason, 'question');
  assert.equal(waiting.question, 'Which time works for you?');
  assert.equal(firstCalls, 2);
  const episode = f.engine.store.list('commands')[0];
  assert.equal(episode.exitCode, 0);
  assert.match(episode.afterRef, /^[a-f0-9]{40}$/);
  assert.equal(await readFile(join(f.dataDir, 'workspaces', created.id, 'note.txt'), 'utf8'), 'question persisted');
  await nextTurn();
  await f.engine.close();

  let resumedCalls = 0;
  const resumed = f.open(async request => {
    resumedCalls++;
    assert.ok(request.messages.some(message => message.role === 'user' && message.content === 'Tuesday at 3 pm'));
    assert.ok(request.messages.some(message => message.role === 'tool' && message.toolCallId === 'ask-record'));
    return answer('Tuesday at 3 pm is recorded.');
  });
  resumed.kick();
  await nextTurn();
  assert.equal(resumedCalls, 0, 'a persisted question must not invoke the model without an answer');
  assert.equal(resumed.store.get('tasks', created.id).status, 'waiting');
  resumed.reply(created.id, 'Tuesday at 3 pm');
  const finished = await status(resumed, created.id, 'completed');
  assert.equal(finished.result, 'Tuesday at 3 pm is recorded.');
  assert.equal(resumedCalls, 1);
  assert.equal(resumed.store.list('tasks').length, 1);
  assert.equal(resumed.store.list('messages', message => message.content === waiting.question).length, 1);
  const transcript = JSON.parse(await readFile(join(f.dataDir, 'transcripts', `${created.id}.json`), 'utf8'));
  assert.equal(transcript.at(-1).content, finished.result);
  await nextTurn();
});

test('a waiting parent releases the only worker slot and resumes after child completion', async t => {
  let parentCalls = 0, childCalls = 0, childId;
  const f = await fixture(t, async (request, engine) => {
    const prompt = request.messages.find(message => message.role === 'user')?.content;
    if (prompt === 'Gather and integrate evidence') {
      parentCalls++;
      if (parentCalls === 1) {
        const parent = taskFor(engine, prompt);
        const child = JSON.parse(await engine.command(parent.id, ['delegate', 'Collect child evidence']));
        childId = child.id;
        await engine.command(parent.id, ['wait', childId]);
        return command('parent-wait', 'printf "delegation recorded"');
      }
      assert.match(request.messages.at(-1).content, /Delegated work finished/);
      assert.match(request.messages.at(-1).content, /Child evidence ready/);
      return answer('Integrated the child evidence.');
    }
    assert.equal(prompt, 'Collect child evidence');
    childCalls++;
    return childCalls === 1 ? command('child-file', 'printf "observed evidence" > evidence.txt') : answer('Child evidence ready.');
  });
  let peakWorkers = 0;
  f.engine.on('change', () => { peakWorkers = Math.max(peakWorkers, f.engine.active.size); });
  const task = f.engine.createTask({ conversationId: f.engine.state().conversationId, content: 'Gather and integrate evidence' });
  const finished = await status(f.engine, task.id, 'completed');
  assert.equal(finished.result, 'Integrated the child evidence.');
  assert.equal(parentCalls, 2);
  assert.equal(childCalls, 2);
  assert.equal(peakWorkers, 1);
  assert.equal(f.engine.store.get('tasks', childId).status, 'completed');
  assert.equal(await readFile(join(f.dataDir, 'workspaces', childId, 'evidence.txt'), 'utf8'), 'observed evidence');
  assert.ok(f.engine.store.list('events').some(event => event.type === 'task.children_finished' && event.taskId === task.id));
  await nextTurn();
});

test('restart interrupts an in-flight task and explicit resume never replays its unresolved call', async t => {
  let calls = 0;
  const f = await fixture(t, async () => { calls++; return answer('should not run'); });
  f.engine.closed = true; // Hold dispatch while constructing the durable crash state.
  const task = f.engine.createTask({ conversationId: f.engine.state().conversationId, content: 'Recover an interrupted action' });
  const original = f.engine.store.get('tasks', task.id);
  f.engine.store.patch('tasks', task.id, {
    status: 'running',
    transcript: [...original.transcript, { role: 'assistant', content: '', toolCalls: [command('unknown-effect', 'printf "replayed" > MUST_NOT_EXIST').toolCalls[0]] }],
  });
  f.engine.store.put('commands', { id: 'unresolved-command', taskId: task.id, command: 'printf "replayed" > MUST_NOT_EXIST', status: 'running', createdAt: new Date().toISOString() });
  f.engine.closed = false;
  await f.engine.close();
  const restarted = f.open(async request => {
    calls++;
    const result = request.messages.find(message => message.role === 'tool' && message.toolCallId === 'unknown-effect');
    assert.match(result.content, /Outcome may be unknown/);
    return answer('Interrupted action inspected; no replay performed.');
  });
  restarted.kick();
  await nextTurn();
  assert.equal(restarted.store.get('tasks', task.id).status, 'interrupted');
  assert.equal(calls, 0);
  restarted.resume(task.id);
  await status(restarted, task.id, 'completed');
  assert.equal(calls, 1);
  assert.equal(restarted.store.list('commands').length, 1);
  assert.equal(restarted.store.get('commands', 'unresolved-command').status, 'interrupted');
  assert.equal(restarted.store.get('commands', 'unresolved-command').outcome, 'unknown');
  assert.equal(existsSync(join(f.dataDir, 'workspaces', task.id, 'MUST_NOT_EXIST')), false);
  await nextTurn();
});

test('a shared action budget pauses before another model request and continues explicitly', async t => {
  let calls = 0;
  const f = await fixture(t, async () => ++calls === 1 ? command('budget-step', 'printf "one action" > action.txt') : answer('Finished after continuation.'));
  const created = f.engine.createTask({ conversationId: f.engine.state().conversationId, content: 'Work within an action allowance' });
  f.engine.store.patch('tasks', created.id, { actionBudget: 1 });
  const waiting = await status(f.engine, created.id, 'waiting');
  assert.equal(waiting.waitReason, 'budget');
  assert.equal(waiting.actionCount, 1);
  assert.equal(calls, 1);
  assert.equal(f.engine.store.list('commands').length, 1);
  f.engine.reply(created.id, 'Continue');
  const finished = await status(f.engine, created.id, 'completed');
  assert.equal(finished.actionBudget, 101);
  assert.equal(calls, 2);
  await nextTurn();
});

test('a scheduled task survives restart and starts only when due', async t => {
  let calledAt = 0;
  const f = await fixture(t, async () => { throw new Error('The first service should close before this task runs'); });
  const due = Date.now() + 350;
  const task = f.engine.createTask({ conversationId: f.engine.state().conversationId, content: 'Send me a local reminder', scheduledAt: new Date(due).toISOString() });
  assert.equal(f.engine.store.get('tasks', task.id).status, 'queued');
  await f.engine.close();
  const restarted = f.open(async () => { calledAt = Date.now(); return answer('Your local reminder is due.'); });
  restarted.kick();
  const result = await status(restarted, task.id, 'completed');
  assert.ok(calledAt >= due, `task started ${due - calledAt}ms too early`);
  assert.equal(result.result, 'Your local reminder is due.');
  assert.equal(restarted.store.list('messages', message => message.role === 'assistant').length, 1);
  await nextTurn();
});

test('restart reconciles a completed child whose parent wake event was never delivered', async t => {
  let calls = 0;
  const f = await fixture(t, async () => { throw new Error('Dispatch is held while constructing a crash state'); });
  f.engine.closed = true;
  const conversationId = f.engine.state().conversationId;
  const parent = f.engine.createTask({ conversationId, content: 'Resume after persisted child completion' });
  const child = f.engine.createTask({ conversationId, content: 'Already completed child', parentId: parent.id });
  f.engine.store.patch('tasks', child.id, { status: 'completed', result: 'Durable child result' });
  f.engine.store.patch('tasks', parent.id, { status: 'waiting', waitReason: 'children', awaitedIds: [child.id] });
  f.engine.closed = false;
  await f.engine.close();
  const restarted = f.open(async request => {
    calls++;
    assert.match(request.messages.at(-1).content, /Durable child result/);
    return answer('Recovered the completed child.');
  });
  restarted.kick();
  const recovered = await status(restarted, parent.id, 'completed', 2500);
  assert.equal(recovered.result, 'Recovered the completed child.');
  assert.equal(calls, 1);
  await nextTurn();
});

test('startup removes stale memory views after a committed deletion', async t => {
  const f = await fixture(t, async () => answer('unused'));
  const memory = f.engine.store.saveMemory({ title: 'Temporary preference', content: 'A preference later deleted.' });
  const path = join(f.dataDir, 'memory', `${memory.id}.json`);
  const oldView = await readFile(path, 'utf8');
  f.engine.store.removeMemory(memory.id);
  // Crash injection: deletion committed, but the old materialized file survived.
  await writeFile(path, oldView);
  await f.engine.close();
  const restarted = f.open(async () => answer('unused'));
  assert.equal(restarted.store.get('memories', memory.id), null);
  assert.equal(existsSync(path), false, 'the filesystem memory view must agree with the durable database');
});

test('verification records the actual check and becomes stale after a later edit', async t => {
  let calls = 0;
  const f = await fixture(t, async (request, engine) => {
    calls++;
    if (calls === 1) {
      await engine.command(taskFor(engine, 'Verify then edit an artifact').id, ['verify', 'test "$(cat result.txt)" = correct']);
      return command('create-artifact', 'printf "correct" > result.txt');
    }
    if (calls === 2) {
      assert.match(request.messages.at(-1).content, /Verification command:/);
      assert.match(request.messages.at(-1).content, /Exit code: 0/);
      return command('later-edit', 'printf "changed" > result.txt');
    }
    return answer('The artifact changed after its successful check.');
  });
  const task = f.engine.createTask({ conversationId: f.engine.state().conversationId, content: 'Verify then edit an artifact' });
  const completed = await status(f.engine, task.id, 'completed');
  assert.equal(completed.verification, 'stale');
  assert.equal(completed.evidence.length, 1);
  assert.equal(completed.evidence[0].passed, true);
  assert.equal(completed.evidence[0].exitCode, 0);
  const records = f.engine.store.list('commands');
  assert.equal(records.length, 3);
  assert.equal(records[1].verifier, true);
  assert.notEqual(records[2].afterRef, completed.evidence[0].revision);
  await nextTurn();
});

test('declining another action budget cancels without granting more actions', async t => {
  let calls = 0;
  const f = await fixture(t, async () => { calls++; return command('one-step', 'printf "one step"'); });
  const task = f.engine.createTask({ conversationId: f.engine.state().conversationId, content: 'Stop when the allowance is declined' });
  f.engine.store.patch('tasks', task.id, { actionBudget: 1 });
  await status(f.engine, task.id, 'waiting');
  f.engine.reply(task.id, 'No, stop here.');
  const cancelled = await status(f.engine, task.id, 'cancelled');
  assert.equal(cancelled.actionBudget, 1);
  assert.equal(calls, 1);
  await nextTurn();
});

test('shutdown immediately after completion preserves the completed state', async t => {
  const f = await fixture(t, async () => answer('Durably finished.'));
  const task = f.engine.createTask({ conversationId: f.engine.state().conversationId, content: 'Complete just before shutdown' });
  await status(f.engine, task.id, 'completed');
  // Do not wait for run().finally cleanup: exercise the terminal/active overlap.
  await f.engine.close();
  const restarted = f.open(async () => { throw new Error('A completed task must not run again'); });
  assert.equal(restarted.store.get('tasks', task.id).status, 'completed');
  assert.equal(restarted.store.get('tasks', task.id).result, 'Durably finished.');
});
