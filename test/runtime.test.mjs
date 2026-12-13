import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, chmod, symlink, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Runtime } from '../src/runtime.mjs';

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'tonk-runtime-'));
  const runtime = new Runtime({ dataDir: dir });
  t.after(async () => { await runtime.close(); await rm(dir, {recursive:true,force:true}); });
  return { dir, runtime };
}

test('Unkernel Bash captures both streams and preserves nonzero exit status', async t => {
  const { runtime } = await fixture(t);
  const r = await runtime.execute({ taskId:'streams', command:'printf hello; printf problem >&2; exit 7' });
  assert.equal(r.exitCode,7); assert.equal(r.stdout,'hello'); assert.equal(r.stderr,'problem');
  assert.ok(r.beforeRef); assert.equal(r.beforeRef,r.afterRef); assert.deepEqual(r.snapshotErrors,[]);
});

test('Git snapshots preserve binary files, executable bits, symlinks and nested repository work without changing user Git', async t => {
  const { dir, runtime } = await fixture(t), cwd = path.join(dir,'project');
  await mkdir(cwd); execFileSync('git',['init',cwd],{stdio:'ignore'});
  const binary = Buffer.from([0,255,1,128,65]); await writeFile(path.join(cwd,'binary.dat'),binary);
  await writeFile(path.join(cwd,'run.sh'),'#!/bin/sh\nexit 0\n'); await chmod(path.join(cwd,'run.sh'),0o755);
  await symlink('binary.dat',path.join(cwd,'link'));
  await writeFile(path.join(cwd,'.env'),'PRIVATE=secret');
  execFileSync('git',['-C',cwd,'add','binary.dat']);
  const userIndex = await readFile(path.join(cwd,'.git','index'));
  await mkdir(path.join(cwd,'nested')); execFileSync('git',['init',path.join(cwd,'nested')],{stdio:'ignore'});
  await writeFile(path.join(cwd,'nested','untracked.txt'),'actual content');
  const r = await runtime.execute({taskId:'snapshot',cwd,command:'printf changed > new.txt'});
  assert.deepEqual(r.snapshotErrors,[]); assert.deepEqual(r.changedPaths,['new.txt']);
  const git = args => execFileSync('git',['--git-dir',path.join(dir,'snapshots.git'),...args]);
  assert.deepEqual(git(['show',`${r.afterRef}:binary.dat`]),binary);
  assert.equal(git(['show',`${r.afterRef}:nested/untracked.txt`]).toString(),'actual content');
  assert.equal(git(['show',`${r.afterRef}:link`]).toString(),'binary.dat');
  assert.match(git(['ls-tree',r.afterRef,'run.sh']).toString(),/^100755/);
  assert.equal(git(['ls-tree',r.afterRef,'.env']).toString(),'');
  assert.deepEqual(await readFile(path.join(cwd,'.git','index')),userIndex);
  assert.throws(() => execFileSync('git',['-C',cwd,'rev-parse','--verify','HEAD'],{stdio:'ignore'}));
});

test('same workspace is serialized while separate workspaces proceed independently', async t => {
  const { dir, runtime } = await fixture(t), cwd = path.join(dir,'shared');
  const first = runtime.execute({taskId:'one',cwd,command:'sleep .15; printf first > order'});
  const second = runtime.execute({taskId:'two',cwd,command:'cat order; printf second >> order'});
  const independent = await runtime.execute({taskId:'three',command:'printf independent'});
  assert.equal(independent.stdout,'independent'); await first;
  const result = await second; assert.equal(result.stdout,'first');
  assert.equal(await readFile(path.join(cwd,'order'),'utf8'),'firstsecond');
});

test('deadline and cancellation stop guests and return bounded output', async t => {
  const { runtime } = await fixture(t);
  const timeout = await runtime.execute({taskId:'timeout',command:'sleep 30 & wait',timeoutMs:80});
  assert.equal(timeout.exitCode,124); assert.equal(timeout.timedOut,true);
  const controller = new AbortController();
  const pending = runtime.execute({taskId:'cancel',command:'sleep 30',signal:controller.signal});
  setTimeout(() => controller.abort(),50);
  const cancelled = await pending; assert.equal(cancelled.cancelled,true);
  const huge = await runtime.execute({taskId:'output',command:"head -c 300000 /dev/zero | tr '\\0' a"});
  assert.equal(huge.exitCode,0); assert.equal(huge.truncated,true); assert.ok(huge.stdout.length<=256*1024);
});

test('model API secrets in the server environment are not inherited by Bash', async t => {
  const { runtime } = await fixture(t);
  const original = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY='private-runtime-test';
  try {
    const r = await runtime.execute({taskId:'environment',command:'printf "%s|%s" "$OPENAI_API_KEY" "$TONK_TASK_ID"'});
    assert.equal(r.stdout,'|environment');
  } finally { original === undefined ? delete process.env.OPENAI_API_KEY : process.env.OPENAI_API_KEY=original; }
});

test('real Unkernel guest runs Bash, host commands and durable files, and recovers after cancellation', {skip:process.env.TONK_TEST_UNKERNEL !== '1'}, async t => {
  const { dir, runtime } = await fixture(t);
  const memoryDir = path.join(dir,'memory'); await mkdir(memoryDir); await writeFile(path.join(memoryDir,'note.txt'),'remembered');
  runtime.hostCommand = async ({taskId,args}) => ({taskId,args});
  const options = { taskId:'wasm', backend:'unkernel', env:{TONK_MEMORY_DIR:memoryDir}, timeoutMs:90000 };
  const first = await runtime.execute({...options,command:'printf "$BASH_VERSION\\n"; uname -m; cat "$TONK_MEMORY_DIR/note.txt"; printf durable > proof.txt; tonk memory list'});
  assert.equal(first.exitCode,0,first.output); assert.match(first.stdout,/aarch64/); assert.match(first.stdout,/remembered/);
  assert.match(first.stdout,/"args":\["memory","list"\]/); assert.deepEqual(first.changedPaths,['proof.txt']);
  const readOnly = await runtime.execute({...options,command:'printf overwrite > "$TONK_MEMORY_DIR/note.txt"'});
  assert.notEqual(readOnly.exitCode,0); assert.equal(await readFile(path.join(memoryDir,'note.txt'),'utf8'),'remembered');
  const stopped = await runtime.execute({...options,command:'sleep 30',timeoutMs:100});
  assert.equal(stopped.timedOut,true);
  const restored = await runtime.execute({...options,command:'cat proof.txt'});
  assert.equal(restored.stdout,'durable'); assert.equal(restored.exitCode,0);
});

test('native execution cannot be selected, even explicitly', async t => {
  const { runtime } = await fixture(t);
  await assert.rejects(runtime.execute({ taskId: 'blocked', backend: 'native', command: 'true' }), /Unknown backend/);
});

test('OpenAI MCPFS mounts read-only tools and resources inside the task guest', async t => {
  const { runtime } = await fixture(t);
  if (!runtime.mcpfs) return t.skip('Build scripts/build-mcpfs.sh to exercise guest FUSE');
  const calls = [];
  runtime.hostCommand = async ({taskId, args}) => {
    calls.push({taskId, args});
    return {taskId, args};
  };
  const result = await runtime.execute({ taskId: 'mounted', command: `
    set -e
    grep ' /mcp fuse ro,' /proc/mounts
    cat /mcp/resources/tonk/task/current.json
    tonk memory search 'a "quoted" value' '$(false)'
    /mcp/tools/verify '{"args":["test -f file"]}'
    ! touch /mcp/extra
  ` });
  assert.equal(result.backend, 'unkernel');
  assert.equal(result.exitCode, 0, result.output);
  assert.match(result.stdout, /"taskId":"mounted"/);
  assert.deepEqual(calls, [
    {taskId:'mounted', args:['task']},
    {taskId:'mounted', args:['memory','search','a "quoted" value','$(false)']},
    {taskId:'mounted', args:['verify','test -f file']}
  ]);
});

test('a guest checkpoint restores private files and reconnects the host bridge after restart', async t => {
  const { dir, runtime } = await fixture(t);
  const taskId = 'paused';
  runtime.hostCommand = async () => 'before';
  const first = await runtime.execute({taskId, command:'printf private >/tmp/proof; tonk help'});
  assert.equal(first.exitCode,0,first.output);
  assert.match(first.stdout,/before/);
  await runtime.checkpoint(taskId);
  await runtime.close();
  const next = new Runtime({dataDir:dir,hostCommand:async () => 'after'});
  try {
    const resumed = await next.execute({taskId,command:'cat /tmp/proof && tonk help'});
    assert.equal(resumed.exitCode,0,resumed.output);
    assert.match(resumed.stdout,/privateafter/);
    await assert.rejects(readFile(next.checkpointFile(taskId)), {code:'ENOENT'});
  } finally { await next.close(); }
});
