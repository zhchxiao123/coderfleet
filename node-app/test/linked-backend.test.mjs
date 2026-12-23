import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { LinkedAddresses, linkedOrder, unanswered } from '../dist/linked-backend.js';
import { answerOf, readAnswer } from '../dist/backend-call.js';

test('a missing model save reply keeps the HTTP status and never replays the write', async () => {
  const linked = new LinkedAddresses();
  for (const [status, body] of [[502, null], [403, '<html>private details</html>'], [200, '{"models":']]) {
    let writes = 0;
    const save = () => linked.call('b', ['https://one.example', 'https://two.example'], 'POST', async () => {
      writes++;
      return readAnswer(new Response(body, { status }), 'POST');
    });
    await assert.rejects(save(), error => {
      assert.match(error.message, new RegExp('HTTP ' + status));
      assert.match(error.message, /确认/);
      assert.doesNotMatch(error.message, /private details|SyntaxError|JSON/);
      return true;
    });
    assert.equal(writes, 1);
  }
  assert.deepEqual(await answerOf(() => readAnswer(new Response(null, { status: 502 }))),
    { ok: false, status: 502, error: '后端返回的内容为空或格式异常（HTTP 502）' });
  const refused = Response.json({ error: '已经有叫这个名字的模型' }, { status: 400 });
  await assert.rejects(readAnswer(refused, 'POST'), { message: '已经有叫这个名字的模型' });
});

// Two test addresses of one backend on loopback: "lan" and "tunnel". Each counts what reached it; `down()` makes it
// refuse connections (the network it is on is gone), `up()` brings it back on the same port.
async function address(name, state) {
  const hits = [];
  let cut = false;
  const server = () => createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      hits.push(request.method + ' ' + request.url);
      // The request arrived and was carried out, but the answer never makes it back.
      if (cut && request.url !== '/v1/health') { if (request.method !== 'GET') state.writes.push(name + ':' + body); request.socket.destroy(); return; }
      if (request.method !== 'GET') state.writes.push(name + ':' + body);
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(request.url === '/v1/health' ? { service: 'coderfleet-node', version: 1 } : { from: name, value: state.value }));
    });
  });
  let current = server();
  await new Promise(resolve => current.listen(0, '127.0.0.1', resolve));
  const port = current.address().port;
  return {
    url: 'http://127.0.0.1:' + port, hits,
    cutAnswers: () => { cut = true; },
    down: () => new Promise(resolve => { current.closeAllConnections(); current.close(resolve); }),
    up: async () => { current = server(); await new Promise(resolve => current.listen(port, '127.0.0.1', resolve)); },
  };
}

async function pair() {
  const state = { value: 'conversations', writes: [] };
  const lan = await address('lan', state), tunnel = await address('tunnel', state);
  const call = (method, path, body) => async base => {
    const response = await fetch(base + path, { method, signal: AbortSignal.timeout(5_000), ...(body ? { body } : {}) });
    return response.json();
  };
  return { state, lan, tunnel, urls: [lan.url, tunnel.url], call, close: async () => { await lan.down().catch(() => {}); await tunnel.down().catch(() => {}); } };
}

test('connecting: the preferred (first) address when it answers, the next one when it does not', async () => {
  const { lan, tunnel, urls, close } = await pair();
  const linked = new LinkedAddresses();
  assert.equal(await linked.find('b', urls), lan.url);
  // The user put the tunnel first (优先用): it is tried first, and the saved order is all that decides.
  assert.equal(await linked.find('b', [tunnel.url, lan.url]), tunnel.url);
  await lan.down();
  assert.equal(await linked.find('b', urls), tunnel.url);
  assert.equal(linked.current('b'), tunnel.url);
  await tunnel.down();
  await assert.rejects(linked.find('b', urls), TypeError);
  await close();
});

test('the network changes while in use: a read comes back from the other address, in the same call', async () => {
  const { lan, tunnel, urls, call, close } = await pair();
  const linked = new LinkedAddresses();
  await linked.find('b', urls);
  assert.deepEqual(await linked.call('b', urls, 'GET', call('GET', '/v1/conversations')), { from: 'lan', value: 'conversations' });
  await lan.down();
  assert.deepEqual(await linked.call('b', urls, 'GET', call('GET', '/v1/conversations')), { from: 'tunnel', value: 'conversations' });
  assert.equal(linked.current('b'), tunnel.url);
  // It stays on the address that answers; nothing goes to the dead one any more.
  const before = lan.hits.length;
  assert.equal((await linked.call('b', urls, 'GET', call('GET', '/v1/projects'))).from, 'tunnel');
  assert.equal(lan.hits.length, before);
  await close();
});

test('the network changes while in use: a write is not sent again, and the next one goes to the new address', async () => {
  const { state, lan, tunnel, urls, call, close } = await pair();
  const linked = new LinkedAddresses();
  await linked.find('b', urls);
  await lan.down();
  await assert.rejects(linked.call('b', urls, 'POST', call('POST', '/v1/conversations/c1/turns', 'first')), unanswered);
  assert.deepEqual(state.writes, []);
  assert.deepEqual(tunnel.hits.filter(hit => hit.startsWith('POST')), []);
  assert.equal(linked.current('b'), tunnel.url);
  await linked.call('b', urls, 'POST', call('POST', '/v1/conversations/c1/turns', 'second'));
  assert.deepEqual(state.writes, ['tunnel:second']);
  await close();
});

test('a write that arrived but whose answer was lost is carried out once, never twice', async () => {
  const { state, lan, tunnel, urls, call, close } = await pair();
  const linked = new LinkedAddresses();
  await linked.find('b', urls);
  lan.cutAnswers();
  for (const method of ['POST', 'PUT', 'DELETE']) {
    await assert.rejects(linked.call('b', urls, method, call(method, '/v1/conversations/c1', method === 'DELETE' ? undefined : 'message')), unanswered);
    linked.use('b', lan.url);
  }
  assert.deepEqual(state.writes, ['lan:message', 'lan:message', 'lan:']);
  assert.deepEqual(tunnel.hits.filter(hit => !hit.startsWith('GET')), []);
  // A read in the same state is simply asked again at the other address.
  assert.equal((await linked.call('b', urls, 'GET', call('GET', '/v1/conversations'))).from, 'tunnel');
  await close();
});

test('calls that fail together share one search, and the failed address is tried last', async () => {
  const { lan, tunnel, urls, call, close } = await pair();
  const linked = new LinkedAddresses();
  await linked.find('b', urls);
  await lan.down();
  const answers = await Promise.all(Array.from({ length: 6 }, () => linked.call('b', urls, 'GET', call('GET', '/v1/conversations'))));
  assert.deepEqual(answers.map(answer => answer.from), Array(6).fill('tunnel'));
  assert.equal(tunnel.hits.filter(hit => hit === 'GET /v1/health').length, 1);
  assert.deepEqual(linkedOrder(urls, lan.url), [tunnel.url, lan.url]);
  assert.deepEqual(linkedOrder(urls), urls);
  await close();
});

test('back on the first network: once the tunnel stops answering, the LAN address is used again', async () => {
  const { lan, tunnel, urls, call, close } = await pair();
  const linked = new LinkedAddresses();
  await lan.down();
  await linked.find('b', urls);
  await lan.up();
  await tunnel.down();
  assert.equal((await linked.call('b', urls, 'GET', call('GET', '/v1/conversations'))).from, 'lan');
  await close();
});

test('nothing answers: the call fails as it did; an HTTP error or a refusal by the backend is not a reason to switch', async () => {
  const { lan, tunnel, urls, call, close } = await pair();
  const linked = new LinkedAddresses();
  await linked.find('b', urls);
  const refused = new Error('Invalid backend token');
  await assert.rejects(linked.call('b', urls, 'GET', async () => { throw refused; }), refused);
  assert.equal(tunnel.hits.length, 0);
  await lan.down();
  await tunnel.down();
  await assert.rejects(linked.call('b', urls, 'GET', call('GET', '/v1/conversations')), TypeError);
  assert.equal(unanswered(new DOMException('timed out', 'TimeoutError')), true);
  assert.equal(unanswered(refused), false);
  await close();
});
