// How 领航 names a failed run to the user: a Chinese reason, never a generic retry, and the thinking hint only when the refusal is about thinking.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leadFailureNote, leadFailureReason, shownLeadNote, thinkingRelated } from '../dist/lead-failure.js';
import { later, rig } from './lead-world.mjs';

test('a model failure is classified in Chinese: timeout, address, refused, cut off, certificate, proxy, key, limit, and the service', () => {
  assert.equal(leadFailureReason('请求系统模型失败：Request timed out.: Connect Timeout Error (attempted addresses: 8.222.201.255:443, timeout: 10000ms) (UND_ERR_CONNECT_TIMEOUT)。这个模型要是不支持思考，把领航的思考量调成「关」再试'),
    '连不上系统模型（连接超时）');
  assert.equal(leadFailureReason('getaddrinfo ENOTFOUND api.example'), '找不到系统模型的地址');
  assert.equal(leadFailureReason('connect ECONNREFUSED 127.0.0.1:443'), '系统模型拒绝了连接');
  assert.equal(leadFailureReason('socket hang up'), '和系统模型的连接中断了');
  assert.equal(leadFailureReason('unable to verify the first certificate'), '系统模型的证书校验没通过');
  assert.equal(leadFailureReason('Proxy connection failed'), '连系统模型用的代理失败了');
  assert.equal(leadFailureReason('401 unauthorized'), '系统模型的密钥不对或已失效');
  assert.equal(leadFailureReason('403 forbidden'), '系统模型拒绝了这次请求');
  assert.equal(leadFailureReason('429 rate limit'), '系统模型限流了');
  assert.equal(leadFailureReason('请求系统模型失败：down'), '系统模型服务出错');
  assert.equal(leadFailureReason('模型没有回答'), '系统模型没有给出回答');
  assert.equal(leadFailureReason('模型输出未完成（达到长度上限）'), '模型输出达到长度上限');
  assert.equal(leadFailureReason('领航的模型没有配好'), '领航的模型没有配好');
  assert.match(leadFailureReason('reasoning_effort is not supported'), /思考量调成「关」/);
  assert.equal(thinkingRelated('Connect Timeout'), false);
  assert.equal(leadFailureNote(new Error('ETIMEDOUT')), '我没处理成：连不上系统模型（连接超时）');
  assert.doesNotMatch(leadFailureReason('Bearer sk-abcdefghijklmnopqrstuvwxyz timeout'), /sk-abcdefghijklmnopqrstuvwxyz/);
});

test('an older generic retry is rewritten when shown; a failure note is marked so both Apps draw it as an alert', () => {
  assert.deepEqual(shownLeadNote({ type: 'note', text: '我没处理成：请求失败，请稍后重试。' }),
    { failed: true, text: '我没处理成。当时没有记下具体原因，请再试一次。' });
  assert.deepEqual(shownLeadNote({ type: 'note', text: '处理失败，请稍后重试。' }),
    { failed: true, text: '我没处理成。当时没有记下具体原因，请再试一次。' });
  assert.deepEqual(shownLeadNote({ type: 'note', failed: true, text: '我没处理成：连不上系统模型（连接超时）' }),
    { failed: true, text: '我没处理成：连不上系统模型（连接超时）' });
  assert.equal(shownLeadNote({ type: 'note', text: '这一轮结束了' }), undefined);
});

test('when the user asks 领航 and the model cannot be reached, the thread says why and marks the line failed', { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    r.w.script = () => { throw new Error('down'); };
    const lead = r.lead();
    lead.say('现在怎么样');
    await r.settle(lead);
    const note = lead.view().items.find(item => item.type === 'note');
    assert.equal(note?.failed, true);
    assert.equal(note?.threadRole, 'main');
    assert.match(note?.text ?? '', /系统模型服务出错/);
    assert.doesNotMatch(note?.text ?? '', /请稍后重试|思考量/);
    assert.equal(r.lines().find(line => line.type === 'note')?.failed, true);
  } finally { await r.close(); }
});

test('an older thread line that only said 请稍后重试 is shown with that it kept no reason', { timeout: 30_000 }, async () => {
  const r = await rig();
  try {
    r.seed([
      { id: 'u1', at: later(), type: 'user', text: '现在怎么样' },
      { id: 'n1', at: later(), type: 'note', requestId: 'u1', text: '我没处理成：请求失败，请稍后重试。' },
    ]);
    const lead = r.lead();
    const note = lead.view().items.find(item => item.id === 'n1');
    assert.equal(note?.failed, true);
    assert.equal(note?.text, '我没处理成。当时没有记下具体原因，请再试一次。');
    assert.equal(r.lines().find(line => line.id === 'n1')?.text, '我没处理成：请求失败，请稍后重试。');
  } finally { await r.close(); }
});
