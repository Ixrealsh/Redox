import { createHmac, timingSafeEqual } from 'node:crypto';

export function authorizeBot(request: Request) {
  const secret = process.env.STORE_BOT_SECRET;
  if (!secret || secret.length < 32) return Response.json({ error: 'Bot integration unavailable' }, { status: 503 });
  const actual = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from(`Bearer ${secret}`);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
}

export function signBotQuote(value: unknown) {
  const payload = Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${payload}.${createHmac('sha256', process.env.STORE_BOT_SECRET!).update(payload).digest('base64url')}`;
}

export function readBotQuote(token: string) {
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) throw new Error('Invalid confirmation');
  const expected = createHmac('sha256', process.env.STORE_BOT_SECRET!).update(payload).digest();
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error('Invalid confirmation');
  const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (!Number.isFinite(value.expires) || value.expires < Date.now()) throw new Error('Order preview expired. Prepare it again.');
  return value;
}
