/**
 * Loaded before the site in safe mode. Every request the site makes to the
 * outside world stops here: the database is the local one, and Paystack, SMS,
 * Relay, Firebase and photos are answered with harmless stand-ins.
 */
import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const realFetch = globalThis.fetch;
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const note = (line) => process.env.SAFE_LOG && appendFileSync(process.env.SAFE_LOG, `${JSON.stringify(line)}\n`);

/** A drawn T-shirt in a colour that belongs to the address, so every product looks different without the internet. */
async function drawnPhoto(address) {
  const sharp = createRequire(import.meta.url)('sharp');
  const hue = [...address].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 360, 7);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="800"><rect width="640" height="800" fill="hsl(${hue} 18% 88%)"/><path d="M210 220 L120 290 L165 370 L205 345 V610 H435 V345 L475 370 L520 290 L430 220 Q320 290 210 220Z" fill="hsl(${hue} 45% 34%)"/></svg>`;
  const body = await sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer();
  return new Response(body, { status: 200, headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000' } });
}

globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const { hostname } = url;
  if (hostname.endsWith('.redox.test')) return realFetch(`http://127.0.0.1:${process.env.SAFE_DB_PORT}/sql`, init);
  if (['localhost', '127.0.0.1', '[::1]'].includes(hostname)) return realFetch(input, init);
  if (['res.cloudinary.com', 'images.unsplash.com'].includes(hostname)) return drawnPhoto(url.pathname);

  const body = typeof init?.body === 'string' ? init.body : '';
  if (hostname === 'identitytoolkit.googleapis.com') {
    const { email, password } = JSON.parse(body || '{}');
    return password === process.env.SAFE_OWNER_PASSWORD ? reply({ email, localId: 'owner' }) : reply({ error: { message: 'INVALID_LOGIN_CREDENTIALS' } }, 400);
  }
  if (hostname === 'smsc.hubtel.com') {
    note({ sms: JSON.parse(body) });
    return reply({ status: 0, messageId: 'safe' }, 201);
  }
  if (hostname === 'api.paystack.co' && url.pathname === '/charge') return reply({ status: true, data: { reference: JSON.parse(body).reference, status: 'pay_offline', display_text: 'Approve it on your phone.' } });
  if (hostname === 'api.paystack.co') return reply({ status: false, message: 'Transaction reference not found' }, 404);
  if (/(googleapis|mozilla|windows|apple)\.com$/.test(hostname)) {
    note({ push: url.href });
    return new Response(null, { status: 201 });
  }
  note({ blocked: url.origin });
  throw new Error(`Safe mode: ${hostname} is not reachable.`);
};
