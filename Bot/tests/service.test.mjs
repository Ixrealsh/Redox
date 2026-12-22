import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

test('independent bot process serves authenticated MCP tools using website HTTP data', async () => {
  const store = createServer((req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${'s'.repeat(40)}`);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ total: 1, products: [{ name: 'Live shirt' }] }));
  });
  await new Promise(resolve => store.listen(0, '127.0.0.1', resolve));
  const child = spawn(process.execPath, ['--import', './tests/fake-telegram.mjs', 'server.mjs'], { cwd: new URL('..', import.meta.url), env: { ...process.env, RENDER: '', PORT: '0', BOT_ENABLED: 'true', BOT_ACCESS_SECRET: 'b'.repeat(40), STORE_INTEGRATION_SECRET: 's'.repeat(40), STORE_URL: `http://127.0.0.1:${store.address().port}`, BOT_STATE_FILE: './data/service-test.json', BRAIN_STATE_FILE: ':memory:', DATABASE_URL: '', TELEGRAM_BOT_TOKEN: 'fake', TELEGRAM_ADMIN_IDS: '7', STORE_BOT_SECRET: 's'.repeat(40), AI_MODEL: 'configured-model', AI_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'test-key' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const client = new Client({ name: 'test', version: '1' });
  try {
    // Other start-up lines (Telegram, memory) may come first.
    let out = '';
    while (!/listening on \d+/.test(out)) out += (await once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) }))[0];
    const port = Number(/listening on (\d+)/.exec(out)[1]);
    const url = new URL(`http://127.0.0.1:${port}/mcp`);
    assert.equal((await fetch(url, { method: 'POST' })).status, 401);
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${'b'.repeat(40)}` } } }));
    assert.equal((await client.listTools()).tools.length, 2);
    const result = await client.callTool({ name: 'search_products', arguments: {} });
    assert.equal(JSON.parse(result.content[0].text).products[0].name, 'Live shirt');
  } finally {
    await client.close();
    child.kill();
    await new Promise(resolve => store.close(resolve));
  }
});
