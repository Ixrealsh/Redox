import { randomBytes } from 'node:crypto';
import { createLocalDb } from './local-db.mjs';
import { fakeModule, loadSrc } from './load-src.mjs';
import { createProductsTable, seedProducts } from './seed.mjs';

/**
 * The real admin routes on a throwaway database, driven like a browser would:
 * each `browser()` keeps its own cookies. Outside services are recorded, never called.
 */
export const OWNER = { email: 'owner@example.test', password: 'owner-password-1' };
export const SITE = 'http://shop.test';

export async function openAdmin() {
  Object.assign(process.env, {
    DATABASE_URL: 'postgres://t:t@local.redox.test/t', ADMIN_EMAIL: OWNER.email, ADMIN_PHONE_NUMBER: '0240000099', NEXT_PUBLIC_SITE_URL: SITE,
    HUBTEL_CLIENT_ID: 'test', HUBTEL_CLIENT_SECRET: 'test', HUBTEL_SENDER_ID: 'Test', PAYSTACK_SECRET_KEY: 'sk_test_nothing', STORE_BOT_SECRET: randomBytes(32).toString('hex'), CRON_SECRET: ''
  });
  delete process.env.RELAY_API_KEY;
  const { db, answer } = await createLocalDb();
  const out = { sms: [], push: [], other: [] };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input?.url ?? input));
    if (url.hostname.endsWith('.redox.test')) { const result = await answer(JSON.parse(init.body)); return json(result.body, result.status); }
    if (url.hostname === 'identitytoolkit.googleapis.com') {
      const { email, password } = JSON.parse(init.body);
      return email === OWNER.email && password === OWNER.password ? json({ email }) : json({ error: { message: 'INVALID_LOGIN_CREDENTIALS' } }, 400);
    }
    if (url.hostname === 'smsc.hubtel.com') { out.sms.push(JSON.parse(init.body)); return json({ status: 0, messageId: 'x' }, 201); }
    if (url.hostname === 'fcm.googleapis.com') { out.push.push({ url: url.href, body: init.body }); return new Response(null, { status: 201 }); }
    if (url.hostname === 'api.paystack.co') return json({ status: false, message: 'Transaction reference not found' }, 404);
    out.other.push(url.href);
    throw new Error(`Not reachable in tests: ${url.hostname}`);
  };

  const s = (globalThis[Symbol.for('redox.admin')] = { jar: new Map(), headers: new Headers(), after: [] });
  const fake = (body) => fakeModule('redox.admin', body);
  const hooks = loadSrc({
    'next/headers': fake('export const cookies = async () => ({ get: (name) => (s.jar.has(name) ? { name, value: s.jar.get(name) } : undefined) }); export const headers = async () => s.headers;'),
    'next/server': fake(`
      export class NextResponse extends Response {
        cookies = { set: (name, value, options = {}) => { s.set.push({ name, value, options }); } };
        static json(data, init = {}) { return new NextResponse(JSON.stringify(data), { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } }); }
      }
      export const after = (work) => { s.after.push(work); };
    `),
    'next/cache': fake('export const revalidatePath = () => {};'),
    'next/navigation': fake('export const redirect = (to) => { throw Object.assign(new Error("redirect"), { to }); };')
  });
  await createProductsTable(db);
  await seedProducts(db);

  const routes = new Map();
  const route = async (path) => {
    if (!routes.has(path)) routes.set(path, await import(new URL(`../../src/app/api/${path}/route.ts`, import.meta.url).href));
    return routes.get(path);
  };

  /** Runs what the site leaves for after the answer (alerts, riders). */
  const settle = async () => { while (s.after.length) await s.after.shift()(); await new Promise((resolve) => setTimeout(resolve, 5)); };

  function browser({ ip = '10.0.0.1', agent = 'Mozilla/5.0 (Linux; Android 14) Chrome/140 Safari/537' } = {}) {
    const jar = new Map();
    /** `path` is the folder under app/api; `id` fills a [id] folder. */
    const send = async (method, path, { body, id, query = '', origin = SITE, headers = {} } = {}) => {
      const request = new Request(`${SITE}/api/${path}${query}`, {
        method, headers: { host: 'shop.test', 'x-forwarded-for': ip, 'user-agent': agent, ...(origin ? { origin } : {}), ...(body === undefined || body instanceof FormData ? {} : { 'content-type': 'application/json' }), ...headers },
        ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) })
      });
      Object.assign(s, { jar, headers: new Headers({ host: 'shop.test', ...(origin ? { origin } : {}) }), set: [] });
      const handler = (await route(path))[method];
      const response = await handler(request, { params: Promise.resolve({ id }) });
      for (const { name, value, options } of s.set) { if (value) jar.set(name, value); else jar.delete(name); jar.last = options; }
      const text = await response.text();
      return { status: response.status, ...(text ? JSON.parse(text) : {}) };
    };
    return { jar, send, post: (path, body, more) => send('POST', path, { body, ...more }), signIn: (email, password) => send('POST', 'admin/login', { body: { email, password } }) };
  }

  return { db, out, browser, settle, hooks, load: (name) => import(new URL(`../../src/lib/${name}.ts`, import.meta.url).href) };
}

/** Invites someone and joins as them, the whole way through the real routes. */
export async function hire(owner, browser, { email, name = 'Ama Worker', phone = '0241234567', password = 'good-pass-77', permissions }) {
  const { link } = await owner.post('admin/team/invites', { email, permissions });
  const secret = link.split('#')[1];
  const joined = await browser.post('admin/join', { action: 'accept', secret, email, name, phone, password });
  if (joined.status !== 200) throw new Error(joined.error);
  const entered = await browser.signIn(email, password);
  if (entered.status !== 200) throw new Error(entered.error);
  return { secret, password };
}
