import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { connect, type ClientHttp2Session } from 'node:http2';
import { join } from 'node:path';
import type { ApplePush } from './apns.js';

type Transport = (origin: string, headers: Record<string,string>, body: string) => Promise<number>;

// Reuse HTTP/2 sessions within this provider only. A stalled stream cannot tie up future sends.
function transport(): Transport {
  const sessions = new Map<string,ClientHttp2Session>();
  function session(origin: string) {
    const existing = sessions.get(origin);
    if (existing && !existing.closed && !existing.destroyed) return existing;
    const client = connect(origin);
    sessions.set(origin,client);
    client.on('error', () => client.destroy());
    client.on('goaway', () => client.close());
    client.setTimeout(60_000, () => client.destroy());
    client.unref();
    return client;
  }
  return (origin,headers,body) => new Promise(resolve => {
    const stream = session(origin).request(headers);
    let status = 0;
    const timer = setTimeout(() => { stream.destroy(); resolve(0); }, 10_000);
    stream.once('response', h => { status = h[':status'] ?? 0; });
    stream.once('error', () => resolve(0));
    stream.once('close', () => { clearTimeout(timer); resolve(status); });
    stream.resume();
    stream.end(body);
  });
}

const encode = (object: object) => Buffer.from(JSON.stringify(object)).toString('base64url');

// Only local files under the backend state directory. Neither a paired device nor a project may choose a key or a host.
export function appleProvider(directory: string, post = transport()): ApplePush | undefined {
  try {
    const { teamId, keyId } = JSON.parse(readFileSync(join(directory,'apns.json'),'utf8'));
    if (![teamId,keyId].every(v => typeof v === 'string' && /^[A-Z0-9]{10}$/.test(v))) return;
    const path = join(directory,'AuthKey_' + keyId + '.p8');
    if (process.platform !== 'win32' && (statSync(path).mode & 0o077)) return;
    const key = createPrivateKey(readFileSync(path));
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return;
    let jwt = '', issued = 0;
    return async (device, body, collapse) => {
      const now = Math.floor(Date.now()/1000);
      if (!jwt || now < issued || now - issued >= 2700) {
        const message = encode({alg:'ES256',kid:keyId}) + '.' + encode({iss:teamId,iat:now});
        const signature = sign('sha256',Buffer.from(message),{ key, dsaEncoding:'ieee-p1363' });
        jwt = message + '.' + signature.toString('base64url');
        issued = now;
      }
      const origin = device.environment === 'development' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
      const status = await post(origin, {
        ':method': 'POST', ':path': '/3/device/' + device.token,
        authorization: 'bearer ' + jwt, 'apns-topic': 'dev.coderfleet.coderfleetMobile',
        'apns-push-type': 'alert', 'apns-priority': '10', 'apns-collapse-id': collapse,
        'apns-expiration': String(now+300), 'content-type': 'application/json',
      },body);
      return status === 200 ? 'accepted' : status === 410 ? 'invalid' : 'failed';
    };
  } catch { return undefined; }
}
