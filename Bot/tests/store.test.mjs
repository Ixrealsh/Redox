import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { searchStore } from '../store-client.mjs';
test('fetches fresh authenticated data and fails closed on outage', async () => {
  let quantity = 3, status = 200;
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer test-secret');
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ products: [{ quantity }], total: 1 }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const config = { storeUrl: `http://127.0.0.1:${server.address().port}`, storeSecret: 'test-secret' };
  try {
    assert.equal((await searchStore(config)).products[0].quantity, 3);
    quantity = 0;
    assert.equal((await searchStore(config)).products[0].quantity, 0);
    status = 503;
    await assert.rejects(searchStore(config), /unavailable/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
