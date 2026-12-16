import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { environment, until } from './helpers.mjs';

test('a detached test task survives service restart and its final process is reaped', {skip: process.platform !== 'linux'}, async () => {
  const env = await environment({containers:{'codex-demo':'running'}});
  try {
    await promisify(execFile)(join(env.bin, 'docker'), ['exec','-d','codex-demo','bash','-c',
      'echo $$ > detached.pid; for i in {1..100}; do [ -f release ] && break; sleep 0.05; done; echo ok > done.tmp; mv done.tmp done']);
    const file = name => join(env.project,name);
    await until(() => existsSync(file('detached.pid')), Boolean, 'launch');
    const pid = Number(readFileSync(file('detached.pid'),'utf8'));
    await env.restart();
    writeFileSync(file('release'),'');
    await until(() => existsSync(file('done')), Boolean, 'exit');
    await until(() => !existsSync('/proc/'+pid), Boolean, 'shell exit reaped', 15);
  } finally { await env.close(); }
});

test('fixture shutdown also ends a worker in a separate session', {skip:process.platform!=='linux'}, async ()=>{
  const env=await environment({containers:{'codex-demo':'running'}});
  let pid;
  try {
    await promisify(execFile)(join(env.bin,'docker'), ['exec','-d','codex-demo','bash','-c',
      "setsid -w bash -c 'echo $$ > worker.pid; exec sleep 15'; echo done"]);
    const file=join(env.project,'worker.pid');
    await until(()=>existsSync(file),Boolean,'worker started');
    pid=Number(readFileSync(file,'utf8'));
  } finally { await env.close(); }
  assert.equal(existsSync('/proc/'+pid),false);
});
