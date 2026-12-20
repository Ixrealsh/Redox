// Kapso WhatsApp setup and diagnostics.
//   npm run kapso:check                       numbers, webhooks and endpoint test
//   npm run kapso:register                    point the Kapso webhook at KAPSO_WEBHOOK_URL
//   npm run kapso:send -- 233XXXXXXXXX Hello  send a test message (add --sandbox to use the sandbox number)
//   npm run kapso:recent                      last messages Kapso saw, to confirm replies arrive
import { existsSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { checkWebhookUrl, ensureWebhook, listNumbers, listWebhooks, phoneNumberIds, recentMessages, sendMessage, webhookUrl, WEBHOOK_EVENTS, WEBHOOK_PATH } from './kapso-api.mjs';

const local = new URL('./.env', import.meta.url);
if (!process.env.RENDER && existsSync(local)) process.loadEnvFile(local);
const env = process.env;
const args = process.argv.slice(2);
const flag = name => args.includes(name);
const mask = value => String(value || '').replace(/\d(?=\d{4})/g, '•');
const ok = text => console.log('✔ ' + text);
const warn = text => console.log('! ' + text);

export async function probe(url, secret, fetcher = fetch) {
  const post = signature => fetcher(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json', 'X-Webhook-Event': 'kapso.probe', 'X-Webhook-Signature': signature }, body: '{}' });
  const unsigned = await post('0'.repeat(64));
  const signed = await post(createHmac('sha256', secret).update('{}').digest('hex'));
  return { unsigned: unsigned.status, signed: signed.status, ok: unsigned.status === 401 && signed.status === 200 };
}

function explainProbe(result) {
  if (result.ok) return ok('The public webhook URL reaches this bot and the signing secret matches.');
  if (result.signed === 503 || result.unsigned === 503) return warn('The bot answered, but WhatsApp is off there. Set KAPSO_ENABLED=true and restart it.');
  if (result.signed === 404) return warn('The URL answered 404. Check the path is exactly /webhooks/kapso and the bot is deployed.');
  if (result.signed === 401) return warn('Signature rejected. KAPSO_WEBHOOK_SECRET differs between this .env and the running bot.');
  warn(`Unexpected answers from the webhook URL (unsigned ${result.unsigned}, signed ${result.signed}). Is the bot running at that address?`);
}

async function numbersReport() {
  const numbers = await listNumbers(env);
  const ids = phoneNumberIds(env);
  console.log('\nKapso phone numbers');
  for (const n of numbers) {
    const used = ids.includes(String(n.phone_number_id));
    console.log(`${used ? '→' : ' '} ${n.display_name || n.name || 'Number'} ${mask(n.display_phone_number)} · ${n.kind}${n.status ? ' · ' + n.status : ''}${n.is_coexistence ? ' · Business app paired' : ''} · Phone Number ID ${n.phone_number_id}${used ? ' (configured)' : ''}`);
  }
  const missing = ids.filter(id => !numbers.some(n => String(n.phone_number_id) === id));
  if (!ids.length) warn('KAPSO_PHONE_NUMBER_ID is empty. Copy the Phone Number ID(s) above, comma separated for several.');
  for (const id of missing) warn(`KAPSO_PHONE_NUMBER_ID ${id} is not in this Kapso project.`);
  const sandbox = numbers.find(n => n.kind === 'sandbox');
  if (sandbox && !ids.includes(String(sandbox.phone_number_id))) console.log(`  Tip: add ${sandbox.phone_number_id} to KAPSO_PHONE_NUMBER_ID to test with the sandbox.`);
  return { numbers, ids: ids.filter(id => !missing.includes(id)) };
}

async function webhooksReport(ids) {
  const active = new Set();
  for (const id of ids) {
    const hooks = await listWebhooks(env, id);
    console.log(`\nWebhooks for number ending ${id.slice(-4)}`);
    if (!hooks.length) warn('None. Replies from customers cannot reach the bot yet. Run npm run kapso:register.');
    for (const h of hooks) {
      let where = h.url; try { where = new URL(h.url).host + new URL(h.url).pathname; } catch { /* keep */ }
      const missing = WEBHOOK_EVENTS.filter(e => !(h.events || []).includes(e));
      if (h.active !== false && String(h.url).endsWith(WEBHOOK_PATH)) active.add(h.url);
      console.log(`  ${h.active === false ? 'inactive' : 'ACTIVE  '} ${where} · ${h.kind || 'kapso'} ${h.payload_version || ''}${h.buffer_enabled ? ' · buffered' : ''}${missing.length ? ' · missing ' + missing.join(', ') : ''}`);
    }
  }
  return [...active];
}

async function check() {
  if (!env.KAPSO_API_KEY) throw Error('Set KAPSO_API_KEY in Bot/.env (Kapso → Integrations → API keys).');
  const { ids } = await numbersReport();
  const active = await webhooksReport(ids);
  // With no URL in .env, test the address Kapso already uses (npm run dev:whatsapp registers its tunnel there).
  const url = webhookUrl(env) || (active.length === 1 ? active[0] : '');
  console.log('');
  if (!url) return warn(active.length ? 'Several webhook addresses are active; set KAPSO_WEBHOOK_URL to the one to test.' : 'KAPSO_WEBHOOK_URL is not set. For local testing run npm run dev:whatsapp; for Render it is set automatically.');
  if (!webhookUrl(env)) console.log('Testing the address Kapso is using: ' + new URL(url).host);
  checkWebhookUrl(url);
  if (!(env.KAPSO_WEBHOOK_SECRET?.length >= 32)) throw Error('KAPSO_WEBHOOK_SECRET must be at least 32 characters.');
  explainProbe(await probe(url, env.KAPSO_WEBHOOK_SECRET));
}

async function register() {
  const url = checkWebhookUrl(webhookUrl(env) || 'missing');
  const ids = phoneNumberIds(env);
  if (!ids.length) throw Error('Set KAPSO_PHONE_NUMBER_ID first (npm run kapso:check lists them).');
  for (const id of ids) {
    const result = await ensureWebhook(env, id, url);
    ok(`Webhook ${result.action} for number ending ${id.slice(-4)} → ${url}`);
    if (result.otherActiveReceivers.length) warn(`Other active receivers also get these messages: ${result.otherActiveReceivers.join(', ')}. Turn them off in Kapso if another bot answers too.`);
  }
  explainProbe(await probe(url, env.KAPSO_WEBHOOK_SECRET));
}

async function send() {
  const rest = args.filter(a => !a.startsWith('--'));
  const to = String(rest[0] || '').replace(/\D/g, '');
  const text = rest.slice(1).join(' ').trim() || 'Hello from REDOX DESIGNX 👋 This is a test message. Reply to it to check that the bot answers.';
  if (!/^\d{7,15}$/.test(to)) throw Error('Usage: npm run kapso:send -- 233XXXXXXXXX "message" [--sandbox]');
  let id = phoneNumberIds(env)[0];
  if (flag('--sandbox')) {
    const sandbox = (await listNumbers(env)).find(n => n.kind === 'sandbox');
    if (!sandbox) throw Error('This Kapso project has no sandbox number. Create one in Kapso → WhatsApp → Sandbox.');
    id = String(sandbox.phone_number_id);
  }
  const fromIndex = args.indexOf('--from');
  if (fromIndex >= 0) id = String(args[fromIndex + 1] || '');
  if (!/^\d+$/.test(id || '')) throw Error('Set KAPSO_PHONE_NUMBER_ID or use --sandbox.');
  const wamid = await sendMessage(env, id, to, text);
  ok(`Sent to ${mask(to)} from number ending ${id.slice(-4)}. Message id ${wamid}`);
}

async function recent() {
  for (const id of phoneNumberIds(env)) {
    console.log(`\nLatest messages on number ending ${id.slice(-4)}`);
    const list = await recentMessages(env, id, Number(args.find(a => /^\d+$/.test(a)) || 10));
    if (!list.length) console.log('  none');
    for (const m of list) {
      const dir = m.direction || m.kapso?.direction || '?';
      const who = dir === 'inbound' ? m.from || m.phone_number : m.to || m.phone_number;
      const at = Number(m.timestamp) ? new Date(Number(m.timestamp) * 1000).toISOString().replace('T', ' ').slice(0, 19) : m.created_at;
      const body = String(m.text?.body || m.kapso?.content || m.content || `[${m.type || m.message_type}]`).replace(/\s+/g, ' ').slice(0, 70);
      console.log(`  ${at} ${dir === 'inbound' ? '←' : '→'} ${mask(who)} ${m.status || m.kapso?.status || ''} ${body}`);
    }
  }
}

const task = flag('--register') ? register : flag('--send') ? send : flag('--recent') ? recent : check;
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  task().catch(error => { console.error('✖ ' + error.message); process.exitCode = 1; });
}
