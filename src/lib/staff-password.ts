import crypto from 'node:crypto';

/**
 * Passwords of the people on the team. Only a slow, salted hash is stored, so
 * nobody (the main admin included) can ever read a password back.
 */

// OWASP's scrypt settings for 32 MB of memory per try.
const N = 2 ** 15;
const R = 8;
const P = 3;
const KEY_LENGTH = 32;
const MAX_MEMORY = 64 * 1024 * 1024;

const derive = (password: string, salt: Buffer, n = N, r = R, p = P) =>
  new Promise<Buffer>((resolve, reject) => {
    // The same letters typed on two keyboards can be stored differently; NFKC makes them equal.
    crypto.scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, { N: n, r, p, maxmem: MAX_MEMORY }, (error, key) => (error ? reject(error) : resolve(key)));
  });

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [kind, n, r, p, salt, key] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !key) return false;
  const expected = Buffer.from(key, 'base64');
  const actual = await derive(password, Buffer.from(salt, 'base64'), Number(n), Number(r), Number(p));
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

let decoy: Promise<string> | null = null;
/** Takes as long as a real check, so the answer's speed never says whether an email exists. */
export async function pretendToCheck(password: string): Promise<false> {
  decoy ??= hashPassword(crypto.randomBytes(12).toString('hex'));
  await checkPassword(password, await decoy);
  return false;
}

/** 256 random bits: the secret inside a sign-in cookie or an invite link. */
export const newSecret = (): string => crypto.randomBytes(32).toString('base64url');
/** What the database keeps instead of the secret. */
export const hashSecret = (secret: string): string => crypto.createHash('sha256').update(secret).digest('hex');
export const looksLikeSecret = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
