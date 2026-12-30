import { getShopSettings, logSms, smsUsedToday } from '@/lib/admin-settings-db';
import { smsAllowed, type SmsKind } from '@/lib/admin-settings';
import type { Order } from '@/types/product';
import { customerOrderRef, orderLogLabel } from '@/lib/order-reference';
import { formatGhanaPhone, isValidGhanaPhone } from './phone';
import { buildShippedSms } from './shipping-sms';
import { countSmsSegments, toGsm7 } from './gsm7';

export { countSmsSegments, toGsm7 };

const HUBTEL_ENDPOINT = 'https://smsc.hubtel.com/v1/messages/send';
const SMS_TIMEOUT_MS = 8_000;
const MAX_ITEM_LINES = 5;
/** Kept tight: every listed service costs characters, and characters are segments. */
const MAX_EXTRA_LINES = 3;
const MAX_NAME_LENGTH = 28;

/** Hard ceiling on billable segments per recipient, whatever the catalogue contains. */
const MAX_MESSAGE_LENGTH = 480;

function money(amount: number): string {
  return `GHS ${Number(amount).toFixed(2)}`;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

/**
 * Builds the confirmation body. Every variant and its quantity is listed, grouped
 * under its product so the name is not repeated per size. A typical single-variant
 * order lands under 160 chars and therefore bills as one credit.
 */
export function buildOrderSms(order: Order): string {
  // Only confirmed orders are texted, and every confirmed order has a number.
  const trackingRef = customerOrderRef(order);

  // Group by product first: a cart can interleave products, and repeating the
  // product name on every size would waste characters.
  const byProduct = new Map<string, typeof order.items>();
  for (const item of order.items) {
    const group = byProduct.get(item.productName);
    if (group) group.push(item);
    else byProduct.set(item.productName, [item]);
  }

  const ordered = Array.from(byProduct.values()).flat();
  const shown = ordered.slice(0, MAX_ITEM_LINES);
  const hidden = ordered.length - shown.length;

  const lines: string[] = [];
  let currentProduct = '';

  for (const item of shown) {
    if (item.productName !== currentProduct) {
      currentProduct = item.productName;
      lines.push(truncate(currentProduct, MAX_NAME_LENGTH));
    }
    lines.push(`- ${item.color}/${item.size} x${item.quantity}`);
  }

  if (hidden > 0) {
    lines.push(`+${hidden} more item${hidden === 1 ? '' : 's'}`);
  }

  // Services the customer paid for but cannot see in the item list. Without
  // these a total that is larger than the garments becomes a phone call.
  for (const extra of (order.extras || []).slice(0, MAX_EXTRA_LINES)) {
    lines.push(`- ${truncate(extra.label, MAX_NAME_LENGTH)} ${money(extra.amount)}`);
  }

  const hiddenExtras = (order.extras || []).length - MAX_EXTRA_LINES;
  if (hiddenExtras > 0) {
    lines.push(`+${hiddenExtras} more service${hiddenExtras === 1 ? '' : 's'}`);
  }

  // The fee breakdown is deliberately omitted: it is on the receipt, the track-order
  // page and the admin panel, and those 14 characters push a typical single-variant
  // order over the 160-char boundary into a second billed segment.
  const message = [
    'REDOXDESIGNX',
    `Order #${trackingRef} confirmed!`,
    '',
    lines.join('\n'),
    `${order.totalQuantity} item${order.totalQuantity === 1 ? '' : 's'}. Total: ${money(order.price)}`,
    '',
    `Track: redoxdesignx.com/track-order?ref=${trackingRef}`
  ].join('\n');

  return toGsm7(message);
}

type RecipientRole = 'customer' | 'admin' | 'broadcast';

interface Recipient {
  role: RecipientRole;
  msisdn: string;
}

export interface SmsDelivery {
  role: RecipientRole;
  /** Masked for logs and API responses - never the full subscriber number. */
  msisdn: string;
  ok: boolean;
  reason?: string;
  messageId?: string;
}

export interface SmsResult {
  /** True only when the *customer* was notified. Admin delivery is best-effort. */
  sent: boolean;
  recipients: string[];
  deliveries: SmsDelivery[];
  reason?: string;
}

interface HubtelConfig {
  clientId: string;
  clientSecret: string;
  senderId: string;
}

const PLACEHOLDERS = new Set([
  '',
  'your_hubtel_client_id_here',
  'your_hubtel_client_secret_here'
]);

/**
 * Credentials are read from the server environment only. They are never sent as
 * query parameters (Hubtel's sample URL does exactly that, which writes the
 * secret into access logs, proxy logs and browser history) - we use HTTP Basic
 * auth over TLS instead.
 */
function readHubtelConfig(): HubtelConfig | null {
  const clientId = (process.env.HUBTEL_CLIENT_ID || '').trim();
  const clientSecret = (process.env.HUBTEL_CLIENT_SECRET || '').trim();

  if (PLACEHOLDERS.has(clientId) || PLACEHOLDERS.has(clientSecret)) return null;

  // Hubtel caps alphanumeric sender IDs at 11 characters, and it must be pre-approved.
  const senderId = toGsm7(process.env.HUBTEL_SENDER_ID || 'RedoxDesign').trim().slice(0, 11);
  if (!senderId) return null;

  return { clientId, clientSecret, senderId };
}

function basicAuthHeader({ clientId, clientSecret }: HubtelConfig): string {
  const raw = `${clientId}:${clientSecret}`;
  const encoded =
    typeof Buffer !== 'undefined' ? Buffer.from(raw, 'utf8').toString('base64') : btoa(raw);
  return `Basic ${encoded}`;
}

/**
 * The one gate every text passes: the main admin's switches, then the day's
 * limit. A text that is switched off is never sent, whichever part of the site
 * asked for it. Returns why it may not go, or null.
 */
async function heldBack(kind: SmsKind, credits: number): Promise<'switched_off' | 'daily_limit' | null> {
  const settings = await getShopSettings();
  if (!smsAllowed(settings, kind)) return 'switched_off';
  if (settings.smsDailyLimit > 0 && (await smsUsedToday()) + credits > settings.smsDailyLimit) return 'daily_limit';
  return null;
}

/** What to tell whoever pressed the button. */
export const SMS_HELD_TEXT: Record<string, string> = {
  switched_off: 'This kind of text is switched off in Settings, so nothing was sent.',
  daily_limit: 'Today’s text limit is reached, so nothing was sent.'
};

/** 233241234567 -> 233***4567. Keeps logs useful without spilling subscriber numbers. */
function maskPhone(msisdn: string): string {
  return msisdn.length <= 7 ? '***' : `${msisdn.slice(0, 3)}***${msisdn.slice(-4)}`;
}

/**
 * Hubtel accepts exactly one destination per request. Each recipient therefore
 * gets its own call, its own timeout and its own failure, so a bad admin number
 * can never suppress the customer's confirmation.
 */
async function sendToRecipient(
  config: HubtelConfig,
  recipient: Recipient,
  message: string
): Promise<SmsDelivery> {
  const masked = maskPhone(recipient.msisdn);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), SMS_TIMEOUT_MS);

  try {
    const res = await fetch(HUBTEL_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: basicAuthHeader(config),
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        From: config.senderId,
        To: recipient.msisdn,
        Content: message
      }),
      signal: abort.signal
    });

    const data: any = await res.json().catch(() => null);

    // Hubtel replies 201 with `status: 0` on acceptance. Field casing has varied
    // across their docs, so read both, and fall back to the HTTP status alone.
    const status = data?.status ?? data?.Status;
    const messageId = data?.messageId ?? data?.MessageId;
    const accepted = res.ok && (status === undefined || status === null || Number(status) === 0);

    if (!accepted) {
      const detail = data ? JSON.stringify(data) : `HTTP ${res.status}`;
      console.error(`[SMS] Hubtel rejected send to ${masked}: ${detail}`);
      return { role: recipient.role, msisdn: masked, ok: false, reason: `hubtel_error_${res.status}` };
    }

    return { role: recipient.role, msisdn: masked, ok: true, messageId };
  } catch (error: any) {
    const reason = error?.name === 'AbortError' ? 'timeout' : 'network_error';
    console.error(`[SMS] Delivery to ${masked} failed (${reason}).`);
    return { role: recipient.role, msisdn: masked, ok: false, reason };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends the order confirmation to the customer via Hubtel.
 *
 * Awaited by the caller on purpose: a detached promise is not guaranteed to run
 * to completion once a serverless function has returned its response.
 */
export async function sendOrderSms(order: Order): Promise<SmsResult> {
  const config = readHubtelConfig();

  if (!config) {
    console.warn('[SMS] Hubtel credentials are not configured - skipping notification.');
    return { sent: false, recipients: [], deliveries: [], reason: 'not_configured' };
  }

  const customerMsisdn = formatGhanaPhone(order.customerPhone || '');

  // Only well-formed Ghanaian MSISDNs are ever dialled. This is the guard that
  // stops a crafted checkout phone number from directing paid SMS anywhere else.
  const recipients: Recipient[] = [];
  if (isValidGhanaPhone(customerMsisdn)) {
    recipients.push({ role: 'customer', msisdn: customerMsisdn });
  }

  if (recipients.length === 0) {
    console.warn('[SMS] No valid Ghanaian recipients resolved - skipping notification.');
    return { sent: false, recipients: [], deliveries: [], reason: 'no_valid_recipients' };
  }

  const message = buildOrderSms(order).slice(0, MAX_MESSAGE_LENGTH);
  const segments = countSmsSegments(message);
  const held = await heldBack('confirmed', segments);
  if (held) return { sent: false, recipients: [], deliveries: [], reason: held };

  const deliveries = await Promise.all(
    recipients.map((recipient) => sendToRecipient(config, recipient, message))
  );
  await logSms(deliveries.map((delivery) => ({ kind: 'confirmed', credits: segments, ok: delivery.ok, phone: delivery.msisdn, orderId: order.id })));

  const customerDelivery = deliveries.find((delivery) => delivery.role === 'customer');
  const sent = Boolean(customerDelivery?.ok);

  console.log(
    `[SMS] Order ${orderLogLabel(order)}: ${deliveries.filter((d) => d.ok).length}/${deliveries.length} delivered, ` +
      `${message.length} chars / ${segments} segment(s) each.`
  );

  return {
    sent,
    recipients: recipients.map((recipient) => maskPhone(recipient.msisdn)),
    deliveries,
    reason: sent ? undefined : customerDelivery?.reason || 'customer_phone_invalid'
  };
}

/**
 * One short line to the shop about a paid website order: a single credit, where
 * the customer's full message often takes two.
 */
export async function sendTeamOrderSms(order: Order, phones: string[]): Promise<number> {
  const config = readHubtelConfig();
  const customer = formatGhanaPhone(order.customerPhone || '');
  const numbers = [...new Set(phones.map(formatGhanaPhone))].filter((msisdn) => isValidGhanaPhone(msisdn) && msisdn !== customer);
  if (!config || !numbers.length) return 0;
  const paid = order.paymentStatus === 'paid' ? 'paid order' : 'order (pay on delivery)';
  const message = toGsm7(
    `REDOX: new ${paid} ${customerOrderRef(order)} from ${truncate(order.customerName || 'a customer', 24)}. ${order.totalQuantity} item${order.totalQuantity === 1 ? '' : 's'}, ${money(order.price)}. Open the admin to pack it.`
  );
  const credits = countSmsSegments(message);
  if (await heldBack('team', credits * numbers.length)) return 0;
  const deliveries = await Promise.all(numbers.map((msisdn) => sendToRecipient(config, { role: 'admin', msisdn }, message)));
  await logSms(deliveries.map((delivery) => ({ kind: 'team', credits, ok: delivery.ok, phone: delivery.msisdn, orderId: order.id })));
  return deliveries.filter((delivery) => delivery.ok).length;
}

export async function sendShippedSms(order: Order): Promise<SmsResult> {
  const config = readHubtelConfig();
  if (!config) return { sent: false, recipients: [], deliveries: [], reason: 'not_configured' };

  const msisdn = formatGhanaPhone(order.customerPhone || '');
  if (!isValidGhanaPhone(msisdn)) {
    return { sent: false, recipients: [], deliveries: [], reason: 'customer_phone_invalid' };
  }

  const message = buildShippedSms(order);
  const credits = countSmsSegments(message);
  const held = await heldBack('sent', credits);
  if (held) return { sent: false, recipients: [], deliveries: [], reason: held };

  const delivery = await sendToRecipient(config, { role: 'customer', msisdn }, message);
  await logSms([{ kind: 'sent', credits, ok: delivery.ok, phone: delivery.msisdn, orderId: order.id }]);
  return {
    sent: delivery.ok,
    recipients: [delivery.msisdn],
    deliveries: [delivery],
    reason: delivery.reason
  };
}

/** Whether Hubtel is set up, and the sender name texts arrive from. */
export function getSmsStatus(): { configured: boolean; senderId: string | null } {
  const config = readHubtelConfig();
  return { configured: Boolean(config), senderId: config?.senderId ?? null };
}

export interface BroadcastDelivery {
  ok: boolean;
  reason?: string;
}

/** Texts sent to Hubtel at once: quick, without tripping its rate limits. */
const BROADCAST_CONCURRENCY = 5;

/**
 * Sends each person their own text (already personalised) from the admin's
 * Messages screen. Results come back in the same order as `messages`.
 *
 * Every number is checked again here: only well-formed Ghana MSISDNs are
 * dialled, whatever the browser sent.
 */
export async function sendBroadcastSms(
  messages: { msisdn: string; message: string }[]
): Promise<BroadcastDelivery[]> {
  const config = readHubtelConfig();
  if (!config) return messages.map(() => ({ ok: false, reason: 'not_configured' }));

  // The whole batch fits under the day's limit, or none of it goes.
  const credits = messages.map(({ message }) => countSmsSegments(toGsm7(message).slice(0, MAX_MESSAGE_LENGTH).trim()));
  const held = await heldBack('bulk', credits.reduce((sum, count) => sum + count, 0));
  if (held) return messages.map(() => ({ ok: false, reason: held }));

  const results: BroadcastDelivery[] = new Array(messages.length);
  let next = 0;

  const worker = async () => {
    while (next < messages.length) {
      const index = next++;
      const { msisdn, message } = messages[index];
      const text = toGsm7(message).slice(0, MAX_MESSAGE_LENGTH).trim();
      if (!isValidGhanaPhone(msisdn)) {
        results[index] = { ok: false, reason: 'invalid_number' };
      } else if (!text) {
        results[index] = { ok: false, reason: 'empty_message' };
      } else {
        const delivery = await sendToRecipient(config, { role: 'broadcast', msisdn }, text);
        results[index] = { ok: delivery.ok, reason: delivery.reason };
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(BROADCAST_CONCURRENCY, messages.length) }, worker));
  await logSms(messages.flatMap(({ msisdn }, index) => (isValidGhanaPhone(msisdn) ? [{ kind: 'bulk' as const, credits: credits[index], ok: results[index].ok, phone: maskPhone(msisdn) }] : [])));
  return results;
}
