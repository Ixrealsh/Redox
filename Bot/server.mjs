import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { searchStore } from './store-client.mjs';
import { startTelegram, TELEGRAM_PATH } from './telegram.mjs';
import { configuredModels } from './ai-provider.mjs';
import { describeError, logError } from './errors.mjs';
import { conversationMessages, recentConversations, ensureWebhook, webhookUrl, WEBHOOK_PATH } from './kapso-api.mjs';
import { openBrain } from './brain.mjs';
import { ADMIN_PATH, adminHandler, publicBaseUrl } from './admin-api.mjs';
import { startLearner } from './learner.mjs';
import { storeRequest } from './assistant.mjs';

const config = { storeUrl: process.env.STORE_URL, storeSecret: process.env.STORE_INTEGRATION_SECRET, botSecret: process.env.STORE_BOT_SECRET };
const accessSecret = process.env.BOT_ACCESS_SECRET;
if (!config.storeUrl || !config.storeSecret || config.storeSecret.length < 32) throw new Error('Set STORE_URL and STORE_INTEGRATION_SECRET (at least 32 characters).');
const target = new URL(config.storeUrl);
if (process.env.RENDER && (target.protocol !== 'https:' || ['localhost', '127.0.0.1'].includes(target.hostname))) throw new Error('Render STORE_URL must be your public HTTPS website, not localhost.');
if (process.env.RENDER && !process.env.BOT_STATE_FILE?.startsWith('/var/data/')) throw new Error('Mount a persistent disk at /var/data and set BOT_STATE_FILE=/var/data/telegram-state.json.');
if (target.protocol !== 'https:' && !(target.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(target.hostname))) throw new Error('STORE_URL must use HTTPS except on localhost');
if (process.env.BOT_ENABLED === 'true') {
  const provider = (process.env.AI_PROVIDER || '').toLowerCase();
  if (!['claude', 'gemini', 'modelflare'].includes(provider)) throw new Error('Set AI_PROVIDER=modelflare, claude or gemini.');
  if (provider === 'claude' && !process.env.ANTHROPIC_API_KEY) throw new Error('Set ANTHROPIC_API_KEY for Claude.');
  if (provider === 'gemini' && !process.env.GEMINI_API_KEY) throw new Error('Set GEMINI_API_KEY for Gemini.');
  if (provider === 'modelflare' && !process.env.MODELFLARE_API_KEY) throw new Error('Set MODELFLARE_API_KEY for ModelFlare.');
  for (const name of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_ADMIN_IDS', 'STORE_BOT_SECRET', ...(provider === 'modelflare' ? [] : ['AI_MODEL'])]) if (!process.env[name]) throw new Error(`Set ${name} to enable Telegram.`);
  if (!/^\d+(,\s*\d+)*$/.test(process.env.TELEGRAM_ADMIN_IDS)) throw new Error('TELEGRAM_ADMIN_IDS must contain numeric user IDs.');
  if (config.botSecret.length < 32) throw new Error('STORE_BOT_SECRET must be at least 32 characters.');
}
if (process.env.KAPSO_ENABLED === 'true' && !configuredModels().length) {
  throw new Error('WhatsApp needs an AI model. Set AI_MODEL with GEMINI_API_KEY or ANTHROPIC_API_KEY, or MODELFLARE_API_KEY.');
}
process.on('unhandledRejection', error => logError('unhandled', error));
// Long-term memory, knowledge, training questions and switches (Neon Postgres or a local file).
// Who the bot attends to is kept there too. If it still cannot be reached after a few tries, WhatsApp stays
// quiet: a bot the team switched off must never come back on because the database was slow at a restart.
let brain;
if (process.env.BOT_ENABLED === 'true' || process.env.KAPSO_ENABLED === 'true') {
  for (let attempt = 1; !brain && attempt <= 4; attempt++) {
    try { brain = await openBrain(process.env); }
    catch (error) {
      console.error(`[brain] could not open the database (try ${attempt} of 4):`, describeError(error));
      if (attempt < 4) await new Promise(r => setTimeout(r, 3000 * attempt));
    }
  }
  if (!brain) console.error('[brain] NOT AVAILABLE: WhatsApp answers stay OFF until the bot restarts with its database.');
}
// WhatsApp alerts go to the Telegram admins once Telegram is running.
let notifyAdmins = async () => {};
const whatsapp = process.env.KAPSO_ENABLED === 'true'
  ? (await import('./kapso.mjs')).openKapso(config, process.env, { brain, notify: event => notifyAdmins(event),
    fallbackSettings: { whatsapp: 'off' },
    // Replies arrive at a person's typing pace, with "typing…" showing. KAPSO_TYPING_MS=0 answers at once.
    typingMs: Number(process.env.KAPSO_TYPING_MS ?? 40),
    // A chat the bot has no record of is read back from WhatsApp, so it continues instead of starting over.
    fetchHistory: (phoneNumberId, phone, conversationId) => conversationMessages(process.env, phoneNumberId, phone, 20, undefined, conversationId),
    // Everyone who wrote lately, people with a hidden number included.
    fetchChats: phoneNumberId => recentConversations(process.env, phoneNumberId) }) : undefined;
void whatsapp?.sync();
let stopTelegram = () => {};
// A Telegram outage at boot must not take WhatsApp down with it: retry in the background.
// (Except when a server copy owns Telegram: a computer then leaves it alone.)
async function bootTelegram() {
  try {
    stopTelegram = await startTelegram(config, process.env, whatsapp, brain);
    if (stopTelegram.notify) notifyAdmins = stopTelegram.notify;
  } catch (error) {
    logError('telegram startup', error);
    if (!/Remove the existing Telegram webhook|needs the bot’s public address/.test(error.message)) setTimeout(bootTelegram, 60000).unref();
  }
}
if (process.env.BOT_ENABLED === 'true') await bootTelegram();
// The website's admin panel (Bot → Inbox, Teach, Settings) reaches the bot here, signed with STORE_BOT_SECRET.
// Self-learning: a couple of finished chats every few minutes when quiet, plus the website's order data daily.
const learner = startLearner({ brain, whatsapp, config, request: storeRequest });
const admin = adminHandler({ secret: config.botSecret, whatsapp, brain, learner });
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname.replace(/\/+$/, '') || '/';
  if (path === ADMIN_PATH) return admin(req, res).catch(error => { logError('admin api', error); if (!res.headersSent) res.writeHead(500).end(); });
  if (path === WEBHOOK_PATH) {
    if (req.method === 'POST' && whatsapp) return whatsapp.webhook(req, res);
    // GET lets you check from a browser that the public URL reaches this bot.
    res.writeHead(whatsapp ? (req.method === 'POST' ? 405 : 200) : 503, { 'content-type': 'text/plain' });
    res.end(whatsapp ? 'REDOX WhatsApp webhook is ready.' : 'WhatsApp is switched off (KAPSO_ENABLED is not true).');
    return;
  }
  // Telegram's admin panel (webhook mode). 503 until it is ready: Telegram tries again.
  if (path === TELEGRAM_PATH) {
    if (stopTelegram.webhook) return stopTelegram.webhook(req, res).catch(error => { logError('telegram webhook', error); if (!res.headersSent) res.writeHead(500).end(); });
    res.writeHead(503).end();
    return;
  }
  if (path === '/health' && req.method === 'GET') { res.writeHead(200); res.end('ok'); return; }
  if (path !== '/mcp' || req.method !== 'POST') { res.writeHead(404); res.end(); return; }
  if (!accessSecret || accessSecret.length < 32) { res.writeHead(503); res.end('MCP access is not configured'); return; }
  const actual = Buffer.from(req.headers.authorization || '');
  const expected = Buffer.from(`Bearer ${accessSecret}`);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) { res.writeHead(401); res.end(); return; }
  if (process.env.BOT_ENABLED !== 'true') { res.writeHead(503); res.end('Bot paused'); return; }
  const mcp = new McpServer({ name: 'redox-telegram-bot', version: '1.0.0' });
  const result = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
  mcp.registerTool('search_products', { description: 'Fetch current products, stock by size and colour, prices in GHS, care and wholesale from the live website. No reservation is made.', inputSchema: { query: z.string().max(150).default(''), offset: z.number().int().min(0).max(10000).default(0) } }, async ({ query, offset }) => result(await searchStore(config, query, offset)));
  mcp.registerTool('store_policies', { description: 'Read approved store policies. Missing information must be referred to a human.', inputSchema: {} }, async () => result({ policies: await readFile(new URL('./policies.md', import.meta.url), 'utf8'), supportContact: process.env.SUPPORT_CONTACT || 'Not configured', checkout: new URL('/shop', config.storeUrl).href }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { void mcp.close(); });
  try { await mcp.connect(transport); await transport.handleRequest(req, res); }
  catch { if (!res.headersSent) res.writeHead(500); res.end(); }
});
server.requestTimeout = 30000;
server.listen(Number(process.env.PORT || 3200), process.env.RENDER ? '0.0.0.0' : (process.env.HOST || '127.0.0.1'), () => {
  console.log('REDOX bot service listening on', server.address().port);
  if (brain) console.log('[brain] memory and knowledge:', brain.label);
  if (whatsapp) void registerWebhook();
  void announceAddress();
});

// Tells the admin panel where this bot answers. Only the bot that handles WhatsApp does,
// so a second copy (for example one running Telegram only) never takes the chats' address.
async function announceAddress() {
  const base = publicBaseUrl(process.env, webhookUrl(process.env));
  if (!brain || !whatsapp || !base) return;
  try { await brain.setBotUrl(base); console.log('[admin] admin panel can reach this bot at', new URL(base).host); }
  catch (error) { console.warn('[admin] could not save the bot address for the admin panel:', describeError(error)); }
}

// Keeps the Kapso receiver pointed at this service, so a new deploy or tunnel URL just works.
async function registerWebhook() {
  const st = whatsapp.status();
  console.log(`[whatsapp] answering on ${st.numbers.length} number(s)${st.testSenders.length ? '; test mode, only ' + st.testSenders.join(', ') : ''}`);
  const url = webhookUrl(process.env);
  if (!url) { console.log('[whatsapp] No public URL yet: set KAPSO_WEBHOOK_URL, then run npm run kapso:register. Replies cannot arrive until then.'); return; }
  if (process.env.KAPSO_AUTO_WEBHOOK === 'false') return;
  for (const id of whatsapp.ids) {
    try {
      const result = await ensureWebhook(process.env, id, url);
      console.log(`[whatsapp] webhook ${result.action} for number ending ${id.slice(-4)} -> ${new URL(result.url).host}${result.otherActiveReceivers.length ? ` (other active receivers: ${result.otherActiveReceivers.join(', ')})` : ''}`);
    } catch (error) { console.warn(`[whatsapp] could not register the webhook for number ending ${id.slice(-4)}: ${describeError(error)}`); }
  }
}
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, async () => {
  stopTelegram();
  learner.stop();
  server.close();
  await whatsapp?.close();
  await brain?.close().catch(() => {});
  process.exit(0);
});
