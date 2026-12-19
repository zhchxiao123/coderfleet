import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { GitHubCache, githubPull, GitHubRateLimit } from '../dist/lead-watch.js';
import { rig } from './lead-world.mjs';

const url = 'https://github.com/owner/demo/pull/42';
const head = 'a'.repeat(40);
const start = Date.parse('2026-12-19T10:00Z');
const ok = (etag, body) => Response.json(body, { headers: etag ? { ETag: etag } : {} });
const same = () => new Response(null, { status: 304 });
const limited = (status, headers) => new Response(null, { status, headers });
const pr = (sha = head, state = 'open') => ok('W/"pr-' + state + '"', { state, head:{sha}, title:'untrusted title' });
const runs = (done = false) => ok(done ? '"green"' : '"running"', {
  total_count:1, check_runs:[{status:done ? 'completed' : 'in_progress', conclusion:'success', name:'untrusted name'}]
});
const empty = () => ok('"empty"', {total_count:0});

async function setup(t) {
  let now = start;
  const r = await rig({clock:() => now});
  t.after(r.close);
  r.host.timeZone = () => 'UTC';
  const calls = [], replies = [];
  t.mock.method(globalThis, 'fetch', async (address, init) => {
    calls.push({address, init});
    return replies.shift();
  });
  const lead = r.lead();
  lead.setEnabled(true);
  const scan = async (app, minutes, ...responses) => {
    now = start + minutes * 60000;
    replies.push(...responses);
    await r.scans(app, 3);
    assert.equal(replies.length, 0);
  };
  const tags = () => calls.map(c => new Headers(c.init.headers).get('if-none-match'));
  const watch = () => {
    const id = lead.boardAction({ action:'convert', conversation:r.w.conv('组件').id, delegate:true });
    lead.boardAction({ action:'watch', id, mode:'read', url });
  };
  const notices = () => r.lines().filter(l => l.proactive === 'patrol').map(l => l.text);
  return {r, lead, calls, replies, scan, tags, watch, notices};
}

test('patrol reuses separate weak and strong ETags after restart, reports only changes and invalidates CI on a new head', async t => {
  const {r, lead, calls, scan, tags, watch, notices} = await setup(t);
  watch();
  await scan(lead, 0, pr(), runs(), empty());
  assert.deepEqual(tags(), [null,null,null]);
  assert.match(notices()[0], /CI 运行中/);
  const disk = readFileSync(r.directory + '/lead/github-pulls.json','utf8');
  assert.doesNotMatch(disk,/untrusted/);
  const next = r.lead();
  await scan(next, 5, same(), same(), same());
  assert.deepEqual(tags().slice(-3), ['W/"pr-open"','"running"','"empty"']);
  assert.equal(notices().length, 1);
  await scan(next, 10, same(), runs(true), same());
  assert.match(notices()[1], /CI 通过/);
  await scan(next, 15, pr(head,'closed'), same(), same());
  assert.deepEqual(tags().slice(-3), ['W/"pr-open"','"green"','"empty"']);
  assert.match(notices()[2], /已关闭.*CI 通过/);
  await scan(next, 20, pr('b'.repeat(40)), runs(), empty());
  assert.deepEqual(tags().slice(-3), ['W/"pr-closed"',null,null]);
  assert.match(notices()[3], /bbbbbbbbbb.*运行中/);
  assert.equal(notices().length, 4);
  for (const {address, init} of calls) {
    assert.ok(address.startsWith('https://api.github.com/repos/owner/demo/'));
    assert.deepEqual([init.method,init.credentials,init.redirect], ['GET','omit','error']);
    assert.ok([...new Headers(init.headers).keys()].every(k => ['accept','user-agent','if-none-match'].includes(k)));
  }
});

test('a fresh Node process can revalidate all three resources from disk alone', async t => {
  const {r, lead, scan, watch} = await setup(t);
  watch();
  await scan(lead, 0, pr(), runs(true), empty());
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
    const {GitHubCache, githubPull} = await import(process.argv[1]);
    const tags = [];
    const pull = await githubPull(process.argv[2], async (_, init) => {
      tags.push(new Headers(init.headers).get('if-none-match'));
      return new Response(null, {status:304});
    }, new GitHubCache(process.argv[3]));
    console.log(JSON.stringify({tags, pull}));
  `, new URL('../dist/lead-watch.js',import.meta.url).href, url, r.directory + '/lead'], {encoding:'utf8'});
  assert.deepEqual(JSON.parse(output), {
    tags:['W/"pr-open"','"green"','"empty"'], pull:{head,state:'open',ci:'passed'}
  });
});

test('a change seen at 22:00 is reported once at 08:00 even when every resource returns 304', async t => {
  const {r, lead, scan, watch, notices} = await setup(t);
  watch();
  await scan(lead, 12 * 60, pr(), runs(true), empty());
  assert.equal(notices().length, 0);
  const next = r.lead();
  await scan(next, 22 * 60, same(), same(), same());
  await scan(next, 22 * 60 + 5, same(), same(), same());
  assert.equal(notices().length, 1);
  assert.match(notices()[0], /CI 通过/);
});

test('CI wait revalidates even on PR 304, shares the patrol read and reports a changed combined status once', async t => {
  const {r, lead, replies, scan, tags, watch} = await setup(t);
  replies.push(pr(), runs(true), ok('"pending"', {total_count:1,state:'pending'}));
  const id = lead.say('app 项目，只等 '+url+' 这版测试，最晚 11:00 通知我').id;
  await r.settle(lead);
  watch();
  const next = r.lead();
  await scan(next, 5, same(), same(), same());
  assert.deepEqual(tags(), [null,null,null,'W/"pr-open"','"green"','"pending"']);
  const reports = () => r.lines().filter(l => l.waitId === id);
  assert.equal(reports().length, 0);
  await scan(next, 10, same(), same(), ok('"done"', {total_count:1,state:'success'}));
  await scan(r.lead(), 15, same(), same(), same());
  assert.equal(tags().at(-1), '"done"');
  assert.equal(reports().length, 1);
  assert.match(reports()[0].text, /CI 通过/);
});

test('403 reset stops the rest of the poll and blocks other PRs across restart without repeating the original notice', async t => {
  const {r, lead, calls, scan, watch, notices} = await setup(t);
  watch();
  await scan(lead, 0, pr(), runs(), empty());
  await scan(lead, 5, same(), limited(403, {'X-RateLimit-Reset':String(start/1000 + 900)}));
  assert.match(notices()[1], /限流.*10:15 UTC/);
  const next = r.lead();
  await scan(next, 10);
  next.say(url.replace('42','43') + ' 测试现在过了吗？');
  await r.settle(next);
  assert.match(r.lines().at(-1).text, /限流.*10:15 UTC/);
  assert.equal(calls.length, 5);
  await scan(next, 15, same(), same(), same());
  assert.equal(calls.length, 8);
  assert.equal(notices().length, 2);
  const current = next.view().board.tasks[0].watch;
  assert.equal(current.problem, undefined);
  assert.equal(current.pull.ci, 'pending');
});

test('403 with quota remaining and a future reset leaves other PRs free to poll', async t => {
  const {r, calls, replies} = await setup(t);
  const directory = r.directory + '/lead';
  const cache = new GitHubCache(directory, () => start);
  const other = url.replace('42','43');
  replies.push(pr(), runs(), empty());
  await githubPull(other, fetch, cache);

  replies.push(limited(403, {'X-RateLimit-Remaining':'59', 'X-RateLimit-Reset':String(start/1000 + 900)}));
  await assert.rejects(githubPull(url, fetch, cache), error =>
    !(error instanceof GitHubRateLimit) && /HTTP 403/.test(error.message));
  assert.equal(JSON.parse(readFileSync(directory + '/github-pulls.json','utf8')).until, 0);

  replies.push(same(), runs(true), same());
  assert.equal((await githubPull(other, fetch, cache)).ci, 'passed');
  assert.match(calls[4].address, /\/pulls\/43$/);
  assert.equal(calls.length, 7);
});

test('429 Retry-After pauses the CI wait, exposes the retry time and preserves a nearer deadline', async t => {
  const {r, lead, calls, replies, scan} = await setup(t);
  replies.push(pr(), runs(), empty());
  const id = lead.say('app 项目，只等 '+url+' 这版测试，最晚 10:12 通知我').id;
  await r.settle(lead);
  await scan(lead, 5, limited(429, {'Retry-After':'600'}));
  const next = r.lead();
  await scan(next, 10);
  assert.match(next.view().board.tasks[0].ciWait.label, /限流.*10:15 UTC/);
  await scan(next, 12);
  assert.equal(calls.length, 4);
  const reports = r.lines().filter(l => l.waitId === id);
  assert.equal(reports.length, 1);
  assert.match(reports[0].text, /截至约定时间未确认.*限流/);
});

test('CI retry at HTTP-date uses the last valid cache and removes the limit from the label', async t => {
  const {r, lead, replies, scan, tags} = await setup(t);
  replies.push(pr(), runs(), empty());
  lead.say('app 项目，只等 '+url+' 这版测试，最晚 11:00 通知我');
  await r.settle(lead);
  await scan(lead, 5, limited(429, {'Retry-After':new Date(start + 420000).toUTCString()}));
  await scan(lead, 6);
  assert.equal(tags().length, 4);
  await scan(lead, 7, same(), same(), same());
  assert.deepEqual(tags().slice(-3), ['W/"pr-open"','"running"','"empty"']);
  assert.doesNotMatch(lead.view().board.tasks[0].ciWait.label, /限流/);
});

test('PRs sharing a commit have independent validators, and a 200 without ETag clears the old validator', async () => {
  const cache = new GitHubCache();
  const replies = [pr(),runs(),empty(), pr(),runs(true),empty(), same(),same(),ok(null,{total_count:1,state:'failure'}), same(),same(),empty()];
  const tags = [];
  const read = async (_, init) => {
    tags.push(new Headers(init.headers).get('if-none-match'));
    return replies.shift();
  };
  await githubPull(url,read,cache);
  await githubPull(url.replace('42','43'),read,cache);
  assert.deepEqual(tags, Array(6).fill(null));
  assert.equal((await githubPull(url,read,cache)).ci, 'failed');
  assert.equal((await githubPull(url,read,cache)).ci, 'pending');
  assert.deepEqual(tags.slice(-3), ['W/"pr-open"','"running"',null]);
  await assert.rejects(githubPull(url,async () => same()), /304/);
  await assert.rejects(githubPull(url,async () => limited(403,{}),cache), error =>
    !(error instanceof GitHubRateLimit) && /403/.test(error.message));
});
