/**
 * The WhatsApp bot's shop facts and the messages the admin panel sends through
 * it. Pure and shared by the panel (previews, pre-filled messages) and the
 * server. Bot/brain.mjs formats payment lines exactly the same way, so a
 * customer reads the same words whoever sent them.
 */

export const MOMO_NETWORKS = ['MTN', 'Telecel', 'AT'] as const;

export const BUSINESS_FIELDS = [
  'momoNetwork', 'momoNumber', 'momoName', 'momo2Network', 'momo2Number', 'momo2Name',
  'bankName', 'bankAccountName', 'bankAccountNumber', 'paymentNote', 'cashOnDelivery',
  'contactPhone', 'hours', 'deliveryTimes', 'returns', 'customPrinting', 'about', 'instagram', 'tiktok'
] as const;

export type BusinessField = (typeof BUSINESS_FIELDS)[number];
export type BusinessFacts = Partial<Record<BusinessField, string>>;

/** Labels, hints and sizes for the Teach form, grouped as the panel shows them. */
export const BUSINESS_FORM: { title: string; hint: string; fields: { key: BusinessField; label: string; placeholder?: string; long?: boolean; max: number }[] }[] = [
  {
    title: 'Payment details',
    hint: 'The bot gives customers exactly these, word for word, and never any other number.',
    fields: [
      { key: 'momoNumber', label: 'Mobile Money number', placeholder: '055 123 4567', max: 20 },
      { key: 'momoName', label: 'Name on the MoMo account', placeholder: 'Redox DesignX', max: 80 },
      { key: 'momo2Number', label: 'Second MoMo number (optional)', placeholder: '020 123 4567', max: 20 },
      { key: 'momo2Name', label: 'Name on the second account', max: 80 },
      { key: 'bankName', label: 'Bank (optional)', placeholder: 'GCB Bank, Amasaman branch', max: 80 },
      { key: 'bankAccountNumber', label: 'Bank account number', max: 30 },
      { key: 'bankAccountName', label: 'Name on the bank account', max: 80 },
      { key: 'paymentNote', label: 'Payment instructions', placeholder: 'Use your name as the reference and send the screenshot here.', long: true, max: 300 },
      { key: 'cashOnDelivery', label: 'Pay on delivery or at pickup?', placeholder: 'Yes, cash or MoMo when you collect at the store.', max: 200 }
    ]
  },
  {
    title: 'Shop facts',
    hint: 'Answers the bot gives without asking you. Leave a box empty if it doesn’t apply.',
    fields: [
      { key: 'contactPhone', label: 'Phone for calls', placeholder: '024 000 0000', max: 20 },
      { key: 'hours', label: 'Opening hours', placeholder: 'Mon–Sat 9am–7pm, Sun closed', max: 160 },
      { key: 'deliveryTimes', label: 'Delivery times', placeholder: 'Accra: same or next day. Other regions: 2–4 days.', long: true, max: 300 },
      { key: 'returns', label: 'Returns and exchanges', placeholder: 'Exchanges within 3 days with the receipt, unworn.', long: true, max: 400 },
      { key: 'customPrinting', label: 'Custom printing', placeholder: 'From 10 pieces. Send the design; ready in 3–5 days.', long: true, max: 400 },
      { key: 'about', label: 'About the shop', placeholder: 'Ghanaian streetwear and custom printing since 2021.', long: true, max: 400 },
      { key: 'instagram', label: 'Instagram', placeholder: '@redoxdesignx', max: 80 },
      { key: 'tiktok', label: 'TikTok', placeholder: '@redoxdesignx', max: 80 }
    ]
  }
];

const MAX_FIELD = 600;
const digits = (value?: string) => String(value || '').replace(/\D/g, '');

/** Known keys only, trimmed, empty dropped. Mirrors cleanBusiness in Bot/brain.mjs. */
export function cleanBusiness(raw: unknown): BusinessFacts {
  let value = raw as Record<string, unknown> | null;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { value = {}; }
  }
  const out: BusinessFacts = {};
  for (const key of BUSINESS_FIELDS) {
    const v = value?.[key];
    if (typeof v === 'string' && v.trim()) out[key] = v.trim().slice(0, MAX_FIELD);
  }
  return out;
}

/** What is wrong with the facts before saving, in the admin's words. Empty when fine. */
export function businessProblems(b: BusinessFacts): string[] {
  const problems: string[] = [];
  for (const [number, label] of [[b.momoNumber, 'Mobile Money number'], [b.momo2Number, 'Second MoMo number'], [b.contactPhone, 'Phone for calls']] as const) {
    if (number && !/^(?:\+?233|0)\d{9}$/.test(number.replace(/[\s()-]/g, ''))) problems.push(`${label}: use a Ghana number like 055 123 4567.`);
  }
  if (b.momoNetwork && !(MOMO_NETWORKS as readonly string[]).includes(b.momoNetwork)) problems.push('Choose the MoMo network.');
  if (b.bankAccountNumber && digits(b.bankAccountNumber).length < 6) problems.push('Bank account number looks too short.');
  if (b.bankAccountNumber && !b.bankName) problems.push('Add the bank’s name for the account number.');
  return problems;
}

/** The payment lines customers get. Must match paymentLines in Bot/brain.mjs. */
export function paymentLines(b: BusinessFacts): string[] {
  const lines: string[] = [];
  for (const [network, number, name] of [[b.momoNetwork, b.momoNumber, b.momoName], [b.momo2Network, b.momo2Number, b.momo2Name]]) {
    if (digits(number).length >= 9) lines.push(`${network ? network + ' ' : ''}Mobile Money: ${number}${name ? ' (' + name + ')' : ''}`);
  }
  if (b.bankName && digits(b.bankAccountNumber).length >= 6) {
    lines.push(`Bank transfer: ${b.bankName}, account ${b.bankAccountNumber}${b.bankAccountName ? ' (' + b.bankAccountName + ')' : ''}`);
  }
  return lines;
}

export interface BotOrderItem { name: string; color: string; size: string; quantity: number; unitPrice?: number; lineTotal?: number }
export interface BotOrderData {
  total?: number;
  subtotal?: number;
  deliveryFee?: number;
  fulfilment?: 'pickup' | 'delivery';
  place?: string;
  items?: BotOrderItem[];
  orderRef?: string;
  input?: Record<string, unknown>;
}

const money = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(2)) : '0';
};
const firstName = (name?: string) => String(name || '').trim().split(/\s+/)[0] || '';

/** "2 × 230gsm Plain Tee (Black, L)" lines. */
export function itemLines(items: BotOrderItem[] = []): string[] {
  return items.map((i) => `${i.quantity} × ${i.name} (${i.color}, ${i.size})`);
}

/** The go-ahead: order confirmed, the amount and how to pay. */
export function approvalMessage(b: BusinessFacts, order: BotOrderData): string {
  const lines = paymentLines(b);
  return [
    'Your order is confirmed ✅',
    ...itemLines(order.items),
    order.fulfilment === 'pickup' ? 'Store pickup (free)' : order.deliveryFee ? `Delivery: GHS ${money(order.deliveryFee)}` : null,
    `Total to pay: *GHS ${money(order.total)}*`,
    '',
    lines.length ? (lines.length > 1 ? 'You can pay with:\n' : 'Please pay with ') + lines.join('\n') : 'Our team will send you how to pay in a moment.',
    b.paymentNote || 'Please use your name as the payment reference.',
    'Once you’ve paid, send the screenshot here and we’ll confirm it 🙏'
  ].filter((line) => line !== null).join('\n');
}

/** After the money arrived. {order} and {track} are filled in once the order exists. */
export function paidMessageTemplate(name: string | undefined, fulfilment: BotOrderData['fulfilment']): string {
  const first = firstName(name);
  return [
    `Payment received ✅ Thank you${first ? ', ' + first : ''}!`,
    'Your order number is *{order}*.',
    fulfilment === 'pickup' ? 'We’ll message you when it’s ready to collect at our store.' : 'We’ll let you know as soon as it’s on the way.',
    'Track it anytime: {track}'
  ].join('\n');
}

export function fillPaidMessage(template: string, orderRef: string, trackUrl: string): string {
  return template.replaceAll('{order}', orderRef).replaceAll('{track}', trackUrl);
}

export const DECLINE_MESSAGE = 'Sorry, we can’t complete this order right now. ';
