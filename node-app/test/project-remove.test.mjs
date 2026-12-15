import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { environment, until } from './helpers.mjs';

test('a project whose account runs without a container can be deleted, and Docker is not asked', async () => {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\nNAME=pi-local TYPE=pi RUNTIME=local\n',
    projects: project => `NAME=app ACCOUNT=claude-a PATH=${project}\nNAME=here ACCOUNT=pi-local PATH=${project} ACTIVE=off\n`,
    // Docker being away must not stop it: such a project has no container to remove.
    bins: { docker: '#!/bin/sh\necho "docker is not running" >&2\nexit 1\n' },
  });
  try {
    const response = await env.del('projects/here');
    assert.equal(response.status, 200, JSON.stringify(response.body));
    await until(() => env.get('operations/' + response.body.id).then(value => value.body), value => value.status !== 'running', 'removal');
    assert.equal((await env.get('operations/' + response.body.id)).body.status, 'succeeded');
    const conf = readFileSync(join(env.workspace, 'projects.conf'), 'utf8');
    assert.doesNotMatch(conf, /NAME=here/);
    assert.match(conf, /NAME=app/);
  } finally { await env.close(); }
});
