import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deviceAllowed } from '../dist/server.js';
import { environment, until } from './helpers.mjs';

const operation = (env, id) => until(() => env.get('operations/' + id), value => value.body.status !== 'running', 'operation ' + id);
const pulls = (env, image) => readFileSync(join(env.root, 'docker.log'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
  .filter(call => call[0] === 'pull' && call.at(-1) === image).length;

test('the relay image (gost) is downloaded once, ahead of time or by the first start, with one progress', async () => {
  const env = await environment();
  try {
    assert.equal((await env.post('workspace/init')).status, 200);
    assert.equal((await env.post('accounts', { name: 'claude-a', type: 'claude' })).status, 201);
    process.env.FAKE_MISSING_IMAGES = 'gogost/gost:3';

    // Not downloaded yet: what is needed, on which machine, no download so far.
    let state = (await env.get('relay/image')).body;
    assert.deepEqual(state, { image: 'gogost/gost:3', host: hostname(), docker: '27.0.0', exists: false });

    // A download started by hand; asking again returns it; the workspace image is not held up by it.
    process.env.FAKE_PULL_MS = '1500';
    const pull = (await env.post('relay/image/pull')).body;
    assert.deepEqual([pull.kind, pull.target, pull.status], ['relay-pull', 'gogost/gost:3', 'running']);
    assert.equal((await env.post('relay/image/pull')).body.id, pull.id);
    const shared = (await env.post('image/pull')).body;
    assert.equal(shared.kind, 'pull');

    // The first start while it downloads waits for the same download instead of pulling again.
    const created = await env.post('projects', { name: 'app', account: 'claude-a', path: env.project });
    assert.equal(created.status, 201);
    state = (await until(() => env.get('relay/image'), value => value.body.operation?.step, 'relay layers')).body;
    assert.deepEqual([state.operation.id, state.operation.status, state.operation.step], [pull.id, 'running', { current: 2, total: 3 }]);
    const started = (await operation(env, created.body.operation.id)).body;
    assert.equal(started.status, 'succeeded', started.output);
    assert.match(started.output, /先下载 Goost 镜像 gogost\/gost:3/);
    assert.equal(pulls(env, 'gogost/gost:3'), 1);
    await operation(env, shared.id);
    delete process.env.FAKE_PULL_MS;

    state = (await env.get('relay/image')).body;
    assert.deepEqual([state.exists, state.id, state.digest, state.created, state.operation.status], [true, 'sha256:1111', 'sha256:2222', '2026-11-30T08:00:00Z', 'succeeded']);
    // Present: a restart does not download it again.
    assert.equal((await operation(env, (await env.post('projects/app/restart')).body.id)).body.status, 'succeeded');
    assert.equal(pulls(env, 'gogost/gost:3'), 1);

    // Another relay image (RELAY_IMAGE in config.conf) that cannot be downloaded: the start fails and says why; retrying works.
    appendFileSync(join(env.workspace, 'config.conf'), '\nRELAY_IMAGE=mirror.example/gost:9\n');
    Object.assign(process.env, { FAKE_MISSING_IMAGES: 'mirror.example/gost:9', FAKE_PULL_MISSING: '9' });
    const failed = (await operation(env, (await env.post('projects/app/restart')).body.id)).body;
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /Goost 镜像 mirror\.example\/gost:9 没有下载成功/);
    state = (await env.get('relay/image')).body;
    assert.deepEqual([state.image, state.exists, state.operation.status], ['mirror.example/gost:9', false, 'failed']);
    assert.equal(state.operation.error, 'manifest unknown');
    assert.match(failed.error, /没有下载成功：manifest unknown/);
    delete process.env.FAKE_PULL_MISSING;
    assert.equal((await operation(env, (await env.post('relay/image/pull')).body.id)).body.status, 'succeeded');
    assert.equal((await env.get('relay/image')).body.exists, true);

    // A project that does not go through the relay never downloads it, even with the relay's image gone.
    process.env.FAKE_MISSING_IMAGES = 'mirror.example/gost:9';
    writeFileSync(join(env.root, 'pulled.json'), '[]');
    assert.equal((await env.post('accounts', { name: 'direct', type: 'claude', proxy: 'off' })).status, 201);
    const solo = mkdtempSync(join(tmpdir(), 'cf-solo-'));
    const direct = await env.post('projects', { name: 'solo', account: 'direct', path: solo });
    assert.equal(direct.status, 201, JSON.stringify(direct.body));
    assert.equal((await operation(env, direct.body.operation.id)).body.status, 'succeeded');
    assert.equal(pulls(env, 'mirror.example/gost:9'), 2, 'the failed download and the retry above');
    // …while a relay project's start does.
    assert.equal((await operation(env, (await env.post('projects/app/restart')).body.id)).body.status, 'succeeded');
    assert.equal(pulls(env, 'mirror.example/gost:9'), 3);

    // Docker not answering: nothing is known about the image, and nothing is claimed.
    process.env.FAKE_DOCKER_DOWN = '1';
    state = (await env.get('relay/image')).body;
    assert.deepEqual([state.docker, state.exists, state.id], ['', false, undefined]);
  } finally {
    for (const key of ['FAKE_MISSING_IMAGES', 'FAKE_PULL_MS', 'FAKE_PULL_MISSING', 'FAKE_DOCKER_DOWN']) delete process.env[key];
    await env.close();
  }
});

test('a phone cannot see or download the relay image; it is managed on the computer', () => {
  assert.equal(deviceAllowed('GET', 'relay/image'), false);
  assert.equal(deviceAllowed('POST', 'relay/image/pull'), false);
  // Another computer's App (full access) manages it as this one does.
  assert.equal(deviceAllowed('GET', 'relay/image', 'full'), true);
  assert.equal(deviceAllowed('POST', 'relay/image/pull', 'full'), true);
});

test('cancelling a shared relay download stops the dependent start before compose up', async () => {
  const env = await environment();
  try {
    await env.post('workspace/init');
    await env.post('accounts', { name: 'claude-a', type: 'claude' });
    process.env.FAKE_MISSING_IMAGES = 'gogost/gost:3';
    process.env.FAKE_PULL_MS = '30000';
    const start = (await env.post('projects', { name: 'app', account: 'claude-a', path: env.project })).body.operation;
    const relay = (await until(() => env.get('relay/image'), value => value.body.operation?.step, 'relay download')).body.operation;
    await env.post('operations/' + relay.id + '/cancel');
    const result = (await operation(env, start.id)).body;
    assert.equal(result.status, 'failed');
    assert.match(result.error, /取消/);
    assert.doesNotMatch(result.output, /docker compose .*up/);
    assert.equal(pulls(env, 'gogost/gost:3'), 1);
  } finally {
    delete process.env.FAKE_PULL_MS;
    delete process.env.FAKE_MISSING_IMAGES;
    await env.close();
  }
});
