import crypto from 'node:crypto';

/**
 * Phone alerts (Web Push), written straight from the standards: the message is
 * locked for one phone (RFC 8291 + 8188) and signed by the shop (RFC 8292).
 * Free to send, and Google, Apple and Mozilla pass it on without reading it.
 */

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** The shop's signing key, as a private JWK. */
export type PushKey = crypto.JsonWebKey;

const hmac = (key: Buffer, data: Buffer) => crypto.createHmac('sha256', key).update(data).digest();
/** HKDF-Expand for up to 32 bytes, which is one round. */
const expand = (prk: Buffer, info: Buffer, length: number) => hmac(prk, Buffer.concat([info, Buffer.from([1])])).subarray(0, length);
const url64 = (data: Buffer | string) => Buffer.from(data).toString('base64url');

export function createPushKey(): PushKey {
  return crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
}

/** The public half, as browsers want it when someone turns alerts on. */
export function pushPublicKey(key: PushKey): string {
  return Buffer.concat([Buffer.from([4]), Buffer.from(key.x!, 'base64url'), Buffer.from(key.y!, 'base64url')]).toString('base64url');
}

/** Only the real push services. The address comes from a browser, so nothing else may ever be called. */
export function isPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 1000) return false;
  try {
    const { protocol, hostname, port, username } = new URL(value);
    return protocol === 'https:' && !port && !username &&
      (hostname === 'fcm.googleapis.com' || hostname === 'web.push.apple.com' || hostname.endsWith('.push.apple.com') ||
        hostname === 'updates.push.services.mozilla.com' || hostname.endsWith('.notify.windows.com'));
  } catch {
    return false;
  }
}

export function isPushTarget(value: { endpoint?: unknown; p256dh?: unknown; auth?: unknown }): value is PushTarget {
  if (!isPushEndpoint(value.endpoint) || typeof value.p256dh !== 'string' || typeof value.auth !== 'string') return false;
  const point = Buffer.from(value.p256dh, 'base64url');
  return point.length === 65 && point[0] === 4 && Buffer.from(value.auth, 'base64url').length === 16;
}

export function encryptPush(message: string, target: PushTarget): Buffer {
  const phoneKey = Buffer.from(target.p256dh, 'base64url');
  const once = crypto.createECDH('prime256v1');
  const onceKey = once.generateKeys();
  const shared = once.computeSecret(phoneKey);
  const input = expand(hmac(Buffer.from(target.auth, 'base64url'), shared), Buffer.concat([Buffer.from('WebPush: info\0'), phoneKey, onceKey]), 32);
  const salt = crypto.randomBytes(16);
  const prk = hmac(salt, input);
  const cipher = crypto.createCipheriv('aes-128-gcm', expand(prk, Buffer.from('Content-Encoding: aes128gcm\0'), 16), expand(prk, Buffer.from('Content-Encoding: nonce\0'), 12));
  const locked = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(message), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([onceKey.length]), onceKey, locked]);
}

function signature(endpoint: string, key: PushKey, contact: string): string {
  const head = url64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = url64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact }));
  const signed = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key: crypto.createPrivateKey({ key, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claims}.${url64(signed)}, k=${pushPublicKey(key)}`;
}

/** 'gone': the phone turned alerts off, so forget it. */
export async function sendPush(target: PushTarget, message: string, key: PushKey, contact: string): Promise<'sent' | 'gone' | 'failed'> {
  const response = await fetch(target.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', TTL: '86400', Urgency: 'high', Authorization: signature(target.endpoint, key, contact) },
    body: new Uint8Array(encryptPush(message, target)),
    signal: AbortSignal.timeout(8000)
  });
  if (response.ok) return 'sent';
  return response.status === 404 || response.status === 410 ? 'gone' : 'failed';
}
