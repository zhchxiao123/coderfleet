import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { generateCompose } from '../dist/compose.js';
import { environment } from './helpers.mjs';

test('container language can be selected, persisted and reset, and rejects unsupported locales', async t => {
  const env = await environment();
  t.after(() => env.close());
  const current = async () => (await env.get('settings')).body.CONTAINER_LOCALE;
  assert.equal(await current(), '');
  const choices = (await env.get('overview')).body.containerLocales;
  assert.equal(choices['zh_CN.UTF-8'], '简体中文');
  assert.ok(choices['en_US.UTF-8'] && choices['ja_JP.UTF-8']);
  const set = locale => env.put('settings', { CONTAINER_LOCALE: locale });
  assert.equal((await set('zh_CN.UTF-8')).status, 200);
  await env.restart();
  for (const invalid of ['xx_XX.UTF-8', 'constructor', 'zh_CN.GBK']) {
    assert.equal((await set(invalid)).status, 400);
  }
  assert.equal(await current(), 'zh_CN.UTF-8');
  assert.equal((await set('')).status, 200);
  assert.equal(await current(), '');
});

test('project containers inherit both locale variables, with project overrides taking precedence', async t => {
  const env = await environment({
    accounts: 'NAME=work TYPE=codex PROXY=off\n',
    projects: path => 'NAME=app ACCOUNT=work PATH=' + path + '\n',
  });
  t.after(() => env.close());
  const project = async () => (await generateCompose(env.workspace, 'docker')).data.services['codex-project-app'].environment;
  const initial = await project();
  assert.equal(initial.LANG, undefined);
  assert.equal(initial.LC_ALL, undefined);
  await env.put('settings', { CONTAINER_LOCALE: 'ja_JP.UTF-8' });
  const defaults = await project();
  assert.equal(defaults.LANG, 'ja_JP.UTF-8');
  assert.equal(defaults.LC_ALL, 'ja_JP.UTF-8');
  assert.equal((await env.put('projects/app/env', { vars: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' } })).status, 200);
  const overridden = await project();
  assert.equal(overridden.LANG, 'en_US.UTF-8');
  assert.equal(overridden.LC_ALL, 'en_US.UTF-8');
  await env.put('projects/app/env', { vars: {} });
  await env.put('settings', { CONTAINER_LOCALE: '' });
  assert.deepEqual(await project(), initial);
});

test('the worker image generates every locale offered by the backend', async t => {
  const env = await environment();
  t.after(() => env.close());
  const choices = (await env.get('overview')).body.containerLocales;
  const dockerfile = await readFile(new URL('../template/Dockerfile', import.meta.url), 'utf8');
  const generated = dockerfile.replaceAll('\\\n', ' ').match(/&& locale-gen ([^&]+)/)?.[1].split(/\s+/) ?? [];
  for (const locale of Object.keys(choices)) assert.ok(generated.includes(locale), locale);
});
