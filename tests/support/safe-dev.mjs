/**
 * Runs the whole site on a throwaway database, with nothing connected to the
 * live shop: `node tests/support/safe-dev.mjs [port]`. Everything is gone when it stops.
 * Sign in to /admin with owner@example.test and the password it prints.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serveLocalDb } from './local-db.mjs';
import { createProductsTable, seedOrders, seedProducts } from './seed.mjs';
import { loadSrc } from './load-src.mjs';

const port = process.argv[2] || '3111';
const { db, port: dbPort } = await serveLocalDb(0);
// Only ever opens this throwaway copy on this computer.
const password = 'safe-owner-2026';
/** Optional: a copy of the shop's public products, for realistic screens (dist/ is never committed). */
const products = fileURLToPath(new URL('../../dist/safe-products.json', import.meta.url));

const blank = ['RELAY_API_KEY', 'RELAY_WEBHOOK_SECRET', 'BOT_URL', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'NEXTAUTH_SECRET', 'STORE_INTEGRATION_SECRET', 'WHATSAPP_TOOL_SECRET'];
const env = {
  ...process.env,
  ...Object.fromEntries(blank.map((name) => [name, ''])),
  DATABASE_URL: 'postgres://safe:safe@local.redox.test/safe',
  SAFE_DB_PORT: String(dbPort),
  SAFE_OWNER_PASSWORD: password,
  ADMIN_EMAIL: 'owner@example.test',
  ADMIN_PHONE_NUMBER: '0240000099',
  CRON_SECRET: randomBytes(16).toString('hex'),
  STORE_BOT_SECRET: randomBytes(32).toString('hex'),
  PAYSTACK_SECRET_KEY: 'sk_test_safe_mode_only',
  NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY: 'pk_test_safe_mode_only',
  HUBTEL_CLIENT_ID: 'safe', HUBTEL_CLIENT_SECRET: 'safe', HUBTEL_SENDER_ID: 'SafeMode',
  NEXT_PUBLIC_SITE_URL: `http://localhost:${port}`,
  NEXT_TELEMETRY_DISABLED: '1',
  NODE_OPTIONS: `--import ${new URL('./safe-fetch.mjs', import.meta.url).href}`
};

// The site makes its own order tables; do it here first so sample orders can go in.
Object.assign(process.env, { DATABASE_URL: env.DATABASE_URL, SAFE_DB_PORT: env.SAFE_DB_PORT });
await import('./safe-fetch.mjs');
await createProductsTable(db);
await seedProducts(db, process.env.SAFE_PRODUCTS !== 'test' && existsSync(products) ? JSON.parse(readFileSync(products, 'utf8')) : undefined);
loadSrc();
const { getDbOrders } = await import('../../src/lib/catalog-db.ts');
await getDbOrders();
await seedOrders(db);

console.log(`Safe mode: http://localhost:${port}/admin  owner@example.test  ${password}`);
const next = fileURLToPath(new URL('../../node_modules/next/dist/bin/next', import.meta.url));
// SAFE_START=build makes the production site against this copy; SAFE_START=built runs it.
const mode = { build: ['build', '--webpack'], built: ['start', '-p', port] }[process.env.SAFE_START] ?? ['dev', '--webpack', '-p', port];
const child = spawn(process.execPath, [next, ...mode], { env, stdio: 'inherit', cwd: fileURLToPath(new URL('../../', import.meta.url)) });
const stop = () => child.kill();
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
child.on('exit', (code) => process.exit(code ?? 0));
