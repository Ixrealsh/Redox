import { existsSync } from 'node:fs';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { storeRequest } from './assistant.mjs';
import { searchStore } from './store-client.mjs';
import { generateReply } from './ai-provider.mjs';
import { errorMessage } from './errors.mjs';

const envFile = new URL('./.env', import.meta.url);
if (!process.env.RENDER && existsSync(envFile)) process.loadEnvFile(envFile);
let failures = 0;
async function check(label, task) {
  try { await task(); console.log(`PASS ${label}`); }
  catch (error) { failures++; console.error(`FAIL ${label}: ${errorMessage(error)}`); }
}
const config = { storeUrl: process.env.STORE_URL, storeSecret: process.env.STORE_INTEGRATION_SECRET, botSecret: process.env.STORE_BOT_SECRET };
await check('Persistent state directory', async () => {
  const file = resolve(process.env.BOT_STATE_FILE || './data/telegram-state.json');
  await mkdir(dirname(file), { recursive: true });
  const probe = `${file}.check-${process.pid}`;
  await writeFile(probe, 'ok', { mode: 0o600 }); await unlink(probe);
});
await check('Bot memory database (DATABASE_URL, or a local file)', async () => {
  const { openBrain } = await import('./brain.mjs');
  const brain = await openBrain(process.env, { flushMs: -1 });
  const st = await brain.stats();
  await brain.close();
  console.log(`     ${st.store}: ${st.knowledge} knowledge notes, ${st.openQuestions} open questions, ${st.customers30d} customers this month`);
});
await check('Website catalogue and read secret', () => searchStore(config));
await check('Website admin tools for the bot', () => storeRequest(config, '/api/integrations/admin?view=orders&range=today&limit=1'));
await check('Website integration and write secret', () => storeRequest(config, '/api/integrations/info'));
await check('Telegram token and mode', async () => {
  for (const method of ['getMe', 'getWebhookInfo']) {
    const r = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, { signal: AbortSignal.timeout(15000) });
    const result = await r.json();
    if (!result.ok) throw new Error('Telegram configuration');
    // A webhook means the server copy (Render) owns Telegram: fine there, but this computer must not poll.
    if (method === 'getWebhookInfo' && result.result.url) {
      if (!process.env.RENDER && process.env.TELEGRAM_MODE !== 'webhook') throw new Error('Telegram is in webhook mode (the Render bot owns it). Do not start Telegram on this computer.');
      if (result.result.last_error_message) throw new Error('Telegram webhook error: ' + result.result.last_error_message);
    }
  }
});
if (process.env.KAPSO_ENABLED === 'true' || process.env.KAPSO_API_KEY) {
  const { listNumbers, listWebhooks, phoneNumberIds, webhookUrl } = await import('./kapso-api.mjs');
  await check('Kapso API key and phone numbers', async () => {
    const numbers = await listNumbers(process.env);
    const ids = phoneNumberIds(process.env);
    if (!ids.length) throw new Error('Set KAPSO_PHONE_NUMBER_ID (npm run kapso:check lists them).');
    const missing = ids.filter(id => !numbers.some(n => String(n.phone_number_id) === id));
    if (missing.length) throw new Error('Not in this Kapso project: ' + missing.join(', '));
  });
  await check('Kapso webhook delivers replies to this bot', async () => {
    const url = webhookUrl(process.env);
    for (const id of phoneNumberIds(process.env)) {
      const hooks = (await listWebhooks(process.env, id)).filter(h => h.active !== false && h.url.endsWith('/webhooks/kapso'));
      if (!hooks.length) throw new Error(`No active receiver for number ending ${id.slice(-4)}. Run npm run kapso:register.`);
      if (url && !hooks.some(h => h.url === url)) throw new Error(`Number ending ${id.slice(-4)} sends to ${new URL(hooks[0].url).host}, not ${new URL(url).host}. Run npm run kapso:register.`);
    }
  });
}
if (process.argv.includes('--ai')) await check('AI generation and quota', () => generateReply({ message: 'Reply with Ready.', storeContext: {} }));
console.log('Checks create no orders and send no Telegram or WhatsApp messages.');
process.exitCode = failures ? 1 : 0;
