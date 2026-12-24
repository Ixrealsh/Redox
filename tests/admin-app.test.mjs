import assert from 'node:assert/strict';
import test from 'node:test';
import { adminAppIconUrl, buildAdminManifest, ADMIN_MANIFEST_PATH } from '../src/lib/admin-app.ts';

test('the installed app opens the admin console, never the shop', () => {
  const manifest = buildAdminManifest('https://redoxdesignx.com');
  assert.equal(manifest.start_url, '/admin');
  assert.equal(manifest.scope, '/admin');
  assert.equal(manifest.id, '/admin');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.prefer_related_applications, false, 'true would stop browsers offering the install');
  assert.deepEqual(manifest.related_applications, [{ platform: 'webapp', url: 'https://redoxdesignx.com/admin/app.webmanifest' }]);
  assert.equal(ADMIN_MANIFEST_PATH, '/admin/app.webmanifest');
});

test('the admin app has the icons phones need to install it', () => {
  const { icons } = buildAdminManifest('https://redoxdesignx.com');
  assert.ok(icons.some((icon) => icon.sizes === '192x192' && icon.purpose === 'any'));
  assert.ok(icons.some((icon) => icon.sizes === '512x512' && icon.purpose === 'any'));
  assert.ok(icons.some((icon) => icon.sizes === '512x512' && icon.purpose === 'maskable'));
  assert.match(adminAppIconUrl('apple'), /^\/admin\/app-icon\/apple\?v=\d+$/);
});
