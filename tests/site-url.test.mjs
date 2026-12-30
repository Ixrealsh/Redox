import assert from 'node:assert/strict';
import test from 'node:test';
import { hire, openAdmin, OWNER } from './support/admin-site.mjs';

const { db, browser, load } = await openAdmin();
const { resolveSiteUrl } = await load('site-url');
const LIVE = 'https://redoxdesignx.com';

/** Runs with the settings of a server, then puts the old ones back. */
async function on(settings, work) {
  const before = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  try { return await work(); } finally { for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
}
const asked = (host) => new Request(`https://${host}/api/x`, { headers: { host, 'x-forwarded-host': host } });

test('the live shop always links to its own address, whatever the setting says', async () => {
  for (const NEXT_PUBLIC_SITE_URL of ['https://redoxdesign.com', 'redoxdesignx', '', 'https://redoxdesignx.com/', 'https://evil.example']) {
    await on({ NODE_ENV: 'production', NEXT_PUBLIC_SITE_URL, VERCEL_URL: 'redox-abc.vercel.app' }, () => {
      assert.equal(resolveSiteUrl(), LIVE, NEXT_PUBLIC_SITE_URL);
      assert.equal(resolveSiteUrl(asked('evil.example')), LIVE);
    });
  }
});

test('a test copy links to itself', async () => {
  await on({ NODE_ENV: 'production', NEXT_PUBLIC_SITE_URL: 'http://localhost:3111/' }, () => assert.equal(resolveSiteUrl(), 'http://localhost:3111'));
  await on({ NODE_ENV: 'development', NEXT_PUBLIC_SITE_URL: 'https://redoxdesign.com' }, () => assert.equal(resolveSiteUrl(new Request('http://localhost:3000/x', { headers: { host: 'localhost:3000' } })), 'http://localhost:3000'));
});

test('an invite and a new password link open on the live shop, and work', async () => {
  const owner = browser();
  await owner.signIn(OWNER.email, OWNER.password);
  await on({ NODE_ENV: 'production', NEXT_PUBLIC_SITE_URL: 'https://redoxdesign.com' }, async () => {
    const { link } = await owner.post('admin/team/invites', { email: 'ama@example.test', permissions: ['orders_pack'] });
    assert.match(link, /^https:\/\/redoxdesignx\.com\/admin\/join#[\w-]{40,}$/);
    // The secret in it still lets exactly that person in.
    await hire(owner, browser({ ip: '10.3.0.1' }), { email: 'esi@example.test', permissions: ['orders_pack'] });
    const [{ id }] = (await db.query("SELECT id FROM admin_members WHERE email = 'esi@example.test'")).rows;
    const fresh = await owner.send('POST', 'admin/team/[id]', { id, body: { action: 'new-password' } });
    assert.match(fresh.link, /^https:\/\/redoxdesignx\.com\/admin\/join#[\w-]{40,}$/);
  });
});
