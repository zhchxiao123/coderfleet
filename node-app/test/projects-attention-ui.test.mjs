import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// ui/js/projects.js on a stub CF: only CF.projects.attention runs.
const CF = { h: () => ({}), activity: { subscribe() {} }, accounts: { available: account => account.ok } };
runInNewContext(readFileSync(new URL('../ui/js/projects.js', import.meta.url), 'utf8'), { window: { CF } });
const attention = input => Array.from(CF.projects.attention({ accounts: [], operations: [], ...input }))
  .map(item => item.kind + ':' + (item.project?.id ?? item.account.name) + (item.kind === 'account' ? ':' + item.uses : ''));
const project = (id, state, extra = {}) => ({ id, name: id, state, active: true, accounts: [{ name: 'a' }], ...extra });

test('a stopped or never-created container is not something to fix', () => {
  assert.deepEqual(attention({ projects: [project('p1', 'exited'), project('p2', 'missing'), project('p3', 'running')] }), []);
});

test('a failed start, a dead or restarting container is, unless the project is disabled or busy', () => {
  const projects = [project('failed', 'exited'), project('dead', 'dead'), project('loop', 'restarting'), project('off', 'dead', { active: false }), project('busy', 'dead')];
  const operations = [{ kind: 'start', target: 'failed', status: 'failed' }];
  assert.deepEqual(attention({ projects, operations, busy: id => id === 'busy' ? '启动' : '' }), ['failed:failed', 'broken:dead', 'broken:loop']);
});

test('only the newest operation of a project counts', () => {
  const projects = [project('p', 'exited'), project('q', 'exited')];
  const operations = [{ kind: 'start', target: 'p', status: 'succeeded' }, { kind: 'start', target: 'p', status: 'failed' },
    { kind: 'start', target: 'q', status: 'running' }, { kind: 'stop', target: 'q', status: 'failed' }];
  assert.deepEqual(attention({ projects, operations }), []);
});

test('container problems are left out while their states are unknown', () => {
  assert.deepEqual(attention({ projects: [project('dead', 'dead')], containers: false }), []);
});

test('accounts nobody can use come after the projects, most used first', () => {
  const projects = [project('p1', 'dead', { accounts: [{ name: 'b' }] }), project('p2', 'exited', { accounts: [{ name: 'b' }, { name: 'c' }] }), project('p3', 'exited', { active: false, accounts: [{ name: 'c' }] })];
  const accounts = [{ name: 'a', ok: false }, { name: 'b', ok: false }, { name: 'c', ok: false }, { name: 'd', ok: true }];
  assert.deepEqual(attention({ projects, accounts }), ['broken:p1', 'account:b:2', 'account:c:1', 'account:a:0']);
});

test('local Docker downtime does not hide remote failures or expose offline login actions', () => {
  const projects = [
    project('local', 'dead'),
    project('remote', 'dead', {hostId: 'b'}),
    project('offline', 'dead', {hostId: 'c', reason: '离线'}),
  ];
  assert.deepEqual(attention({projects, containers: false, accounts: [{name:'a',reason:'离线'}]}), ['broken:remote']);
});

test('a bulk operation affects browsing only on the selected machine', () => {
  const remote = project('remote', 'running', {runtime:'container', hostId:'b'});
  CF.state = {overview:{operations:[{kind:'stop',target:'全部容器',status:'running'}]}};
  assert.equal(CF.projects.canBrowse(remote), true);
  CF.state.overview.operations[0].hostId = 'b';
  assert.equal(CF.projects.canBrowse(remote), false);
  CF.state.overview.operations = [];
  assert.equal(CF.projects.canBrowse({...remote,reason:'离线'}), false);
});
