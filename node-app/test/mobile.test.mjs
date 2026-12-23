import { twoPagePdf } from './pdf-fixture.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deviceAllowed } from '../dist/server.js';
import { Devices } from '../dist/devices.js';
import { connectLink, interfaceAddresses, linkedUrls, pairingLink, parseConnectLink, phoneUrl, privateHost } from '../dist/mobile.js';
import { environment, until } from './helpers.mjs';
import { fakeClaude } from './fakes.mjs';

test('a paired phone gets a chat-only token that can be revoked', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\n', projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\n`,
    containers: { 'claude-app': 'running' }, bins: { claude: fakeClaude },
  });
  try {
    // No address yet: pairing explains what to set up.
    assert.equal((await env.post('devices', { name: 'iPhone' })).status, 409);
    const saved = await env.put('mobile', { addresses: [{ url: 'https://cf.example.com/' }, { url: 'http://10.147.17.5:8877' }] });
    assert.deepEqual(saved.body.extra.map(item => [item.url, item.kind]), [['https://cf.example.com', 'public'], ['http://10.147.17.5:8877', 'mesh']]);
    assert.equal((await env.put('mobile', { addresses: [{ url: 'http://cf.example.com' }] })).status, 400, 'public http is refused');

    const paired = (await env.post('devices', { name: 'iPhone', backendName: '本机' })).body;
    const link = new URL(paired.link);
    assert.equal(link.protocol, 'coderfleet:');
    assert.deepEqual(link.searchParams.getAll('url'), ['https://cf.example.com', 'http://10.147.17.5:8877']);
    const phone = link.searchParams.get('token');
    assert.match(phone, /^cfd_/);

    // The phone can chat...
    assert.equal((await env.as(phone, 'GET', 'device')).body.name, 'iPhone');
    const conversation = (await env.as(phone, 'POST', 'conversations', { projectId: 'app' })).body.id;
    assert.equal((await env.as(phone, 'POST', 'conversations/' + conversation + '/turns', { prompt: 'hello' })).status, 200);
    await until(async () => (await env.as(phone, 'GET', 'conversations/' + conversation + '/turns')).body.at(-1), turn => turn?.status === 'done', 'phone turn');
    // A file the answer offers (a CF_SEND marker outside code) can be saved on the phone; no other project file can.
    mkdirSync(join(env.project, 'out'));
    writeFileSync(join(env.project, 'out', 'report.txt'), 'done');
    writeFileSync(join(env.project, 'notes.txt'), 'private');
    writeFileSync(join(env.project, 'out', 'clip.mp4'), '0123456789');
    writeFileSync(join(env.project, 'private.mp4'), 'private');
    writeFileSync(join(env.project, 'out', 'report.pdf'), twoPagePdf());
    writeFileSync(join(env.project, 'private.pdf'), twoPagePdf());
    await env.as(phone, 'POST', 'conversations/' + conversation + '/turns', { prompt: 'file <!-- CF_SEND: ./out/report.txt --> <!-- CF_SEND: out/clip.mp4 --> <!-- CF_SEND: out/report.pdf --> not `<!-- CF_SEND: notes.txt -->`' });
    const sent = await until(async () => (await env.as(phone, 'GET', 'conversations/' + conversation + '/turns')).body.at(-1), turn => turn?.status === 'done' && turn.answer.includes('CF_SEND'), 'turn with a file');
    const pdf = 'turns/' + sent.id + '/files?preview=1&page=2&path=';
    const page = (await env.as(phone, 'GET', pdf + 'out%2Freport.pdf')).body;
    assert.deepEqual([page.kind, page.page, page.pages], ['pdf', 2, 2]);
    assert.equal((await env.as(phone, 'GET', pdf + 'private.pdf')).status, 404);
    assert.equal((await env.as(phone, 'GET', 'projects/app/files/preview?path=private.pdf&page=2')).status, 403);
    const file = (await env.as(phone, 'GET', 'turns/' + sent.id + '/files?path=' + encodeURIComponent('out/report.txt'))).body;
    assert.deepEqual([file.name, Buffer.from(file.data, 'base64').toString()], ['report.txt', 'done']);
    assert.equal((await env.as(phone, 'GET', 'turns/' + sent.id + '/files?path=' + encodeURIComponent('/workspace/out/report.txt'))).status, 200);
    assert.equal((await env.as(phone, 'GET', 'turns/' + sent.id + '/files?path=notes.txt')).status, 404, 'a marker quoted in code offers nothing');
    // ...and shown before it is saved, as the App's file panel shows it; still only what the answer offered.
    const shown = (await env.as(phone, 'GET', 'turns/' + sent.id + '/files?preview=1&path=' + encodeURIComponent('out/report.txt'))).body;
    assert.deepEqual([shown.kind, shown.content, shown.truncated], ['text', 'done', false]);
    assert.equal((await env.as(phone, 'GET', 'turns/' + sent.id + '/files?preview=1&path=notes.txt')).status, 404);
    assert.equal((await env.as(phone, 'GET', 'turns/' + sent.id + '/files?path=')).status, 404);
    assert.equal((await env.as(phone, 'GET', 'projects/app/files/raw?path=notes.txt')).status, 403);
    // Seeking is authorized again for each range. A video elsewhere in the project is still out of reach.
    const stream = path => fetch('http://127.0.0.1:' + env.port + '/v1/turns/' + sent.id + '/files?preview=video&path=' + encodeURIComponent(path),
      { headers: { Authorization: 'Bearer ' + phone, Range: 'bytes=4-6' } });
    assert.equal((await stream('private.mp4')).status, 404);
    const video = await stream('out/clip.mp4');
    assert.equal(video.status, 206);
    assert.equal(await video.text(), '456');
    // ...but not manage the computer.
    for (const [method, path] of [['GET', 'accounts'], ['GET', 'settings'], ['POST', 'projects/app/terminal'], ['GET', 'mobile'], ['POST', 'devices'], ['DELETE', 'projects/app'], ['POST', 'containers/stop']]) {
      assert.equal((await env.as(phone, method, path, {})).status, 403, method + ' ' + path);
    }
    // ...nor touch a terminal the computer opened: read it, type into it, resize it or end it.
    const shell = (await env.post('projects/app/terminal', { cols: 80, rows: 24 })).body.terminalId;
    for (const [method, path] of [['GET', 'terminals/' + shell], ['POST', 'terminals/' + shell + '/input'], ['POST', 'terminals/' + shell + '/resize'], ['DELETE', 'terminals/' + shell]]) {
      assert.equal((await env.as(phone, method, path, { cols: 100, rows: 30, data: '' })).status, 403, method + ' ' + path);
    }
    assert.equal((await env.get('terminals/' + shell)).body.exited, false, 'the phone ended nothing');
    assert.equal((await env.delete('terminals/' + shell)).status, 200);
    // DELETE starts a hangup. The fake docker executable must still exist when it runs.
    await until(async () => (await env.get('terminals/' + shell + '?wait=300')).body, chunk => chunk.exited, 'terminal exit');
    // The desktop sees when and from where it was used, and revokes it.
    const listed = (await env.get('mobile')).body.devices;
    assert.equal(listed[0].name, 'iPhone');
    assert.ok(listed[0].lastUsedAt);
    assert.equal((await env.delete('devices/' + listed[0].id)).status, 200);
    assert.equal((await env.as(phone, 'GET', 'conversations')).status, 401);
  } finally { await env.close(); }
});

test('another computer joins with a one-time link and can do everything but manage devices', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\n', projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\n`,
    containers: { 'claude-app': 'running' }, bins: { claude: fakeClaude },
  });
  const pair = code => env.as(code, 'POST', 'pair');
  try {
    await env.put('mobile', { addresses: [{ url: 'https://cf.example.com' }] });
    assert.equal((await env.post('devices', { name: 'x', access: 'root' })).status, 400);
    const invited = (await env.post('devices', { name: '笔记本', access: 'full', backendName: '台式机' })).body;
    const link = parseConnectLink(invited.link);
    assert.deepEqual([link.name, link.urls], ['台式机', ['https://cf.example.com']]);
    assert.match(link.code, /^cfp_/);
    assert.ok(!invited.link.includes('cfd_'), 'the link carries no lasting token');
    // Nothing is paired until the link is used; the code itself opens nothing.
    assert.deepEqual((await env.get('mobile')).body.devices, []);
    assert.equal((await env.as(link.code, 'GET', 'conversations')).status, 401);
    assert.equal((await pair('cfp_wrong')).status, 401);

    const joined = await pair(link.code);
    assert.equal(joined.status, 201);
    const { token, device } = joined.body;
    assert.match(token, /^cfd_/);
    assert.deepEqual([device.id, device.name, device.access], [invited.deviceId, '笔记本', 'full']);
    assert.equal((await pair(link.code)).status, 401, 'a link works once');

    // As at the computer itself: accounts, settings, containers, terminals' routes, conversations...
    for (const path of ['accounts', 'settings', 'projects', 'conversations', 'overview']) {
      assert.equal((await env.as(token, 'GET', path)).status, 200, 'GET ' + path);
    }
    assert.equal((await env.as(token, 'GET', 'device')).body.access, 'full');
    assert.equal((await env.as(token, 'POST', 'conversations', { projectId: 'app' })).status, 201);
    // The project's terminal, as the panel of that computer's App uses it: open, read, type, resize, end.
    const far = (await env.as(token, 'POST', 'projects/app/terminal', { cols: 80, rows: 24 })).body.terminalId;
    assert.equal((await env.as(token, 'GET', 'terminals/' + far)).status, 200);
    assert.equal((await env.as(token, 'POST', 'terminals/' + far + '/input', { data: '' })).status, 200);
    assert.deepEqual((await env.as(token, 'POST', 'terminals/' + far + '/resize', { cols: 100, rows: 30 })).body, { cols: 100, rows: 30 });
    assert.equal((await env.as(token, 'DELETE', 'terminals/' + far)).status, 200);
    await until(async () => (await env.get('terminals/' + far + '?wait=300')).body, chunk => chunk.exited, 'terminal exit');
    // ...except adding and revoking devices, which stays on that computer.
    for (const [method, path] of [['GET', 'mobile'], ['PUT', 'mobile'], ['POST', 'devices'], ['DELETE', 'devices/' + device.id]]) {
      assert.equal((await env.as(token, method, path, {})).status, 403, method + ' ' + path);
    }
    const listed = (await env.get('mobile')).body.devices;
    assert.deepEqual(listed.map(item => [item.name, item.access]), [['笔记本', 'full']]);
    assert.equal((await env.delete('devices/' + device.id)).status, 200);
    assert.equal((await env.as(token, 'GET', 'accounts')).status, 401);
  } finally { await env.close(); }
});

test('a link for another computer expires, and a phone stays chat-only', async t => {
  const root = mkdtempSync(join(tmpdir(), 'coderfleet-devices-'));
  try {
    const devices = new Devices(root);
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const invite = devices.invite('旧链接');
    t.mock.timers.tick(10 * 60_000 + 1);
    assert.equal(devices.redeem(invite.code), undefined);
    assert.equal(devices.redeem(devices.invite('').code).device.name, '另一台电脑');
    assert.equal(devices.create('iPhone').device.access, 'chat');
    assert.deepEqual(devices.list().map(item => item.access), ['full', 'chat']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('connect links: only CoderFleet\'s own, with addresses a phone could use', () => {
  const link = connectLink('台式机', 'cfp_abc', [{ url: 'http://192.168.1.8:8877', kind: 'lan', label: '' }, { url: 'https://cf.example.com', kind: 'public', label: '' }]);
  assert.deepEqual(parseConnectLink(' ' + link + '\n'), { name: '台式机', code: 'cfp_abc', urls: ['http://192.168.1.8:8877', 'https://cf.example.com'] });
  assert.throws(() => parseConnectLink('coderfleet://connect?v=1&code=cfp_abc&url=http://cf.example.com'), /https/);
  assert.throws(() => parseConnectLink('coderfleet://connect?v=1&code=cfp_abc'), /连接链接/);
  assert.throws(() => parseConnectLink('https://cf.example.com'), /连接链接/);
  assert.throws(() => parseConnectLink(pairingLink('本机', 'cfd_x', [{ url: 'https://cf.example.com', kind: 'public', label: '' }])), /手机/);
});

test('repeated wrong tokens are slowed down; the right token still works', async () => {
  const env = await environment();
  try {
    const statuses = [];
    for (let index = 0; index < 6; index += 1) statuses.push((await env.as('cfd_wrong', 'GET', 'health')).status);
    assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429]);
    assert.equal((await env.get('health')).status, 200, 'the owner is never locked out');
    assert.equal((await env.as('cfd_wrong', 'GET', 'health')).status, 401, 'a valid request clears the address');
  } finally { await env.close(); }
});

test('change feeds answer at once on a change and wait otherwise', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\n', projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\n`,
    containers: { 'claude-app': 'running' }, bins: { claude: fakeClaude },
  });
  try {
    const list = (await env.get('conversations/changes')).body;
    assert.deepEqual(list.conversations, []);
    let started = Date.now();
    assert.equal((await env.get('conversations/changes?since=' + list.etag + '&wait=600')).body.unchanged, true);
    assert.ok(Date.now() - started >= 500, 'an unchanged list waits');

    const conversation = (await env.post('conversations', { projectId: 'app' })).body.id;
    const listed = (await env.get('conversations/changes?since=' + list.etag + '&wait=5000')).body;
    assert.deepEqual(listed.conversations.map(item => item.id), [conversation]);

    let feed = (await env.get('conversations/' + conversation + '/changes')).body;
    assert.deepEqual([feed.full, feed.turns, feed.order], [true, [], []]);
    await env.post('conversations/' + conversation + '/turns', { prompt: 'first' });
    await until(async () => (await env.get('conversations/' + conversation + '/turns')).body.at(-1), turn => turn?.status === 'done', 'first turn');
    feed = (await env.get('conversations/' + conversation + '/changes?since=' + feed.etag + '&wait=5000')).body;
    assert.equal(feed.full, false);
    assert.equal(feed.order.length, 1);
    const firstId = feed.order[0];
    // Wait for the record to settle, then only the new turn comes back.
    const settled = (await env.get('conversations/' + conversation + '/changes?since=' + feed.etag + '&wait=1500')).body;
    const since = settled.unchanged ? feed.etag : settled.etag;
    await env.post('conversations/' + conversation + '/turns', { prompt: 'second' });
    const next = (await env.get('conversations/' + conversation + '/changes?since=' + since + '&wait=5000')).body;
    assert.equal(next.order.length, 2);
    assert.ok(next.turns.every(turn => turn.id !== firstId), 'the unchanged first turn is not sent again');
    started = Date.now();
    const unknown = (await env.get('conversations/' + conversation + '/changes?since=unknown&wait=5000')).body;
    assert.equal(unknown.full, true, 'an unknown etag gets everything');
    assert.ok(Date.now() - started < 2000);
  } finally { await env.close(); }
});

test('the change feed tells the Apps, on its own clock, which turn is newest, when it ended and since when one waits', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\n', projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\n`,
    containers: { 'claude-app': 'running' }, bins: { claude: fakeClaude },
  });
  try {
    const conversation = (await env.post('conversations', { projectId: 'app' })).body.id;
    const fresh = (await env.get('conversations/changes?limit=30')).body;
    assert.ok(Number.isFinite(Date.parse(fresh.now)), 'the answer says the time it was made');
    assert.deepEqual(['turnId', 'endedAt', 'waitingSince', 'waitingId'].map(key => fresh.conversations[0][key]), ['', '', '', ''], 'no turn yet');
    await env.post('conversations/' + conversation + '/turns', { prompt: 'first' });
    const turn = await until(async () => (await env.get('conversations/' + conversation + '/turns')).body.at(-1), item => item?.status === 'done', 'first turn');
    const ended = await until(async () => (await env.get('conversations/changes?limit=30')).body, value => value.conversations[0].endedAt !== '', 'ended');
    assert.deepEqual([ended.conversations[0].turnId, ended.conversations[0].endedAt, ended.conversations[0].waitingSince], [turn.id, turn.finishedAt, '']);
    assert.ok(ended.now >= turn.finishedAt);
    // `now` is not part of what changed: an unchanged list still waits.
    assert.equal((await env.get('conversations/changes?limit=30&since=' + ended.etag + '&wait=600')).body.unchanged, true);
    // A second turn: a new newest turn, not ended while it runs.
    await env.post('conversations/' + conversation + '/turns', { prompt: 'second' });
    const second = await until(async () => (await env.get('conversations/' + conversation + '/turns')).body.at(-1), item => item?.status === 'done', 'second turn');
    const again = await until(async () => (await env.get('conversations/changes?limit=30')).body, value => value.conversations[0].turnId === second.id && value.conversations[0].endedAt !== '', 'second ended');
    assert.equal(again.conversations[0].endedAt, second.finishedAt);
  } finally { await env.close(); }
});

test('a phone asks for a page of conversations and the latest turns, then for more', { timeout: 120_000 }, async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\n', projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\n`,
    containers: { 'claude-app': 'running' }, bins: { claude: fakeClaude },
  });
  try {
    const ids = [];
    for (const name of ['alpha', 'beta', 'gamma']) ids.push((await env.post('conversations', { projectId: 'app', name })).body.id);
    const everything = (await env.get('conversations/changes')).body;
    assert.equal(everything.conversations.length, 3);
    assert.equal(everything.total, undefined, 'without a limit the answer is what it always was');

    const page = (await env.get('conversations/changes?limit=2')).body;
    assert.deepEqual([page.conversations.length, page.total], [2, 3]);
    assert.deepEqual(page.conversations.map(item => item.id), everything.conversations.slice(0, 2).map(item => item.id));
    const found = (await env.get('conversations/changes?limit=2&q=GAM')).body;
    assert.deepEqual([found.conversations.map(item => item.name), found.total], [['gamma'], 1]);
    // An unchanged page waits; a conversation that becomes active moves into it.
    assert.equal((await env.get('conversations/changes?limit=2&since=' + page.etag + '&wait=600')).body.unchanged, true);
    await env.put('conversations/' + everything.conversations[2].id, { name: 'renamed' });
    const moved = (await env.get('conversations/changes?limit=2&since=' + page.etag + '&wait=5000')).body;
    assert.deepEqual([moved.conversations[0].name, moved.conversations.length, moved.total], ['renamed', 2, 3]);

    const conversation = ids[0];
    for (const prompt of ['one', 'two', 'three']) {
      await env.post('conversations/' + conversation + '/turns', { prompt });
      await until(async () => (await env.get('conversations/' + conversation + '/turns')).body.at(-1), turn => turn?.prompt === prompt && turn.status === 'done', prompt);
    }
    const all = (await env.get('conversations/' + conversation + '/turns')).body.map(turn => turn.id);
    const feed = (await env.get('conversations/' + conversation + '/changes?last=2')).body;
    assert.deepEqual([feed.full, feed.earlier, feed.order, feed.turns.map(turn => turn.prompt)], [true, 1, all.slice(1), ['two', 'three']]);
    assert.equal((await env.get('conversations/' + conversation + '/changes?last=2&since=' + feed.etag + '&wait=600')).body.unchanged, true);
    const earlier = (await env.get('conversations/' + conversation + '/turns?before=' + feed.order[0] + '&limit=5')).body;
    assert.deepEqual([earlier.turns.map(turn => turn.prompt), earlier.earlier], [['one'], 0]);
    assert.deepEqual((await env.get('conversations/' + conversation + '/turns?before=' + all[2] + '&limit=1')).body.turns.map(turn => turn.prompt), ['two']);
    assert.equal((await env.get('conversations/' + conversation + '/turns?before=nope')).status, 404);
    assert.equal((await env.get('conversations/' + conversation + '/changes')).body.earlier, undefined);
    // The list tells what each conversation's latest answer ended on; one that never ran has nothing to tell.
    const answered = (await env.get('conversations/' + conversation + '/turns')).body.at(-1).answer;
    const listed = (await env.get('conversations/changes?limit=3')).body.conversations;
    assert.ok(answered && listed.find(item => item.id === conversation).preview === answered.replace(/\s+/g, ' ').trim().slice(0, 140), 'preview of the last answer');
    assert.equal(listed.find(item => item.id === ids[1]).preview, '');
    assert.equal((await env.get('conversations/changes')).body.conversations[0].preview, undefined);
  } finally { await env.close(); }
});

test('large answers are compressed for clients that accept it', async () => {
  const env = await environment({ accounts: 'NAME=claude-a TYPE=claude\n', projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\n` });
  try {
    for (let index = 0; index < 12; index += 1) await env.post('conversations', { projectId: 'app', name: 'conversation ' + index });
    const call = (path, encoding) => fetch('http://127.0.0.1:' + env.port + '/v1/' + path, { headers: { Authorization: 'Bearer synthetic-node-test-token-0000000', 'Accept-Encoding': encoding } });
    const packed = await call('conversations', 'gzip');
    assert.equal(packed.headers.get('content-encoding'), 'gzip');
    assert.equal((await packed.json()).length, 12);
    const plain = await call('conversations', 'identity');
    assert.equal(plain.headers.get('content-encoding'), null);
    assert.equal((await plain.json()).length, 12);
    assert.equal((await call('health', 'gzip')).headers.get('content-encoding'), null, 'small answers stay as they are');
  } finally { await env.close(); }
});

test('phone addresses: https anywhere, http only to private and mesh hosts', () => {
  assert.equal(phoneUrl('https://cf.example.com/'), 'https://cf.example.com');
  assert.equal(phoneUrl('http://192.168.1.20:8877'), 'http://192.168.1.20:8877');
  assert.equal(phoneUrl('http://100.101.5.6:8877'), 'http://100.101.5.6:8877');
  assert.equal(phoneUrl('http://mac.tail1234.ts.net:8877'), 'http://mac.tail1234.ts.net:8877');
  for (const bad of ['http://8.8.8.8:8877', 'http://cf.example.com', 'https://a.com/path', 'https://user:pw@a.com', 'ftp://a.com']) {
    assert.throws(() => phoneUrl(bad), undefined, bad);
  }
  assert.equal(privateHost('172.20.0.1'), true);
  assert.equal(privateHost('172.32.0.1'), false);
  assert.equal(privateHost('100.128.0.1'), false);
  assert.equal(new URL(pairingLink('本机', 'cfd_x', [{ url: 'https://a.com', kind: 'public', label: '' }])).searchParams.get('name'), '本机');
  assert.equal(deviceAllowed('GET', 'conversations/abc/changes'), true);
  assert.equal(deviceAllowed('POST', 'translate'), true);
  assert.equal(deviceAllowed('GET', 'projects/app/uploads/0123456789abcdef-%E6%88%AA%E5%9B%BE.png'), true);
  assert.equal(deviceAllowed('GET', 'system-llm'), true);
  // 在独立分支上做 from the phone's composer: it asks whether the project can, as the App does.
  assert.equal(deviceAllowed('GET', 'projects/app/job-support'), true);
  // …and reads whether its branch is open; a branch is never ended from a phone (no 收下 / 丢弃: the user says it in the conversation).
  for (const [method, path] of [['GET', 'conversations/abc/job'], ['GET', 'conversations/abc/job/changes']]) assert.equal(deviceAllowed(method, path), true, method + ' ' + path);
  for (const action of ['accept', 'discard', 'merge']) assert.equal(deviceAllowed('POST', 'conversations/abc/job/' + action), false, action);
  assert.equal(deviceAllowed('PUT', 'settings'), false);
  assert.equal(deviceAllowed('POST', 'projects/app/start'), false);
  assert.equal(deviceAllowed('GET', 'terminals/abc'), false);
  for (const [method, path] of [['POST', 'projects/app/terminal'], ['POST', 'terminals/abc/input'], ['POST', 'terminals/abc/resize'], ['DELETE', 'terminals/abc']]) {
    assert.equal(deviceAllowed(method, path), false, method + ' ' + path);
    assert.equal(deviceAllowed(method, path, 'full'), true, method + ' ' + path);
  }
});

test('interface addresses: only the ones a phone can reach', () => {
  const v4 = (address, netmask = '255.255.255.0') => [{ address, netmask, family: 'IPv4', internal: false }];
  // What a Mac running OrbStack reports: one Wi-Fi address among bridges, base addresses and a self-assigned one.
  const urls = interfaceAddresses(8877, {
    lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
    utun4: v4('100.101.102.103', '255.255.255.255'),
    en0: v4('192.168.2.24'),
    bridge100: v4('192.168.139.3'),
    bridge101: v4('192.168.215.0', '255.255.254.0'),
    en7: v4('10.0.4.0'),
    en9: v4('169.254.164.39', '255.255.0.0'),
    en5: [{ address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', internal: false }],
  }).map(item => [item.url, item.kind]);
  assert.deepEqual(urls, [['http://192.168.2.24:8877', 'lan'], ['http://100.101.102.103:8877', 'mesh']]);
});

test("another computer's address list: the phone's rule for each, no repeats, never empty", () => {
  assert.deepEqual(linkedUrls(['http://192.168.2.38:50816', ' https://cf.example.com/ ', 'https://cf.example.com']), ['http://192.168.2.38:50816', 'https://cf.example.com']);
  assert.throws(() => linkedUrls(['http://192.168.2.38:50816', 'http://cf.example.com']), /https/);
  assert.throws(() => linkedUrls(['https://cf.example.com/path']), /路径/);
  assert.throws(() => linkedUrls([]), /至少留一个/);
  assert.throws(() => linkedUrls([42]), /地址格式/);
});

test('desktop and a paired phone race on the same worker, only a fresh owner can delegate again',async t=>{
  const env=await environment({
    accounts:'NAME=a TYPE=claude\n',projects:path=>'NAME=app ACCOUNT=a PATH='+path+'\n',
    containers:{'claude-app':'running'},bins:{claude:fakeClaude}
  });
  t.after(()=>env.close());
  await env.put('mobile',{addresses:[{url:'https://cf.example.com/'}]});
  const pair=(await env.post('devices',{name:'临时设备'})).body;
  const phone=new URL(pair.link).searchParams.get('token');
  const conversation=(await env.post('conversations',{projectId:'app'})).body.id;
  const created=await env.post('lead/board',{action:'convert',conversation,delegate:true});
  assert.equal(created.status,200);
  const id=created.body.id;
  const post=data=>env.as(phone,'POST','lead/board',data);
  const worker=async()=> (await env.as(phone,'GET','lead')).body.board.tasks.find(t=>t.id===id).workers[0];
  const control=(await worker()).control;
  assert.ok(control);
  assert.equal((await post({action:'source.bind',id,kind:'github',url:'https://github.com/org/repo/pull/1'})).status,403);
  const take={action:'takeover',id,conversation,control};
  const results=await Promise.all([post(take),env.post('lead/board',take)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal((await worker()).delegated,false);
  assert.equal((await post({...take,action:'delegate'})).status,409);
  assert.equal((await post({...take,action:'delegate',control:(await worker()).control})).status,200);
  assert.equal((await worker()).delegated,true);
});
