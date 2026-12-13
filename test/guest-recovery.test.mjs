import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Runtime } from '../src/runtime.mjs';
import { serveMcp } from '../src/mcpfs.mjs';

async function fixture(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'tonk-recovery-'));
  const runtime = new Runtime({ dataDir, ...options });
  t.after(async () => {
    await runtime.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  return runtime;
}

test('guest recovery preserves private state across repeated waits and refreshes host views', async t => {
  const calls = [];
  const runtime = await fixture(t, { hostCommand: async ({ taskId, args }) => {
    calls.push([taskId, ...args]);
    return 'ok';
  } });
  const taskId = 'resumable';
  const memory = join(runtime.dataDir, 'memory');
  const history = join(runtime.dataDir, 'history');
  const file = runtime.checkpointFile(taskId);
  await Promise.all([mkdir(memory), mkdir(history)]);
  const env = { TONK_MEMORY_DIR: memory, TONK_HISTORY_DIR: history };
  const run = command => runtime.execute({ taskId, command, env });
  const start = await run('printf 0 >/tmp/step; printf start > record');
  assert.equal(start.exitCode, 0, start.output);
  let previous = start.afterRef;
  for (const round of [1, 2]) {
    await runtime.checkpoint(taskId);
    assert.deepEqual(await readdir(join(runtime.dataDir, 'guests')), ['resumable.snap']);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    await writeFile(join(memory,'note'), 'memory-' + round);
    await writeFile(join(history,'log'), 'history-' + round);
    const resumed = await run(`
      set -e
      test "$(cat /tmp/step)" = ${round - 1}
      test "$(cat "$TONK_MEMORY_DIR/note")" = memory-${round}
      test "$(cat "$TONK_HISTORY_DIR/log")" = history-${round}
      if touch "$TONK_MEMORY_DIR/changing" || touch "$TONK_HISTORY_DIR/changing"; then exit 9; fi
      printf ${round} >/tmp/step
      tonk memory search 'round ${round}' >>record
    `);
    assert.equal(resumed.exitCode, 0, resumed.output);
    assert.deepEqual(resumed.snapshotErrors, []);
    assert.equal(resumed.beforeRef, previous);
    assert.deepEqual(resumed.changedPaths, ['record']);
    previous = resumed.afterRef;
    await assert.rejects(stat(file), { code: 'ENOENT' });
  }
  assert.deepEqual(calls, [[taskId,'memory','search','round 1'],[taskId,'memory','search','round 2']]);
  assert.deepEqual(await readdir(memory), ['note']);
  assert.deepEqual(await readdir(history), ['log']);
});

test('a truncated checkpoint blocks execution until explicitly discarded and leaves the workspace intact', async t => {
  const runtime = await fixture(t);
  const taskId = 'truncated';
  const file = runtime.checkpointFile(taskId);
  const cwd = join(runtime.dataDir, 'workspaces', taskId);
  await mkdir(join(runtime.dataDir, 'guests'));
  await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd,'record'), 'saved');
  await writeFile(file, 'partial');
  const result = await runtime.execute({ taskId, command:'printf duplicated >>record' });
  assert.notEqual(result.exitCode, 0);
  assert.equal(await readFile(file, 'utf8'), 'partial');
  assert.equal(await readFile(join(cwd,'record'), 'utf8'), 'saved');
  assert.deepEqual(result.changedPaths, []);
  await runtime.discardCheckpoint(taskId);
  await runtime.discardCheckpoint(taskId);
  const retry = await runtime.execute({ taskId, command:'cat record' });
  assert.equal(retry.exitCode, 0, retry.output);
  assert.equal(retry.stdout, 'saved');
});

test('a cancelled queued command never runs or consumes the saved guest', async t => {
  const runtime = await fixture(t);
  const taskId = 'queued';
  const first = await runtime.execute({ taskId, command:'printf safe >/tmp/marker' });
  assert.equal(first.exitCode, 0, first.output);
  await runtime.checkpoint(taskId);
  const signal = AbortSignal.abort();
  const cancelled = await runtime.execute({ taskId, signal, command:'printf unsafe >/tmp/marker; touch unexpected' });
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.exitCode, 130);
  assert.deepEqual(cancelled.changedPaths, []);
  assert.ok((await stat(runtime.checkpointFile(taskId))).size > 0);
  const retry = await runtime.execute({ taskId, command:'cat /tmp/marker' });
  assert.equal(retry.stdout, 'safe');
});

test('a configured but missing MCPFS driver never silently switches to the direct host bridge', async t => {
  let calls = 0;
  const runtime = await fixture(t, { hostCommand: async () => { calls++; } });
  runtime.mcpfs = join(runtime.dataDir,'missing-driver');
  const result = await runtime.execute({ taskId:'no-driver', command:'tonk help' });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.output, /missing-driver/);
  assert.equal(calls, 0);
});

// Exercise the actual Web Stream boundary between Unkernel and both MCP servers.
async function exchange(chrome, requests, invoke, width = 256) {
  const wire = Buffer.from(requests.map(request => JSON.stringify({ jsonrpc:'2.0', ...request })).join('\r\n') + '\n');
  const stdin = new ReadableStream({
    start(controller) {
      for (let i = 0; i < wire.length; i += width) controller.enqueue(wire.subarray(i, i + width));
      controller.close();
    }
  });
  const parts = [];
  const stdout = new WritableStream({ write(chunk) { parts.push(chunk); } });
  await serveMcp({ stdin, stdout }, invoke, chrome);
  assert.equal(stdout.locked, false);
  return Buffer.concat(parts).toString('utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

function call(name, input, id = 0) {
  return { id, method:'tools/call', params:{ name, arguments:input } };
}

const steps = [['fill','e23','a "quoted" value'],['click','e42']];
const chromeCalls = [
  ['open',{url:'https://example.test/'},'https://example.test/'],
  ['snapshot',{}],
  ['text',{}],
  ['find',{text:'mañana ☕'},'mañana ☕'],
  ['click',{ref:'e12'},'e12'],
  ['fill',{text:'🇯🇵\n東京',ref:'e7'},'e7','🇯🇵\n東京'],
  ['press',{key:'ArrowDown'},'ArrowDown'],
  ['scroll',{pixels:'-600'},'-600'],
  ['wait',{text:'Saved'},'Saved'],
  ['act',{steps},JSON.stringify(steps)],
  ['screenshot',{}],
  ['tabs',{}],
  ['new',{}],
  ['switch',{tab:'t4'},'t4'],
  ['close',{}],
  ['upload',{file:'Travel plan.pdf',ref:'e1'},'e1','Travel plan.pdf'],
  ['download',{file:'雨.txt',ref:'e2'},'e2','雨.txt']
];

for (const [name,input,...expected] of chromeCalls) {
  test('Chrome MCP dispatch preserves argument order for ' + name, async () => {
    const calls = [];
    const replies = await exchange(true, [call(name,input)], async args => {
      calls.push(args);
      return 'success';
    }, 1);
    assert.deepEqual(calls, [['browser',name,...expected]]);
    assert.deepEqual(replies,[{ jsonrpc:'2.0', id:0, result:{ content:[{ type:'text', text:'success' }] } }]);
  });
}

for (const chrome of [false,true]) {
  const provider = chrome ? 'chrome' : 'tonk';
  test(provider + ' advertises its own catalog and ignores notifications in a shared input chunk', async () => {
    const [init,list,resources,pong] = await exchange(chrome, [
      { id:0,method:'initialize' }, { method:'notifications/initialized' },
      { id:'tools',method:'tools/list' }, { id:'resources',method:'resources/list' }, { id:4,method:'ping' }
    ], assert.fail, 2048);
    assert.deepEqual([init.id,list.id,resources.id,pong.id], [0,'tools','resources',4]);
    assert.equal(init.result.serverInfo.name, provider);
    assert.deepEqual(pong.result, {});
    const tools = list.result.tools.map(tool => tool.name);
    assert.equal(new Set(tools).size, tools.length);
    if (chrome) assert.deepEqual(tools.sort(), chromeCalls.map(row => row[0]).sort());
    else {
      assert.ok(tools.includes('memory'));
      assert.ok(!tools.includes('click'));
    }
    assert.ok(resources.result.resources.length);
    for (const item of resources.result.resources) assert.ok(item.uri.startsWith(provider + '://'));
  });

  test(provider + ' rejects foreign resources and tools without forwarding them', async () => {
    const calls = [];
    const replies = await exchange(chrome, [
      { id:1, method:'resources/read', params:{uri:chrome?'tonk://task/current.json':'chrome://page/page.txt'} },
      call(chrome?'memory':'click',{},2), {id:3,method:'ping'}
    ], async args => { calls.push(args); });
    assert.deepEqual(calls, []);
    assert.ok(replies[0].error && replies[1].error);
    assert.deepEqual(replies[2].result,{});
  });
}

for (const file of ['snapshot.yaml','page.txt','tabs.json','url.txt','screenshot.png']) {
  test('Chrome resource is read fresh on every request for ' + file, async () => {
    const uri = 'chrome://page/' + file;
    const calls = [];
    const png = file.endsWith('.png');
    const replies = await exchange(true, [1,2].map(id => ({id,method:'resources/read',params:{uri}})), async args => {
      calls.push(args);
      const value = 'version ' + calls.length;
      return png ? Buffer.from(value).toString('base64') : value;
    });
    assert.deepEqual(calls,[['browser','resource',file],['browser','resource',file]]);
    for (const [i,{result}] of replies.entries()) {
      assert.equal(result.ttlMs,0);
      const [content] = result.contents;
      assert.equal(content.uri,uri);
      if (png) assert.equal(content.mimeType,'image/png');
      assert.equal(png ? Buffer.from(content.blob,'base64').toString() : content.text, 'version ' + (i+1));
    }
  });
}

test('MCP tool failure does not replay the action or terminate the next request', async () => {
  const calls = [];
  const [error,recovery] = await exchange(false, [
    call('verify',{args:['check files']},1), call('task',{},2)
  ], async args => {
    calls.push(args);
    if (args[0] === 'verify') throw new Error('check unavailable');
    return 'running';
  });
  assert.equal(error.result.isError,true);
  assert.equal(error.result.content[0].text,'check unavailable');
  assert.equal(recovery.result.content[0].text,'running');
  assert.deepEqual(calls,[['verify','check files'],['task']]);
});

for (const [chrome,name,input] of [
  [true,'click',{}], [true,'fill',{ref:'e1',text:42}], [true,'act',{steps:'not an array'}],
  [true,'close',{tab:'t1'}], [false,'memory',{args:[null]}], [false,'task',{ignored:'extra'}]
]) {
  test('MCP rejects invalid ' + name + ' arguments before invoking the host', async () => {
    const calls = [];
    const [reply] = await exchange(chrome,[call(name,input)], async args => { calls.push(args); });
    assert.deepEqual(calls,[]);
    assert.equal(reply.error.code,-32602);
  });
}
