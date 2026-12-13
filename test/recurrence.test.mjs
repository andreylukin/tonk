import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Engine } from '../src/engine.mjs';
import { parseRecurrence, validateRule, firstOccurrence, nextOccurrence } from '../src/recurrence.mjs';

// Synthetic schedules and a scripted model only: no live jobs, no real user data.
const answer = content => ({ text: content, toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 } });
const stubWeb = () => ({ available: () => false, close: async () => {}, releaseTask: async () => {} });

async function fixture(t, handler) {
  const dataDir = await mkdtemp(join(tmpdir(), 'tonk-recurrence-test-'));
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

function waitFor(engine, predicate, label, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const finish = (error, result) => { clearTimeout(timer); engine.off('change', inspect); error ? reject(error) : resolve(result); };
    const inspect = () => {
      try { const result = predicate(); if (result) finish(null, result); }
      catch (error) { finish(error); }
    };
    const timer = setTimeout(() => finish(new Error(`Timed out waiting for ${label}: ${JSON.stringify(engine.store.list('tasks').map(({ title, status, error }) => ({ title, status, error })))}`)), timeout);
    engine.on('change', inspect);
    inspect();
  });
}

const localParts = (ms, timezone) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map(part => [part.type, part.value]));

test('parses interval, daily and weekly rules and rejects invalid ones', () => {
  assert.deepEqual(parseRecurrence('every 30 minutes'), { kind: 'interval', every: 30, unit: 'minutes' });
  assert.deepEqual(parseRecurrence('2 hours'), { kind: 'interval', every: 2, unit: 'hours' });
  assert.deepEqual(parseRecurrence('every week'), { kind: 'interval', every: 1, unit: 'weeks' });
  assert.deepEqual(parseRecurrence('every day at 5pm'), { kind: 'daily', time: '17:00', timezone: null });
  assert.deepEqual(parseRecurrence('every day at 09:30'), { kind: 'daily', time: '09:30', timezone: null });
  assert.deepEqual(parseRecurrence('every thursday at 5pm'), { kind: 'weekly', time: '17:00', timezone: null, weekdays: [4] });
  assert.throws(() => parseRecurrence('every 0 minutes'), /whole number/);
  assert.throws(() => parseRecurrence('every 2 weeks'), /longest repeat/);
  assert.throws(() => parseRecurrence('every day at 25:00'), /valid 24-hour/);
  assert.throws(() => parseRecurrence('every day at 13pm'), /1-12/);
  assert.throws(() => parseRecurrence('sometimes'), /Add a time/);
  assert.throws(() => validateRule({ kind: 'daily', time: '17:00', timezone: 'Not/AZone' }), /Unknown timezone/);
  assert.throws(() => validateRule({ kind: 'daily', time: '17:00', timezone: null }), /timezone is required/);
});

test('interval occurrences stay on the anchor grid and skip stale backlog', () => {
  const rule = { kind: 'interval', every: 1, unit: 'hours' };
  const anchor = Date.parse('2026-12-13T10:00:00Z');
  // Three hours after the anchor, the next occurrence is the next grid point,
  // not a list of three missed runs.
  assert.equal(firstOccurrence(rule, anchor, anchor + 3 * 3600000 + 500), anchor + 4 * 3600000);
  // Exactly on a grid point, "next" is strictly after it.
  assert.equal(firstOccurrence(rule, anchor, anchor + 3 * 3600000), anchor + 4 * 3600000);
  assert.equal(nextOccurrence(rule, anchor), anchor + 3600000);
  // A future anchor is its own first occurrence.
  assert.equal(firstOccurrence(rule, anchor + 10 * 3600000, anchor), anchor + 10 * 3600000);
});

test('wall-clock occurrences follow the rule timezone across DST changes', () => {
  const daily = { kind: 'daily', time: '09:00', timezone: 'America/New_York' };
  // 2026-03-08 is the spring-forward Sunday: 9am stays 9am local while the UTC offset moves.
  const before = firstOccurrence(daily, Date.parse('2026-03-07T00:00:00Z'), Date.parse('2026-03-07T00:00:00Z'));
  assert.equal(new Date(before).toISOString(), '2026-03-07T14:00:00.000Z');
  const after = nextOccurrence(daily, before);
  assert.equal(new Date(after).toISOString(), '2026-03-08T13:00:00.000Z');
  const sunday = localParts(after, 'America/New_York');
  assert.equal(sunday.weekday, 'Sun');
  assert.equal(sunday.hour + ':' + sunday.minute, '09:00');
  // Fall-back Sunday 2026-11-01: a 1:30 run resolves to a real local 1:30.
  const fold = { kind: 'daily', time: '01:30', timezone: 'America/New_York' };
  const folded = firstOccurrence(fold, Date.parse('2026-11-01T00:00:00Z'), Date.parse('2026-11-01T00:00:00Z'));
  assert.equal(localParts(folded, 'America/New_York').hour, '01');
  assert.equal(localParts(folded, 'America/New_York').minute, '30');
  // Weekly rules keep their weekday in the rule timezone.
  const weekly = { kind: 'weekly', time: '17:00', timezone: 'America/New_York', weekdays: [4] };
  const thursday = firstOccurrence(weekly, Date.parse('2026-12-13T00:00:00Z'), Date.parse('2026-12-13T00:00:00Z'));
  const parts = localParts(thursday, 'America/New_York');
  assert.equal(parts.weekday, 'Thu');
  assert.equal(parts.hour + ':' + parts.minute, '17:00');
  assert.equal(new Date(thursday).toISOString(), '2026-12-17T22:00:00.000Z');
});

test('a completed recurring task re-queues itself once and runs again without duplicating', async t => {
  let calls = 0;
  const f = await fixture(t, async () => { calls++; return answer(`Occurrence ${calls} done`); });
  const anchor = new Date(Date.now() - 5000).toISOString();
  const task = f.engine.createTask({
    conversationId: f.engine.state().conversationId,
    content: 'Synthetic hourly check',
    scheduledAt: anchor,
    recurrence: { kind: 'interval', every: 1, unit: 'hours' },
  });
  await waitFor(f.engine, () => calls === 1, 'first occurrence to run');
  const requeued = await waitFor(f.engine, () => {
    const current = f.engine.store.get('tasks', task.id);
    return current.status === 'queued' && current.scheduledAt && current;
  }, 'task to re-queue for its next occurrence');
  // Next occurrence is the next grid point after now, roughly an hour out.
  const gap = Date.parse(requeued.scheduledAt) - Date.now();
  assert.ok(gap > 40 * 60000 && gap <= 60 * 60000, `unexpected next-run gap ${gap}ms`);
  assert.equal(requeued.recurrence.label, 'every hour');
  assert.equal(requeued.result, null);
  // Force the next occurrence due and confirm the same task runs again.
  f.engine.store.patch('tasks', task.id, { scheduledAt: new Date(Date.now() - 1000).toISOString() });
  f.engine.kick();
  await waitFor(f.engine, () => calls === 2, 'second occurrence to run');
  await waitFor(f.engine, () => {
    const current = f.engine.store.get('tasks', task.id);
    return current.status === 'queued' && Date.parse(current.scheduledAt) > Date.now() && current;
  }, 'task to re-queue after the second run');
  const copies = f.engine.store.list('tasks', other => other.prompt === 'Synthetic hourly check');
  assert.equal(copies.length, 1);
  const transcript = f.engine.store.get('tasks', task.id).transcript;
  assert.ok(transcript.filter(message => message.role === 'assistant').length >= 2);
  await nextTurn();
});

test('occurrences missed while the service is down run once, with no catch-up burst', async t => {
  let calls = 0;
  const f = await fixture(t, async () => { calls++; return answer('Synthetic daily result'); });
  const threeDaysAgo = new Date(Date.now() - 3 * 24 * 3600000).toISOString();
  const task = f.engine.createTask({
    conversationId: f.engine.state().conversationId,
    content: 'Synthetic daily summary',
    scheduledAt: threeDaysAgo,
    recurrence: { kind: 'interval', every: 1, unit: 'days' },
  });
  await waitFor(f.engine, () => calls === 1, 'the latest missed occurrence to run once');
  const requeued = await waitFor(f.engine, () => {
    const current = f.engine.store.get('tasks', task.id);
    return current.status === 'queued' && current.scheduledAt && current;
  }, 'task to schedule its next future occurrence');
  // The backlog is skipped: exactly one run, next occurrence in the future.
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(calls, 1);
  assert.ok(Date.parse(requeued.scheduledAt) > Date.now());
  assert.equal(f.engine.store.list('messages', message => message.role === 'assistant').length, 1);
  await nextTurn();
});

test('a recurring task survives restart and resumes on its grid', async t => {
  let calls = 0;
  const f = await fixture(t, async () => { throw new Error('The first service closes before the occurrence is due'); });
  const due = Date.now() + 350;
  const task = f.engine.createTask({
    conversationId: f.engine.state().conversationId,
    content: 'Synthetic restart check',
    scheduledAt: new Date(due).toISOString(),
    recurrence: { kind: 'interval', every: 2, unit: 'hours' },
  });
  await f.engine.close();
  const restarted = f.open(async () => { calls++; return answer('Restart occurrence done'); });
  restarted.kick();
  await waitFor(restarted, () => calls === 1, 'occurrence to run after restart');
  const requeued = await waitFor(restarted, () => {
    const current = restarted.store.get('tasks', task.id);
    return current.status === 'queued' && current.scheduledAt && current;
  }, 'task to re-queue after restart');
  assert.equal(calls, 1);
  assert.ok(Date.parse(requeued.scheduledAt) > Date.now());
  await nextTurn();
});

test('cancelling a pending occurrence pauses the series; resume restarts it', async t => {
  let calls = 0;
  const f = await fixture(t, async () => { calls++; return answer('Should not run while paused'); });
  const task = f.engine.createTask({
    conversationId: f.engine.state().conversationId,
    content: 'Synthetic pausable check',
    scheduledAt: new Date(Date.now() + 250).toISOString(),
    recurrence: { kind: 'interval', every: 1, unit: 'hours' },
  });
  f.engine.cancel(task.id);
  const paused = f.engine.store.get('tasks', task.id);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.scheduledAt, null);
  // Past the original due time, nothing runs while paused.
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(calls, 0);
  const resumed = f.engine.resumeSchedule(task.id);
  assert.equal(resumed.status, 'queued');
  assert.ok(Date.parse(resumed.scheduledAt) > Date.now());
  // Bring the resumed occurrence due and confirm exactly one run.
  f.engine.store.patch('tasks', task.id, { scheduledAt: new Date(Date.now() - 1000).toISOString() });
  f.engine.kick();
  await waitFor(f.engine, () => calls === 1, 'resumed occurrence to run once');
  await nextTurn();
});

test('cancelling a one-off scheduled task still cancels it outright', async t => {
  const f = await fixture(t, async () => answer('unused'));
  const task = f.engine.createTask({ conversationId: f.engine.state().conversationId, content: 'Synthetic one-off', scheduledAt: new Date(Date.now() + 60000).toISOString() });
  f.engine.cancel(task.id);
  assert.equal(f.engine.store.get('tasks', task.id).status, 'cancelled');
  assert.throws(() => f.engine.resumeSchedule(task.id), /paused repeating task/);
  await nextTurn();
});

test('recurring creation validates rules and defaults the first occurrence', async t => {
  const f = await fixture(t, async () => answer('unused'));
  const conversationId = f.engine.state().conversationId;
  assert.throws(() => f.engine.createTask({ conversationId, content: 'bad zone', recurrence: { kind: 'daily', time: '17:00', timezone: 'Mars/Olympus' } }), /Unknown timezone/);
  assert.throws(() => f.engine.createTask({ conversationId, content: 'missing zone', recurrence: { kind: 'daily', time: '17:00' } }), /timezone is required/);
  assert.throws(() => f.engine.createTask({ conversationId, content: 'bad kind', recurrence: { kind: 'minutely' } }), /Unsupported recurrence/);
  const daily = f.engine.createTask({ conversationId, content: 'Synthetic 6pm preview', recurrence: { kind: 'daily', time: '18:00', timezone: 'America/New_York' } });
  assert.equal(daily.status, 'queued');
  assert.ok(Date.parse(daily.scheduledAt) > Date.now());
  assert.equal(daily.recurrence.label, 'every day at 18:00 America/New_York');
  const parts = localParts(Date.parse(daily.scheduledAt), 'America/New_York');
  assert.equal(parts.hour + ':' + parts.minute, '18:00');
  await nextTurn();
});

test('the tonk schedule every command creates a recurring child task', async t => {
  let firstCalls = 0;
  const f = await fixture(t, async (request, engine) => {
    firstCalls++;
    if (firstCalls > 1) return answer('done');
    const task = engine.store.list('tasks', candidate => candidate.prompt === 'Set up a repeating synthetic job')[0];
    const anchor = new Date(Date.now() + 3600000).toISOString();
    await engine.command(task.id, ['schedule', 'every', 'every 2 hours', 'at', anchor, 'Synthetic child outcome']);
    await engine.command(task.id, ['schedule', 'every', 'every thursday at 5pm', 'Synthetic weekly outcome']);
    return answer('scheduled');
  });
  const parent = f.engine.createTask({ conversationId: f.engine.state().conversationId, content: 'Set up a repeating synthetic job' });
  await waitFor(f.engine, () => f.engine.store.get('tasks', parent.id)?.status === 'completed', 'parent to finish');
  const hourly = f.engine.store.list('tasks', candidate => candidate.prompt === 'Synthetic child outcome')[0];
  assert.equal(hourly.parentId, parent.id);
  assert.equal(hourly.recurrence.kind, 'interval');
  assert.equal(hourly.recurrence.every, 2);
  assert.equal(hourly.recurrence.unit, 'hours');
  assert.equal(hourly.status, 'queued');
  const weekly = f.engine.store.list('tasks', candidate => candidate.prompt === 'Synthetic weekly outcome')[0];
  assert.equal(weekly.recurrence.kind, 'weekly');
  assert.deepEqual(weekly.recurrence.weekdays, [4]);
  assert.equal(weekly.recurrence.time, '17:00');
  assert.ok(weekly.recurrence.timezone);
  assert.throws(() => parseRecurrence('every someday'), /Add a time/);
  await nextTurn();
});

test('weekday ranges, lists and keywords parse as one weekly rule', () => {
  assert.deepEqual(parseRecurrence('every monday-saturday at 6pm in America/New_York'),
    { kind: 'weekly', weekdays: [1, 2, 3, 4, 5, 6], time: '18:00', timezone: 'America/New_York' });
  assert.deepEqual(parseRecurrence('every monday to saturday at 6pm').weekdays, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(parseRecurrence('every mon-fri at 9am').weekdays, [1, 2, 3, 4, 5]);
  assert.deepEqual(parseRecurrence('every weekday at 9am').weekdays, [1, 2, 3, 4, 5]);
  assert.deepEqual(parseRecurrence('every weekend at 10am').weekdays, [0, 6]);
  assert.deepEqual(parseRecurrence('every monday,wednesday,friday at 9am').weekdays, [1, 3, 5]);
  assert.deepEqual(parseRecurrence('every monday and thursday at 9am').weekdays, [1, 4]);
  assert.equal(parseRecurrence('every thursday at 5pm in America/New_York').timezone, 'America/New_York');
});

test('ambiguous or reversed weekday specs are rejected, never silently dropped', () => {
  assert.throws(() => parseRecurrence('every friday-monday at 9am'), /forward|ambiguous/);
  assert.throws(() => parseRecurrence('every tuesday-tuesday at 9am'), /forward|ambiguous/);
  assert.throws(() => parseRecurrence('every monday or tuesday at 9am'), /Use weekday names/);
  assert.throws(() => parseRecurrence('every monday tuesday at 9am'), /Use weekday names/);
  assert.throws(() => parseRecurrence('every monday-friday-sunday at 9am'), /Use weekday names/);
  assert.throws(() => parseRecurrence('every funday at 9am'), /Use weekday names/);
});

test('a Mon-Sat rule lands on each included weekday and skips Sunday', () => {
  const rule = { kind: 'weekly', weekdays: [1, 2, 3, 4, 5, 6], time: '18:00', timezone: 'America/New_York' };
  // Sunday Dec 13, 2026: the next occurrence is Monday, not Sunday.
  const monday = firstOccurrence(rule, Date.parse('2026-12-13T12:00:00Z'), Date.parse('2026-12-13T12:00:00Z'));
  assert.equal(new Date(monday).toISOString(), '2026-12-14T23:00:00.000Z');
  const saturday = nextOccurrence(rule, firstOccurrence(rule, Date.parse('2026-12-18T12:00:00Z'), Date.parse('2026-12-18T12:00:00Z')));
  assert.equal(localParts(saturday, 'America/New_York').weekday, 'Sat');
  const afterSaturday = nextOccurrence(rule, saturday);
  assert.equal(localParts(afterSaturday, 'America/New_York').weekday, 'Mon');
  assert.equal(validateRule(rule).label === undefined, true); // label is attached by createTask
  assert.equal((({ skipIfLateMinutes, ...rest }) => rest)(rule).kind, 'weekly');
});

test('a transient occurrence failure re-queues the series and success resets the count', async t => {
  let calls = 0;
  const f = await fixture(t, async () => { calls++; if (calls === 1) throw new Error('Synthetic transient model outage'); return answer('Recovered'); });
  const task = f.engine.createTask({
    conversationId: f.engine.state().conversationId,
    content: 'Synthetic flaky daily job',
    scheduledAt: new Date(Date.now() - 1000).toISOString(),
    recurrence: { kind: 'interval', every: 1, unit: 'hours' },
  });
  const failedOnce = await waitFor(f.engine, () => {
    const current = f.engine.store.get('tasks', task.id);
    return current.status === 'queued' && current.consecutiveFailures === 1 && current;
  }, 'series to re-queue after one failure');
  assert.equal(failedOnce.lastError, 'Synthetic transient model outage');
  assert.ok(Date.parse(failedOnce.scheduledAt) > Date.now());
  f.engine.store.patch('tasks', task.id, { scheduledAt: new Date(Date.now() - 1000).toISOString() });
  f.engine.kick();
  await waitFor(f.engine, () => calls === 2, 'the retried occurrence to run');
  const recovered = await waitFor(f.engine, () => {
    const current = f.engine.store.get('tasks', task.id);
    return current.status === 'queued' && current.consecutiveFailures === 0 && current.lastError === null && current;
  }, 'series to reset its failure count after success');
  assert.equal(f.engine.store.list('tasks', other => other.prompt === 'Synthetic flaky daily job').length, 1);
  await nextTurn();
});

test('three consecutive failures pause the series with a chat note', async t => {
  let calls = 0;
  const f = await fixture(t, async () => { calls++; throw new Error(`Synthetic permanent outage ${calls}`); });
  const task = f.engine.createTask({
    conversationId: f.engine.state().conversationId,
    content: 'Synthetic broken daily job',
    scheduledAt: new Date(Date.now() - 1000).toISOString(),
    recurrence: { kind: 'interval', every: 1, unit: 'hours' },
  });
  for (let failure = 1; failure <= 3; failure++) {
    await waitFor(f.engine, () => calls === failure, `failure ${failure} to happen`);
    if (failure < 3) {
      await waitFor(f.engine, () => f.engine.store.get('tasks', task.id).consecutiveFailures === failure, 'failure count to persist');
      f.engine.store.patch('tasks', task.id, { scheduledAt: new Date(Date.now() - 1000).toISOString() });
      f.engine.kick();
    }
  }
  const paused = await waitFor(f.engine, () => {
    const current = f.engine.store.get('tasks', task.id);
    return current.status === 'paused' && current;
  }, 'series to pause after three consecutive failures');
  assert.equal(paused.consecutiveFailures, 3);
  assert.match(paused.lastError, /permanent outage 3/);
  assert.equal(paused.scheduledAt, null);
  const note = f.engine.store.list('messages', message => message.role === 'assistant' && /paused after 3 consecutive failed runs/.test(message.content))[0];
  assert.ok(note, 'a chat note explains the pause');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(calls, 3);
  await nextTurn();
});

test('an occurrence in flight at shutdown is skipped, never replayed', async t => {
  let calls = 0;
  const f = await fixture(t, async () => { calls++; return answer('Must not run'); });
  const anchor = new Date(Date.now() + 3600000).toISOString();
  const task = f.engine.createTask({
    conversationId: f.engine.state().conversationId,
    content: 'Synthetic crash-window job',
    scheduledAt: anchor,
    recurrence: { kind: 'interval', every: 1, unit: 'hours' },
  });
  // Simulate a service stop mid-occurrence: the record says running, no worker owns it.
  f.engine.store.patch('tasks', task.id, { status: 'running' });
  await f.engine.close();
  const restarted = f.open(async () => { calls++; return answer('Must not run'); });
  restarted.kick();
  const requeued = await waitFor(restarted, () => {
    const current = restarted.store.get('tasks', task.id);
    return current.status === 'queued' && current.scheduledAt && current;
  }, 'series to continue from the next occurrence');
  assert.ok(Date.parse(requeued.scheduledAt) >= Date.parse(anchor));
  const skipped = restarted.store.list('events', event => event.type === 'task.occurrence_skipped' && event.taskId === task.id)[0];
  assert.equal(skipped?.detail.reason, 'interrupted');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(calls, 0);
  assert.equal(restarted.store.list('tasks', other => other.status === 'interrupted').length, 0);
  await nextTurn();
});

test('cancelling a running occurrence is final and the series does not resurrect', async t => {
  let calls = 0;
  const f = await fixture(t, async (request, engine) => {
    calls++;
    const task = engine.store.list('tasks', candidate => candidate.prompt === 'Synthetic self-cancelling job')[0];
    engine.cancel(task.id);
    return answer('Late answer after cancel');
  });
  const task = f.engine.createTask({
    conversationId: f.engine.state().conversationId,
    content: 'Synthetic self-cancelling job',
    scheduledAt: new Date(Date.now() - 1000).toISOString(),
    recurrence: { kind: 'interval', every: 1, unit: 'hours' },
  });
  await waitFor(f.engine, () => calls === 1, 'the occurrence to start');
  await new Promise(resolve => setTimeout(resolve, 500));
  const current = f.engine.store.get('tasks', task.id);
  assert.equal(current.status, 'cancelled');
  assert.equal(current.scheduledAt, null);
  assert.equal(calls, 1);
  assert.equal(f.engine.store.list('events', event => event.type === 'task.rescheduled' && event.taskId === task.id).length, 0);
  await nextTurn();
});

test('an occurrence far past its grid time is skipped when skipIfLateMinutes is set', async t => {
  let calls = 0;
  const f = await fixture(t, async () => { calls++; return answer('Stale run that should not happen'); });
  const task = f.engine.createTask({
    conversationId: f.engine.state().conversationId,
    content: 'Synthetic stale-skippable job',
    scheduledAt: new Date(Date.now() - 10 * 60000).toISOString(),
    recurrence: { kind: 'interval', every: 1, unit: 'hours', skipIfLateMinutes: 1 },
  });
  const skipped = await waitFor(f.engine, () => {
    const current = f.engine.store.get('tasks', task.id);
    return current.status === 'queued' && Date.parse(current.scheduledAt) > Date.now() && current;
  }, 'stale occurrence to be skipped to the next grid point');
  const event = f.engine.store.list('events', entry => entry.type === 'task.occurrence_skipped' && entry.taskId === task.id)[0];
  assert.equal(event?.detail.reason, 'stale');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(calls, 0);
  // A fresh occurrence inside the lateness budget still runs.
  f.engine.store.patch('tasks', task.id, { scheduledAt: new Date(Date.now() - 1000).toISOString() });
  f.engine.kick();
  await waitFor(f.engine, () => calls === 1, 'an on-time occurrence to run');
  await nextTurn();
});

test('the tonk schedule every command accepts timezone and skip-if-late options', async t => {
  let firstCalls = 0;
  const f = await fixture(t, async (request, engine) => {
    firstCalls++;
    if (firstCalls > 1) return answer('done');
    const task = engine.store.list('tasks', candidate => candidate.prompt === 'Set up pilot-shaped schedules')[0];
    await engine.command(task.id, ['schedule', 'every', 'monday-saturday at 6pm', 'in', 'America/New_York', 'skip-if-late', '90', 'Synthetic evening preview']);
    await engine.command(task.id, ['schedule', 'every', 'thursday at 5pm in America/New_York', 'Synthetic date ideas']);
    return answer('scheduled');
  });
  const parent = f.engine.createTask({ conversationId: f.engine.state().conversationId, content: 'Set up pilot-shaped schedules' });
  await waitFor(f.engine, () => f.engine.store.get('tasks', parent.id)?.status === 'completed', 'parent to finish');
  const preview = f.engine.store.list('tasks', candidate => candidate.prompt === 'Synthetic evening preview')[0];
  assert.deepEqual(preview.recurrence.weekdays, [1, 2, 3, 4, 5, 6]);
  assert.equal(preview.recurrence.timezone, 'America/New_York');
  assert.equal(preview.recurrence.skipIfLateMinutes, 90);
  assert.equal(preview.recurrence.label, 'every monday-saturday at 18:00 America/New_York, skip if over 90 min late');
  const ideas = f.engine.store.list('tasks', candidate => candidate.prompt === 'Synthetic date ideas')[0];
  assert.deepEqual(ideas.recurrence.weekdays, [4]);
  assert.equal(ideas.recurrence.timezone, 'America/New_York');
  assert.equal(ideas.recurrence.label, 'every thursday at 17:00 America/New_York');
  await nextTurn();
});

test('a graceful shutdown mid-occurrence skips the run and the series survives restart', async t => {
  let calls = 0;
  const f = await fixture(t, async request => {
    calls++;
    // Stay in flight until the host aborts this occurrence at close().
    await new Promise((resolve, reject) => request.signal?.addEventListener('abort', () => reject(new Error('aborted at shutdown'))));
    return answer('unreachable');
  });
  const anchor = new Date(Date.now() + 3600000).toISOString();
  const task = f.engine.createTask({
    conversationId: f.engine.state().conversationId,
    content: 'Synthetic graceful-shutdown job',
    scheduledAt: new Date(Date.now() - 1000).toISOString(),
    recurrence: { kind: 'interval', every: 1, unit: 'hours', },
  });
  f.engine.store.patch('tasks', task.id, { recurrenceAnchor: anchor });
  await waitFor(f.engine, () => f.engine.store.get('tasks', task.id).status === 'running' && true, 'the occurrence to start');
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(calls, 1);
  await f.engine.close();
  // Restart: the series waits for the next occurrence and does not replay.
  const restarted = f.open(async () => { calls++; return answer('Must not replay'); });
  restarted.kick();
  const after = restarted.store.get('tasks', task.id);
  assert.equal(after.status, 'queued');
  assert.equal(Date.parse(after.scheduledAt), Date.parse(anchor));
  const skip = restarted.store.list('events', event => event.type === 'task.occurrence_skipped' && event.taskId === task.id)[0];
  assert.equal(skip?.detail.reason, 'interrupted');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(calls, 1);
  assert.equal(restarted.store.get('tasks', task.id).status, 'queued');
  await nextTurn();
});

test('a series stranded as interrupted by an older version revives on restart', async t => {
  let calls = 0;
  const f = await fixture(t, async () => { calls++; return answer('Must not run'); });
  const task = f.engine.createTask({
    conversationId: f.engine.state().conversationId,
    content: 'Synthetic legacy-stranded job',
    scheduledAt: new Date(Date.now() + 3600000).toISOString(),
    recurrence: { kind: 'interval', every: 1, unit: 'hours' },
  });
  // Simulate the pre-fix graceful shutdown: the row was left 'interrupted'.
  f.engine.store.patch('tasks', task.id, { status: 'interrupted', scheduledAt: null, scheduledFor: null, error: 'Service stopped; inspect actions before resuming.' });
  await f.engine.close();
  const restarted = f.open(async () => { calls++; return answer('Must not run'); });
  restarted.kick();
  const requeued = await waitFor(restarted, () => {
    const current = restarted.store.get('tasks', task.id);
    return current.status === 'queued' && current.scheduledAt && current;
  }, 'stranded series to revive onto its grid');
  assert.ok(Date.parse(requeued.scheduledAt) > Date.now());
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(calls, 0);
  await nextTurn();
});

test('a user-cancelled series stays cancelled through shutdown and restart', async t => {
  let calls = 0;
  const f = await fixture(t, async (request, engine) => {
    calls++;
    const task = engine.store.list('tasks', candidate => candidate.prompt === 'Synthetic cancel-then-restart job')[0];
    engine.cancel(task.id);
    return answer('Late answer after cancel');
  });
  const task = f.engine.createTask({
    conversationId: f.engine.state().conversationId,
    content: 'Synthetic cancel-then-restart job',
    scheduledAt: new Date(Date.now() - 1000).toISOString(),
    recurrence: { kind: 'interval', every: 1, unit: 'hours' },
  });
  await waitFor(f.engine, () => calls === 1, 'the occurrence to start');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(f.engine.store.get('tasks', task.id).status, 'cancelled');
  await f.engine.close();
  const restarted = f.open(async () => { calls++; return answer('Must not run'); });
  restarted.kick();
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(restarted.store.get('tasks', task.id).status, 'cancelled');
  assert.equal(restarted.store.get('tasks', task.id).scheduledAt, null);
  assert.equal(calls, 1);
  await nextTurn();
});

test('invalid schedule option values are rejected instead of becoming task text', async t => {
  const seen = [];
  const f = await fixture(t, async (request, engine) => {
    const task = engine.store.list('tasks', candidate => candidate.prompt === 'Probe invalid schedule options')[0];
    for (const args of [
      ['schedule', 'every', '2 hours', 'at', 'tomorrow', 'Some task'],
      ['schedule', 'every', '2 hours', 'at', 'not-a-date', 'Some task'],
      ['schedule', 'every', '2 hours', 'in'],
      ['schedule', 'every', '2 hours', 'skip-if-late', 'soon', 'Some task'],
    ]) {
      try { await engine.command(task.id, args); seen.push({ args: args.slice(2).join(' '), error: null }); }
      catch (error) { seen.push({ args: args.slice(2).join(' '), error: error.message }); }
    }
    return answer('probed');
  });
  const parent = f.engine.createTask({ conversationId: f.engine.state().conversationId, content: 'Probe invalid schedule options' });
  await waitFor(f.engine, () => f.engine.store.get('tasks', parent.id)?.status === 'completed', 'parent to finish');
  assert.match(seen[0].error, /ISO-8601/);
  assert.match(seen[1].error, /ISO-8601/);
  assert.match(seen[2].error, /IANA timezone/);
  assert.match(seen[3].error, /number of minutes/);
  assert.equal(f.engine.store.list('tasks', candidate => /Some task/.test(candidate.prompt)).length, 0);
  await nextTurn();
});
