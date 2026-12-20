import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
const state = globalThis[Symbol.for('redox.catalogTest')] = { fail: false };
const data = body => `data:text/javascript,${encodeURIComponent(body)}`;
const mocks = {
  '@/lib/db': data('export const isDbConfigured = true;'),
  '@/lib/site-url': data("export const resolveSiteUrl = () => 'https://shop.example';"),
  '@/lib/catalog-db': data(`export async function getVisibleDbProducts() {
    if (globalThis[Symbol.for('redox.catalogTest')].fail) throw new Error('offline');
    return [{ name: 'Shirt', slug: 'shirt', category: 'tops', colors: [], description: '', price: 100, variants: [{ size: 'M', color: 'Black', inventory: 0 }] }, { name: 'Secret', visibility: 'hidden' }];
  }`),
};
const hooks = registerHooks({ resolve(s, c, next) {
  if (mocks[s]) return { url: mocks[s], shortCircuit: true };
  if (s.startsWith('@/')) return { url: new URL(`../src/${s.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
  return next(s, c);
} });
const { GET } = await import('../src/app/api/integrations/catalog/route.ts');
hooks.deregister();
process.env.STORE_INTEGRATION_SECRET = 'test-secret-'.repeat(4);
const request = (query = '', token = process.env.STORE_INTEGRATION_SECRET) => new Request(`http://localhost/api/integrations/catalog${query}`, { headers: { authorization: `Bearer ${token}` } });
test('protects catalogue, excludes hidden products and fails closed', async () => {
  assert.equal((await GET(request('', 'bad'))).status, 401);
  const response = await GET(request());
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  assert.equal(body.products.length, 1);
  assert.equal(body.products[0].variants[0].available, false);
  assert.equal('inventory' in body.products[0].variants[0], false);
  assert.equal((await GET(request('?offset=-1'))).status, 400);
  state.fail = true;
  assert.equal((await GET(request())).status, 503);
});
