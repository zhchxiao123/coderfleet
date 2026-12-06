import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { newer, Updates } from '../dist/updates.js';
import { VERSION } from '../dist/version.js';
import { environment } from './helpers.mjs';
import { fakeClaude } from './fakes.mjs';

// The release list as GitHub answers it (recorded), with the version and the failures a test asks for.
const recorded = JSON.parse(readFileSync(new URL('./fixtures/latest-release.json', import.meta.url), 'utf8')).release;
async function releaseList() {
  const state = { tag: recorded.tag_name, status: 200, asked: 0, extra: {} };
  const server = createServer((request, response) => {
    state.asked += 1;
    response.writeHead(state.status, { 'Content-Type': 'application/json' });
    response.end(state.status === 200 ? JSON.stringify({ ...recorded, tag_name: state.tag, ...state.extra }) : '{"message":"rate limited"}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { state, url: 'http://127.0.0.1:' + server.address().port + '/latest', close: () => new Promise(resolve => server.close(resolve)) };
}
/** A version one step after this build's, at `part` (0 major, 1 minor, 2 patch). */
const after = (part, by = 1) => VERSION.split('.').map((value, index) => index === part ? Number(value) + by : index > part ? 0 : value).join('.');

test('a later version is told from an earlier one part by part, as numbers', () => {
  // The phone tells versions apart by the same cases (mobile/test/updates_test.dart).
  const { cases } = JSON.parse(readFileSync(new URL('../../mobile/test/fixtures/version_cases.json', import.meta.url), 'utf8'));
  assert.ok(cases.length > 10);
  for (const [candidate, current, later] of cases) assert.equal(newer(candidate, current), later, candidate + ' after ' + current);
});

test('the latest release is read from the list; one that cannot be read announces nothing and breaks nothing', async () => {
  const list = await releaseList();
  try {
    let enabled = true;
    const updates = new Updates('0.5.0', () => enabled, list.url);
    // Before anything was asked.
    assert.deepEqual(updates.view(), { current: '0.5.0', latest: '', available: false, page: '', assets: [], checkedAt: '', failed: false, enabled: true });
    await updates.check();
    let view = updates.view();
    assert.deepEqual([view.latest, view.available, view.page], ['0.5.1', true, 'https://github.com/zhchxiao123/coderfleet/releases/tag/app-v0.5.1']);
    assert.equal(view.assets.length, 11);
    assert.ok(view.assets.every(asset => asset.name && asset.url.startsWith('https://github.com/zhchxiao123/coderfleet/releases/download/app-v0.5.1/')));
    assert.match(view.checkedAt, /^\d{4}-\d\d-\d\dT/);
    // Two checks asked for together are one request.
    const before = list.state.asked;
    await Promise.all([updates.check(), updates.check()]);
    assert.equal(list.state.asked, before + 1);

    // The list fails (rate limit, no network): what was known stays, and nothing throws.
    const known = updates.view();
    assert.equal(known.failed, false);
    list.state.status = 403;
    await updates.check();
    // …and the answer says the last look failed, so that what it shows is not taken for fresh.
    assert.deepEqual(updates.view(), { ...known, failed: true });
    const unreachable = new Updates('0.5.0', () => true, 'http://127.0.0.1:9/none');
    await unreachable.check();
    assert.deepEqual([unreachable.view().latest, unreachable.view().failed], ['', true]);
    // A draft or a pre-release is not announced.
    list.state.status = 200;
    for (const extra of [{ draft: true }, { prerelease: true }, { tag_name: 'nightly' }]) {
      list.state.tag = 'app-v9.9.9'; list.state.extra = extra;
      await updates.check();
      assert.deepEqual([updates.view().latest, updates.view().failed], ['0.5.1', true], JSON.stringify(extra));
    }
    list.state.extra = {};
    // A look that gets an answer again clears it.
    list.state.tag = 'app-v0.5.1';
    await updates.check();
    assert.equal(updates.view().failed, false);

    // The same version, or an older one, is no update.
    for (const [tag, available] of [['app-v0.5.0', false], ['app-v0.4.9', false], ['app-v0.5.10', true]]) {
      list.state.tag = tag;
      await updates.check();
      assert.equal(updates.view().available, available, tag);
    }

    // Switched off: nothing is asked, and what was learned says nothing.
    enabled = false;
    const asked = list.state.asked;
    await updates.check();
    assert.equal(list.state.asked, asked);
    assert.deepEqual(updates.view(), { current: '0.5.0', latest: '', available: false, page: '', assets: [], checkedAt: '', failed: false, enabled: false });
    // And `off` as the list itself (what every other test runs with) asks nothing either.
    const off = new Updates('0.5.0', () => true, 'off');
    await off.check();
    off.start();
    assert.deepEqual([off.view().latest, off.view().failed], ['', false]);
    // Under the test runner nothing asks the real list even where no test names one (a backend started by another test).
    const saved = process.env.CODERFLEET_RELEASES_URL;
    delete process.env.CODERFLEET_RELEASES_URL;
    try {
      assert.ok(process.env.NODE_TEST_CONTEXT, 'node --test marks its test files');
      const unnamed = new Updates('0.0.1', () => true);
      await unnamed.check();
      assert.deepEqual([unnamed.view().latest, unnamed.view().failed], ['', false]);
    } finally { if (saved !== undefined) process.env.CODERFLEET_RELEASES_URL = saved; }
  } finally { await list.close(); }
});

test('检查新版本 through the backend: the computer asks, the phone reads, the setting switches it off', { timeout: 120_000 }, async () => {
  const list = await releaseList();
  list.state.tag = 'app-v' + after(2);
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\n', projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\n`,
    containers: { 'claude-app': 'running' }, bins: { claude: fakeClaude }, releases: list.url,
  });
  try {
    // On by default; nothing known until the first check (which waits a little after the start).
    assert.equal((await env.get('settings')).body.UPDATE_CHECK, 'on');
    assert.deepEqual((await env.get('updates')).body, { current: VERSION, latest: '', available: false, page: '', assets: [], checkedAt: '', failed: false, enabled: true });
    const checked = (await env.post('updates/check')).body;
    assert.deepEqual([checked.current, checked.latest, checked.available, checked.enabled], [VERSION, after(2), true, true]);
    assert.deepEqual((await env.get('updates')).body, checked);

    // A paired phone reads the same answer; asking the list again is the computer's.
    await env.put('mobile', { addresses: [{ url: 'https://cf.example.com/' }] });
    const phone = new URL((await env.post('devices', { name: 'iPhone', backendName: '本机' })).body.link).searchParams.get('token');
    assert.deepEqual((await env.as(phone, 'GET', 'updates')).body, checked);
    assert.equal((await env.as(phone, 'POST', 'updates/check')).status, 403);

    // This build is the latest: nothing to announce.
    list.state.tag = 'app-v' + VERSION;
    assert.equal((await env.post('updates/check')).body.available, false);

    // Switched off in the settings: nothing is asked any more and nothing is said; on again, it asks.
    list.state.tag = 'app-v' + after(1);
    assert.equal((await env.put('settings', { UPDATE_CHECK: 'off' })).body.UPDATE_CHECK, 'off');
    const asked = list.state.asked;
    assert.deepEqual((await env.post('updates/check')).body, { current: VERSION, latest: '', available: false, page: '', assets: [], checkedAt: '', failed: false, enabled: false });
    assert.equal(list.state.asked, asked);
    await env.put('settings', { UPDATE_CHECK: 'on' });
    assert.deepEqual([(await env.post('updates/check')).body.latest, list.state.asked], [after(1), asked + 1]);

    // What both Apps get, with a newer version out, with none, and switched off: the desktop's and the phone's tests
    // draw these very answers (UPDATES_FIXTURE=1 writes them again after a change to what the backend sends).
    if (process.env.UPDATES_FIXTURE) {
      // The versions are fixed in the file, so that it does not change with every release.
      const fixed = view => JSON.parse(JSON.stringify(view).replaceAll(after(2), '0.5.2').replaceAll(VERSION, '0.5.1').replace(/"checkedAt":"[^"]+"/, '"checkedAt":"2026-12-05T15:30:00.000Z"'));
      list.state.tag = 'app-v' + after(2);
      const available = (await env.post('updates/check')).body;
      list.state.tag = 'app-v' + VERSION;
      const latest = (await env.post('updates/check')).body;
      await env.put('settings', { UPDATE_CHECK: 'off' });
      const off = (await env.get('updates')).body;
      await env.put('settings', { UPDATE_CHECK: 'on' });
      writeFileSync(new URL('../../mobile/test/fixtures/updates.json', import.meta.url), JSON.stringify({ available: fixed(available), latest: fixed(latest), off: fixed(off) }, null, 1) + '\n');
    }
  } finally { await env.close(); await list.close(); }
});
