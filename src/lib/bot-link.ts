import { getBotSettings } from '@/lib/bot-brain';
import { BOT_ADMIN_PATH, safeBotUrl, signBotCall } from '@/lib/bot-signing';

/**
 * Signed calls from the admin panel to the WhatsApp bot (Bot/admin-api.mjs):
 * send a message as the shop, hand a chat back, reload what it was taught.
 * Signed with STORE_BOT_SECRET, which the website and the bot already share.
 * The bot saves its own public address in the shared database when it starts;
 * BOT_URL overrides it.
 */
export class BotLinkError extends Error {
  readonly offline: boolean;

  constructor(message: string, offline = false) {
    super(message);
    this.offline = offline;
  }
}

async function botBase(): Promise<string> {
  const configured = safeBotUrl(String(process.env.BOT_URL || '').trim());
  if (configured) return configured;
  const { botUrl } = await getBotSettings();
  return safeBotUrl(botUrl);
}

export async function callBot<T = Record<string, unknown>>(action: string, payload: Record<string, unknown> = {}, { timeoutMs = 15000 } = {}): Promise<T> {
  const secret = process.env.STORE_BOT_SECRET || '';
  if (secret.length < 32) throw new BotLinkError('STORE_BOT_SECRET is not set on the website, so it cannot reach the bot.', true);
  const base = await botBase();
  if (!base) throw new BotLinkError('The WhatsApp bot hasn’t connected yet. Start the bot (with WhatsApp on) and try again.', true);
  const body = JSON.stringify({ ...payload, action });
  const time = Date.now();
  let response: Response;
  try {
    response = await fetch(base + BOT_ADMIN_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-redox-time': String(time), 'x-redox-signature': signBotCall(secret, time, body) },
      body,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch {
    throw new BotLinkError('The WhatsApp bot is offline or unreachable right now. Check that it is running, then try again.', true);
  }
  const data = await response.json().catch(() => null);
  if (response.status === 401) throw new BotLinkError('The bot refused the request. STORE_BOT_SECRET must be the same on the website and the bot.');
  if (!response.ok || !data) throw new BotLinkError(data?.error || `The bot could not do that (${response.status}).`, response.status >= 500);
  return data as T;
}

/** Best effort: the bot also checks for changes by itself within ~30 seconds of a chat. */
export async function pingBotSync(): Promise<boolean> {
  try {
    await callBot('sync', {}, { timeoutMs: 5000 });
    return true;
  } catch {
    return false;
  }
}
