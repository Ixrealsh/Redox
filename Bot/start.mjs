import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const envPath = join(dirname(fileURLToPath(import.meta.url)), '.env');

// Local development uses the ignored .env file. Render injects variables from
// its Environment dashboard, so a missing .env file is expected in production.
if (!process.env.RENDER && existsSync(envPath)) process.loadEnvFile(envPath);

await import('./server.mjs');
