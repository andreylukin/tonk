#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
if (args[0] === 'start' || (!args.length && !process.env.TONK_TASK_ID)) {
  const child = spawn(process.execPath, [join(dirname(dirname(fileURLToPath(import.meta.url))), 'src', 'server.mjs'), ...args.slice(1)], { stdio: 'inherit', env: process.env });
  child.on('exit', code => process.exit(code ?? 1));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
} else if (!process.env.TONK_CONTROL_URL || !process.env.TONK_TASK_TOKEN) {
  console.error('Run `tonk start` to open the app. Agent commands are available inside a tonk worker.');
  process.exitCode = 1;
} else {
  try {
    const response = await fetch(`${process.env.TONK_CONTROL_URL}/internal/command`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.TONK_TASK_TOKEN}` }, body: JSON.stringify({ taskId: process.env.TONK_TASK_ID, args }), signal: AbortSignal.timeout(120000) });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    process.stdout.write(String(result.output ?? '') + '\n');
  } catch (error) { console.error(`tonk: ${error.message}`); process.exitCode = 1; }
}
