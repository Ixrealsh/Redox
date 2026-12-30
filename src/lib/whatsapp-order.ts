import { updateInboxItem, type BotInboxItem } from '@/lib/bot-brain';
import { MOMO_NETWORKS, fillPaidMessage, type BusinessFacts } from '@/lib/bot-messages';
import { createAdminOrder } from '@/lib/create-admin-order';
import { WHATSAPP_BOT, type Actor } from '@/lib/activity';

export type MomoNetwork = (typeof MOMO_NETWORKS)[number];
export interface PaidBy { paymentMethod: 'MOMO' | 'BANK' | 'CASH'; momoNetwork?: MomoNetwork }

export class WhatsAppOrderError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** A MoMo network name as the admin panel spells it, or undefined. */
export function momoNetwork(value: unknown): MomoNetwork | undefined {
  const v = String(value || '').trim().toLowerCase();
  if (!v) return undefined;
  if (/^mtn/.test(v)) return 'MTN';
  if (/^(telecel|vodafone|voda)/.test(v)) return 'Telecel';
  if (/^(at|airtel|airteltigo|tigo)/.test(v)) return 'AT';
  return undefined;
}

/**
 * How the money came in when the team only says "payment received": the same
 * default the admin panel's Payment received button starts with (Mobile Money
 * on the shop's own network).
 */
export function defaultPayment(business: BusinessFacts): PaidBy {
  return { paymentMethod: 'MOMO', momoNetwork: momoNetwork(business.momoNetwork) || 'MTN' };
}

/**
 * Turns a WhatsApp order waiting in the bot inbox into a real, paid order. One
 * inbox item can only ever make one order, even if this runs twice. Returns
 * the order number and the customer's message with it filled in.
 */
export async function completeWhatsAppOrder(item: BotInboxItem, options: PaidBy & { sendSms: boolean; template: string; siteUrl: string; note?: string; by?: Actor }) {
  if (item.kind !== 'order' || !item.data.input) throw new WhatsAppOrderError('This item has no order details to create.');
  if (item.data.orderRef) throw new WhatsAppOrderError(`Order ${item.data.orderRef} was already created for this.`, 409);
  if (options.paymentMethod === 'MOMO' && !options.momoNetwork) throw new WhatsAppOrderError('Choose the MoMo network the money came from.');
  const input = item.data.input as Record<string, unknown>;
  const orderBody = {
    ...input,
    // One inbox item can only ever make one order, even if the button is pressed twice.
    clientRequestId: `wa-order-${item.id}`,
    paidNow: true,
    paymentMethod: options.paymentMethod,
    momoNetwork: options.paymentMethod === 'MOMO' ? options.momoNetwork : undefined,
    sendSmsNow: options.sendSms && Boolean(input.customerPhone),
    fulfilmentStatus: 'Pending',
    phonePayment: undefined,
    allowOutOfStock: false,
    note: [input.note, 'WhatsApp order (bot)'].filter(Boolean).join(' | ').slice(0, 400)
  };
  const created = await createAdminOrder(new Request('http://admin.internal/api/admin/orders/create', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(orderBody)
  }), options.by ?? WHATSAPP_BOT, Number(item.data.total), false);
  const result = await created.json();
  if (!created.ok || !result.order) throw new WhatsAppOrderError(result.error || 'The order could not be created.', created.status || 400);
  // Paid orders always earn their public number (RD-…). It is not the internal id, so it is never guessed.
  const orderRef: string = result.order.orderNumber || '';
  const smsSent = result.smsSent === true;
  if (!orderRef) {
    await updateInboxItem(item.id, { status: 'done', stage: 'completed', unread: 0, data: { orderRef: 'created' }, note: 'Order created as paid, but it has no order number yet.' });
    return { orderRef: '', message: '', smsSent };
  }
  const paidBy = options.paymentMethod === 'MOMO' ? `${options.momoNetwork} MoMo` : options.paymentMethod === 'BANK' ? 'bank transfer' : 'cash';
  await updateInboxItem(item.id, { status: 'done', stage: 'completed', unread: 0, data: { orderRef }, note: `Paid by ${paidBy}. Order ${orderRef} created${options.note ? ' (' + options.note + ')' : ''}.` });
  return { orderRef, message: fillPaidMessage(options.template, orderRef, `${options.siteUrl}/track-order?ref=${orderRef}`), smsSent };
}
