// Local WhatsApp testing in one command: npm run dev:whatsapp
// Opens a free cloudflared HTTPS tunnel to this computer, points the Kapso
// webhook at it, starts the bot with WhatsApp on, and checks Kapso can reach it.
// Flags: --no-telegram (do not poll Telegram, e.g. while Render runs the bot).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const envFile = new URL('./.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);
const args = process.argv.slice(2);
const port = Number(process.env.PORT || 3200);
const sleep = ms => new Promise(r => setTimeout(r, ms));

console.log('Starting a cloudflared tunnel to port', port, '...');
const tunnel = spawn(process.env.CLOUDFLARED || 'cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
const publicUrl = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('cloudflared did not give a URL within 60 seconds. Check your internet connection.')), 60000);
  const look = chunk => {
    if (args.includes('--verbose')) process.stderr.write(chunk);
    const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(chunk.toString());
    if (match) { clearTimeout(timer); resolve(match[0]); }
  };
  tunnel.stdout.on('data', look);
  tunnel.stderr.on('data', look);
  tunnel.on('error', error => { clearTimeout(timer); reject(error.code === 'ENOENT' ? new Error('cloudflared is not installed. Install it: winget install Cloudflare.cloudflared') : error); });
  tunnel.on('exit', code => { clearTimeout(timer); reject(new Error(`cloudflared stopped (exit ${code}).`)); });
}).catch(error => { console.error('✖', error.message); process.exit(1); });

process.on('exit', () => tunnel.kill());
process.env.KAPSO_ENABLED = 'true';
process.env.KAPSO_WEBHOOK_URL = publicUrl + '/webhooks/kapso';
if (args.includes('--no-telegram')) process.env.BOT_ENABLED = 'false';
console.log('Public webhook URL:', process.env.KAPSO_WEBHOOK_URL);

await import('./server.mjs');

// New tunnel hostnames take a few seconds to resolve. Then prove the full path works.
const { probe } = await import('./kapso-setup.mjs');
let reached = false;
for (let attempt = 0; attempt < 30 && !reached; attempt++) {
  await sleep(4000);
  try { reached = (await probe(process.env.KAPSO_WEBHOOK_URL, process.env.KAPSO_WEBHOOK_SECRET)).ok; } catch { /* DNS not ready yet */ }
}
console.log(reached
  ? '✔ Kapso can reach this bot. Send a WhatsApp message to your Kapso number now. Press Ctrl+C to stop.'
  : '! This PC cannot see the new tunnel address yet (its DNS is often a few minutes behind). Run "npm run kapso:check" in another terminal: "reaches this bot" means WhatsApp is ready.');
