import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { statSync } from 'node:fs';
import { Devices } from '../dist/devices.js';
import { serve } from '../dist/server.js';
import { environment, until } from './helpers.mjs';
import { fakeClaude } from './fakes.mjs';

const registration = { token: 'ab'.repeat(32), environment: 'production', profile: 'phone1' };
async function setup(t, send) {
  const env = await environment({
    accounts: 'NAME=claude-a TYPE=claude\n', projects: project => 'NAME=app ACCOUNT=claude-a PATH='+project+'\n',
    containers: { 'claude-app': 'running' }, bins: { claude: fakeClaude },
    startBackend: async path => {
      const server = await serve(path, { apns: send });
      return () => new Promise(done => { server.close(done); server.closeAllConnections(); });
    },
  });
  t.after(() => env.close());
  const dir = join(env.root,'state');
  const devices = new Devices(dir);
  const phone = devices.create('phone','full');
  const call = (method, data) => env.as(phone.token, method, 'device/apns', data);
  return { env, devices, phone, call, dir };
}

test('APNs subscription belongs to the authenticated management pairing, survives restart and can be disabled', async t => {
  const {env,devices,call,dir} = await setup(t, async () => 'accepted');
  assert.equal((await env.put('device/apns',registration)).status,403);
  assert.equal((await env.as(devices.create('chat').token,'PUT','device/apns',registration)).status,403);
  for (const bad of [{token:'bad'}, {environment:'https://fake'}, {profile:'bad:profile'}]) {
    assert.equal((await call('PUT',{...registration,...bad})).status,400);
  }
  const saved=await call('PUT',registration);
  assert.equal(saved.body.enabled,true);
  assert.ok(!JSON.stringify(saved.body).includes(registration.token));
  assert.equal(statSync(join(dir,'apns-devices.json')).mode & 0o777,0o600);
  await env.restart();
  assert.equal((await call('GET')).body.enabled,true);
  assert.equal((await env.as(devices.create('other','full').token,'GET','device/apns')).body.enabled,false);
  assert.equal((await call('DELETE')).body.enabled,false);
});

test('a new approval reaches APNs without ntfy, never discloses commands and stops after revocation', async t => {
  const posts=[];
  const {env,phone,call}=await setup(t,async (s,payload)=>{ posts.push(JSON.parse(payload)); return 'accepted'; });
  await call('PUT',registration);
  const start=async () => {
    const id=(await env.post('conversations',{projectId:'app',name:'password=private'})).body.id;
    const route='conversations/'+id+'/turns';
    await env.post(route,{prompt:'tool'});
    const turn=await until(async ()=>(await env.get(route)).body.at(-1),t=>t?.permission,'permission');
    return {id,turn};
  };
  const {id,turn}=await start();
  await new Promise(r=>setTimeout(r,1100));
  assert.equal(posts.length,1);
  assert.deepEqual(posts[0].cf,{profile:'phone1',kind:'conversation',id,turn:turn.id,request:turn.permission.id});
  assert.equal(posts[0].aps.category,'cf-review');
  assert.doesNotMatch(JSON.stringify(posts),/password|private|Bash|command|cfd_/);
  await env.restart();
  assert.equal((await env.as(phone.token,'GET','device/apns')).body.enabled,true);
  await new Promise(r=>setTimeout(r,700));
  assert.equal(posts.length,1);
  assert.equal((await env.del('devices/'+phone.device.id)).status,200);
  await start();
  await new Promise(r=>setTimeout(r,900));
  assert.equal(posts.length,1);
});

test('Apple provider signs ES256 for the app, reuses the token and separates sandbox and production', async t => {
  const { appleProvider } = await import('../dist/apple-provider.js');
  const { generateKeyPairSync, verify } = await import('node:crypto');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir=mkdtempSync(join(tmpdir(),'cf-apns-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  assert.equal(appleProvider(dir),undefined);
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'P-256'});
  writeFileSync(join(dir,'apns.json'), JSON.stringify({keyId:'TESTKEY123',teamId:'ABCDE12345'}));
  writeFileSync(join(dir,'AuthKey_TESTKEY123.p8'),privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600});
  const requests=[];
  const push=appleProvider(dir,async (origin,headers,body)=>{
    requests.push({origin,headers,body});
    return requests.length===1 ? 200 : 410;
  });
  assert.equal(await push(registration,'{}','id'),'accepted');
  assert.equal(await push({...registration,environment:'development'},'{}','id'),'invalid');
  const {headers,origin}=requests[0];
  assert.equal(origin,'https://api.push.apple.com');
  assert.equal(requests[1].origin,'https://api.sandbox.push.apple.com');
  assert.equal(headers[':path'],'/3/device/'+registration.token);
  assert.equal(headers['apns-topic'],'dev.coderfleet.coderfleetMobile');
  assert.equal(headers['apns-push-type'],'alert');
  assert.equal(headers.authorization,requests[1].headers.authorization);
  const [header,claims,sig]=headers.authorization.slice('bearer '.length).split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header,'base64url')),{alg:'ES256',kid:'TESTKEY123'});
  assert.equal(JSON.parse(Buffer.from(claims,'base64url')).iss,'ABCDE12345');
  assert.ok(verify('sha256',Buffer.from(header+'.'+claims),{key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url')));
});

test('late rejection cannot remove a rotated token, duplicate waits are suppressed and 410 disables only that device', async t => {
  const { Apns } = await import('../dist/apns.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(),'cf-device-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const device = '123456789abc';
  const posted = [];
  let rejectOld;
  let live = [{key:'old',route:'task',label:'等你验收',id:'task1'}];
  const service = new Apns(dir, async ({token}, body) => {
    posted.push(JSON.parse(body));
    if(token === registration.token) return new Promise(resolve => { rejectOld=resolve; });
    return 'invalid';
  }, () => live, () => new Set([device]));
  service.register(device, registration);
  service.scan(live);
  assert.equal(posted.length,0);
  live=[{...live[0],key:'new'}];
  service.scan(live);
  service.scan(live);
  assert.equal(posted.length,1);
  assert.deepEqual(posted[0].cf,{profile:'phone1',kind:'task',id:'task1'});
  service.register(device, {...registration,token:'cc'.repeat(32)});
  rejectOld('invalid');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(service.status(device).enabled,true);
  service.scan([{...live[0], key:'newer'}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(service.status(device).enabled,false);
  assert.equal(posted.length,2);
});
