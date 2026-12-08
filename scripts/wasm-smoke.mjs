import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Runtime } from '../src/runtime.mjs';

// A real Linux/WASM smoke test. The first run downloads Unkernel's versioned Debian image.
const dir = await mkdtemp(path.join(tmpdir(), 'tonk-wasm-smoke-'));
let calls = 0;
const runtime = new Runtime({ dataDir: dir, hostCommand: async ({taskId,args}) => {
  calls++;
  assert.equal(taskId,'smoke'); assert.deepEqual(args,['memory','list']);
  return { ok:true, source:'host' };
} });
try {
  const memory = path.join(dir,'memory'), history = path.join(dir,'history');
  await mkdir(memory); await mkdir(history);
  await writeFile(path.join(memory,'note.txt'),'persistent memory');
  await writeFile(path.join(history,'past.txt'),'old evidence');
  const result = await runtime.execute({
    taskId:'smoke',backend:'unkernel',timeoutMs:120000,
    env:{TONK_MEMORY_DIR:memory,TONK_HISTORY_DIR:history},
    command:'printf "bash=%s\\n" "$BASH_VERSION"; uname -m; cat "$TONK_MEMORY_DIR/note.txt"; cat "$TONK_HISTORY_DIR/past.txt"; printf durable > proof.txt; tonk memory list'
  });
  assert.equal(result.exitCode,0,result.output); assert.match(result.stdout,/aarch64/);
  assert.match(result.stdout,/persistent memory/); assert.match(result.stdout,/old evidence/);
  assert.notEqual(result.beforeRef,result.afterRef); assert.deepEqual(result.changedPaths,['proof.txt']);
  assert.equal(await readFile(path.join(dir,'workspaces','smoke','proof.txt'),'utf8'),'durable');
  assert.equal(calls,1); assert.deepEqual(result.snapshotErrors,[]);
  console.log('PASS: real Unkernel Bash, aarch64 Linux, read-only memory/history mounts, host command bridge, durable workspace and Git snapshots.');
  console.log(JSON.stringify({beforeRef:result.beforeRef,afterRef:result.afterRef,changedPaths:result.changedPaths},null,2));
} finally {
  await runtime.close();
  await rm(dir,{recursive:true,force:true});
}
