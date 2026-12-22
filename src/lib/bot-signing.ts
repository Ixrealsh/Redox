import { createHmac } from 'node:crypto';

/** Where the bot listens for the admin panel (Bot/admin-api.mjs ADMIN_PATH). */
export const BOT_ADMIN_PATH = '/admin/api';

/** Hex HMAC-SHA256 of "time.body": Bot/admin-api.mjs verifies exactly this. */
export function signBotCall(secret: string, time: number, body: string): string {
  return createHmac('sha256', secret).update(`${time}.${body}`).digest('hex');
}

/** Only https, or plain http on this computer (a bot running next to `next dev`). */
export function safeBotUrl(value: string): string {
  try {
    const url = new URL(value);
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return '';
    if (url.username || url.password) return '';
    return url.origin + url.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}
