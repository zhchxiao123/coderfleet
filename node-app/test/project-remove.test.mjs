import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { environment, until } from './helpers.mjs';

const finished = async (env, response) => {
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return until(() => env.get('operations/' + response.body.id).then(value => value.body), value => value.status !== 'running', 'operation');
};
const conf = env => readFileSync(join(env.workspace, 'projects.conf'), 'utf8');

test('a project whose account runs without a container can be deleted, and Docker is not asked', async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\nNAME=pi-local TYPE=pi RUNTIME=local\n',
    projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\nNAME=here ACCOUNT=pi-local PATH=${project} ACTIVE=off\n`,
    // Docker being away must not stop it: such a project has no container to remove.
    bins: { docker: '#!/bin/sh\necho "docker is not running" >&2\nexit 1\n' },
  });
  try {
    assert.equal((await finished(env, await env.del('projects/here'))).status, 'succeeded');
    assert.doesNotMatch(conf(env), /NAME=here/);
    assert.match(conf(env), /NAME=app/);
  } finally { await env.close(); }
});

test('a removed project leaves its env, Dockerfile and IDE data aside, so a new one of the same name starts clean', async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\n',
    projects: project => `NAME=api ACCOUNT=claude-a PATH=${project}\n`,
  });
  try {
    mkdirSync(join(env.workspace, 'projects', 'api'), { recursive: true });
    writeFileSync(join(env.workspace, 'projects', 'api', 'env'), 'GITHUB_TOKEN=old-repo-token\n');
    mkdirSync(join(env.workspace, 'ide-data', 'api'), { recursive: true });
    const operation = await finished(env, await env.del('projects/api'));
    assert.equal(operation.status, 'succeeded');
    assert.equal(existsSync(join(env.workspace, 'projects', 'api')), false);
    assert.equal(existsSync(join(env.workspace, 'ide-data', 'api')), false);
    const [kept] = readdirSync(join(env.workspace, 'removed'));
    assert.match(kept, /^api-/);
    assert.equal(readFileSync(join(env.workspace, 'removed', kept, 'projects', 'env'), 'utf8'), 'GITHUB_TOKEN=old-repo-token\n');
    assert.equal((await env.post('projects', { name: 'api', accounts: ['claude-a'], path: env.project, start: false })).status, 201);
    assert.deepEqual((await env.get('projects/api/env')).body.vars, {});
  } finally { await env.close(); }
});

test('another project\'s broken settings do not turn a finished removal into a failure', async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\nNAME=codex-b TYPE=codex\n',
    projects: project => `NAME=gone ACCOUNT=claude-a PATH=${project}\nNAME=broken ACCOUNT=codex-b PATH=${project} EXTRA_MOUNTS=/no/such/dir:/data\n`,
  });
  try {
    const operation = await finished(env, await env.del('projects/gone'));
    assert.equal(operation.status, 'succeeded', operation.error);
    assert.doesNotMatch(conf(env), /NAME=gone/);
  } finally { await env.close(); }
});

test('a disabled project that still runs can be stopped, alone or with all the others, but not restarted', async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\nNAME=codex-b TYPE=codex\n',
    projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\nNAME=old ACCOUNT=codex-b PATH=${project}\nNAME=older ACCOUNT=claude-a PATH=${project}\n`,
  });
  const state = () => JSON.parse(readFileSync(join(env.root, 'containers.json'), 'utf8'));
  try {
    assert.equal((await finished(env, await env.post('containers/start'))).status, 'succeeded');
    assert.equal(state()['codex-old'], 'running');
    // Disabled while running; starting another project writes docker-compose.yml without it.
    await env.post('projects/old/disable');
    await env.post('projects/older/disable');
    assert.equal((await finished(env, await env.post('projects/app/restart'))).status, 'succeeded');
    assert.doesNotMatch(readFileSync(join(env.workspace, 'docker-compose.yml'), 'utf8'), /codex-project-old/);
    assert.match((await env.post('projects/old/restart')).body.error, /已停用/);
    assert.equal((await finished(env, await env.post('projects/old/stop'))).status, 'succeeded');
    assert.equal(state()['codex-old'], 'exited');
    assert.equal((await finished(env, await env.post('containers/stop'))).status, 'succeeded');
    assert.equal(state()['claude-older'], 'exited');
    assert.equal(state()['claude-app'], 'exited');
  } finally { await env.close(); }
});

test('a project path with a space, or a name that differs only in case, is refused before anything is written', async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\n',
    projects: project => `NAME=App ACCOUNT=claude-a PATH=${project}\n`,
  });
  try {
    const spaced = join(env.root, 'My Project HELPER_ACCESS=command');
    mkdirSync(spaced);
    const before = conf(env);
    assert.match((await env.post('projects', { name: 'spaced', accounts: ['claude-a'], path: spaced, start: false })).body.error, /空格/);
    assert.match((await env.post('projects', { name: 'app', accounts: ['claude-a'], path: env.project, start: false })).body.error, /已存在/);
    assert.equal(conf(env), before);
  } finally { await env.close(); }
});
