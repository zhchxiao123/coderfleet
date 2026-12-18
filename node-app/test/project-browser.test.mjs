import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { environment } from './helpers.mjs';
import { deviceAllowed } from '../dist/server.js';

const project = {
  accounts: 'NAME=work  TYPE=codex  PROXY=off\n',
  projects: path => 'NAME=app  ACCOUNT=work  PATH=' + path + '\n',
  containers: { 'codex-app': 'running' },
};
const open = 'projects/app/browser';

test('only running project containers with the right network can open a browser', async () => {
  for (const [method, path] of [['POST', open], ['GET', 'browsers/id'], ['POST', 'browsers/id'], ['DELETE', 'browsers/id']]) {
    assert.equal(deviceAllowed(method, path), false);
  }
  const env = await environment({
    ...project, accounts: 'NAME=work  TYPE=codex  PROXY=relay\n', network: 'direct',
    projects: path => project.projects(path) + 'NAME=stopped  ACCOUNT=work  PATH=' + path + '\n',
  });
  try {
    assert.equal((await env.post('projects/unknown/browser')).status, 404);
    assert.equal((await env.post('projects/stopped/browser')).status, 400);
    const result = await env.post(open);
    assert.equal(result.status, 400);
    assert.match(result.body.error, /relay/);
  } finally { await env.close(); }
});

test('a project without the graphical browser gets an installation hint', async () => {
  const env = await environment({ ...project, bins: { python3: '#!/bin/sh\nexit 1\n' } });
  try {
    const result = await env.post(open);
    assert.equal(result.status, 400);
    assert.match(result.body.error, /tigervnc/);
  } finally { await env.close(); }
});

test('the browser channel preserves binary data, replaying only the last unacknowledged read', async () => {
  const env = await environment({ ...project, bins: { python3: '#!/bin/sh\nprintf "RFB 003.008\\n"\ncat\n' } });
  try {
    const start = await env.post(open);
    assert.equal(start.status, 200);
    const path = 'browsers/' + start.body.id;
    const read = offset => env.get(path + '?offset=' + offset);
    const hello = (await read(0)).body;
    assert.equal(Buffer.from(hello.data, 'base64').toString(), 'RFB 003.008\n');
    assert.deepEqual((await read(0)).body, hello);
    assert.equal((await read(99)).status, 400);
    assert.equal((await env.post(path, { data: 'not base64' })).status, 400);
    const data = Buffer.from([0, 255, 128, 10, 0]).toString('base64');
    assert.equal((await env.post(path, { data })).status, 200);
    assert.deepEqual((await read(12)).body, { data, offset: 17 });
    assert.equal((await env.del(path)).status, 200);
    assert.equal((await read(17)).status, 400);
  } finally { await env.close(); }
});
