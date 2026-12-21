import assert from 'node:assert/strict';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensureLocal, probeLocal } from '../dist/local-backend.js';
import { BUILD_ID, VERSION } from '../dist/version.js';
import { port } from './helpers.mjs';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

function listen(handler) {
  return new Promise(resolve => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('the App-managed backend moves off a busy port, replaces older builds and restarts on request', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'coderfleet-local-'));
  const token = 'managed-token-000000000000000000000';
  const configPath = join(dir, 'local-backend.json');
  const options = (extra = {}) => ({
    configPath, managed: true, logPath: join(dir, 'backend.log'), pidPath: join(dir, 'backend.pid'),
    command: [process.execPath, cli], env: { ...process.env }, version: BUILD_ID, ...extra,
  });
  const stopOurs = async () => {
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    await fetch('http://127.0.0.1:' + config.port + '/v1/shutdown', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }).catch(() => undefined);
  };
  // Another backend (different token) already holds the configured port.
  const foreign = await listen((request, response) => { response.writeHead(401); response.end('{"error":"Invalid backend token"}'); });
  const busy = foreign.address().port;
  try {
    writeFileSync(configPath, JSON.stringify({ port: busy, token, workspace: join(dir, 'workspace'), stateDirectory: join(dir, 'state') }));
    let health = await ensureLocal(options());
    assert.equal(health.build, VERSION);
    const moved = JSON.parse(readFileSync(configPath, 'utf8')).port;
    assert.notEqual(moved, busy, 'moved to a free port');
    assert.equal((await probeLocal('http://127.0.0.1:' + moved, token, BUILD_ID)).kind, 'ours');

    // Connecting again reuses the running backend; a restart replaces the process.
    assert.equal((await ensureLocal(options())).pid, health.pid);
    // A peer can hold server.close() open after the listening socket is gone.
    // The old process owns service.lock until the last connection or its exit.
    const peer = createConnection(moved, '127.0.0.1');
    peer.on('error', () => {});
    await once(peer, 'connect');
    peer.write('GET /v1/health HTTP/1.1\r\nHost: localhost\r\n');
    let restarted;
    try { restarted = await ensureLocal(options({ restart: true })); }
    finally { peer.destroy(); }
    assert.notEqual(restarted.pid, health.pid);
    health = restarted;

    // A user-chosen configuration does not move; it reports the conflict.
    const userConfig = join(dir, 'mine.json');
    writeFileSync(userConfig, JSON.stringify({ port: busy, token, workspace: join(dir, 'workspace') }));
    await assert.rejects(ensureLocal({ ...options(), configPath: userConfig, managed: false }), /已被另一个后端占用/);
  } finally {
    await stopOurs();
    foreign.close();
  }

  // An older build on the port is shut down and replaced in place.
  const oldPort = await port();
  let stopped = false;
  const old = await listen((request, response) => {
    if (request.url === '/v1/shutdown') { stopped = true; response.end('{}'); old.close(); old.closeAllConnections(); return; }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ service: 'coderfleet-node', version: 1, build: '0.0.1' }));
  });
  await new Promise(resolve => old.close(() => resolve()));
  const replaced = await listen((request, response) => {
    if (request.url === '/v1/shutdown') { stopped = true; response.end('{}'); setImmediate(() => { replaced.close(); replaced.closeAllConnections(); }); return; }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ service: 'coderfleet-node', version: 1, build: '0.0.1' }));
  });
  const stalePort = replaced.address().port;
  try {
    writeFileSync(configPath, JSON.stringify({ port: stalePort, token, workspace: join(dir, 'workspace') }));
    const health = await ensureLocal(options());
    assert.ok(stopped, 'the older build was asked to shut down');
    assert.equal(health.build, VERSION);
    assert.equal(JSON.parse(readFileSync(configPath, 'utf8')).port, stalePort, 'kept its port');
  } finally {
    await stopOurs();
    void oldPort;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the managed service survives a crash without a window but an intentional shutdown stays down', {timeout:40000},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'cf-keeper-'));
  const configPath=join(dir,'local-backend.json'), token='managed-token-000000000000000000000', p=await port();
  const url='http://127.0.0.1:'+p;
  const stop=()=>fetch(url+'/v1/shutdown',{method:'POST',headers:{Authorization:'Bearer '+token}}).catch(()=>{});
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  writeFileSync(configPath,JSON.stringify({port:p,token,workspace:join(dir,'workspace'),stateDirectory:join(dir,'state')}));
  try {
    const health=await ensureLocal({configPath,managed:true,logPath:join(dir,'log'),pidPath:join(dir,'pid'),
      command:[process.execPath,cli],env:{...process.env},version:BUILD_ID});
    assert.equal(health.supervised,true);
    process.kill(health.pid,'SIGKILL');
    let recovered;
    for(let i=0;i<60;i++){
      await wait(200);
      const fresh=await probeLocal(url,token,BUILD_ID);
      if(fresh.kind==='ours' && fresh.health.pid!==health.pid){recovered=fresh.health;break;}
    }
    assert.ok(recovered);
    assert.equal(recovered.supervised,true);
    await stop(); await wait(2500);
    assert.equal((await probeLocal(url,token,BUILD_ID)).kind,'down');
  } finally {await stop();rmSync(dir,{recursive:true,force:true});}
});
