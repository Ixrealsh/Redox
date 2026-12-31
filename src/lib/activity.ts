/** Turns the record of what the team did into plain sentences. Shared by the server and the screens. */

/** How long a change can be undone. */
export const UNDO_DAYS = 30;

export type ActivityKind = 'product' | 'order' | 'team' | 'text' | 'setup' | 'chat';

/** Whoever did it: a person, or one of the shop's bots. */
export interface Actor {
  id: string;
  name: string;
}

export const WHATSAPP_BOT: Actor = { id: 'bot:whatsapp', name: 'WhatsApp bot' };
export const TELEGRAM_BOT: Actor = { id: 'bot:telegram', name: 'Telegram' };

export const ACTIVITY_FILTERS: ReadonlyArray<{ key: string; label: string; kinds: ActivityKind[] }> = [
  { key: 'orders', label: 'Orders', kinds: ['order'] },
  { key: 'products', label: 'Products', kinds: ['product'] },
  { key: 'team', label: 'Team', kinds: ['team'] },
  { key: 'other', label: 'Other', kinds: ['text', 'setup', 'chat'] }
];

const ACTIONS: Record<string, string> = {
  product_added: 'Added a product',
  product_edited: 'Edited a product',
  product_approved: 'Approved a product',
  product_declined: 'Sent a product back',
  product_hidden: 'Hid a product',
  product_shown: 'Put a product in the shop',
  product_removed: 'Removed a product',
  product_restored: 'Brought back a product',
  product_undo: 'Undid a change',
  products_arranged: 'Changed the shop order',
  homepage_picture: 'Changed the homepage picture',
  order_created: 'Recorded a sale',
  order_status: 'Moved an order',
  order_paid: 'Marked an order paid',
  order_unpaid: 'Marked an order not paid',
  order_refunded: 'Marked an order refunded',
  order_edited: 'Edited an order',
  order_note: 'Left a note',
  order_text: 'Texted the customer',
  order_momo: 'Sent a MoMo request',
  order_rider: 'Booked a rider',
  order_rider_cancelled: 'Cancelled the rider',
  order_removed: 'Removed an order',
  order_restored: 'Brought back an order',
  orders_cleared: 'Cleared unpaid checkouts',
  signed_in: 'Signed in',
  team_invited: 'Invited someone',
  team_invite_cancelled: 'Cancelled an invite',
  team_joined: 'Joined the team',
  team_changed: 'Changed what someone can do',
  team_removed: 'Took someone off the team',
  team_signed_out: 'Signed someone out everywhere',
  team_password_link: 'Made a new-password link',
  team_new_password: 'Chose a new password',
  customers_texted: 'Texted customers',
  numbers_saved: 'Saved phone numbers',
  numbers_removed: 'Removed phone numbers',
  delivery_changed: 'Changed delivery',
  discount_added: 'Set up a discount',
  discount_edited: 'Changed a discount',
  discount_on: 'Switched a discount on',
  discount_off: 'Switched a discount off',
  discount_removed: 'Removed a discount',
  settings_changed: 'Changed the settings',
  bot_changed: 'Changed the WhatsApp bot',
  chat_answered: 'Answered a chat',
  chat_order: 'Turned a chat into an order'
};

export const actionText = (action: string): string => ACTIONS[action] ?? (action.charAt(0).toUpperCase() + action.slice(1)).replace(/_/g, ' ');

const FIELDS: Record<string, string> = {
  name: 'Name', price: 'Price', category: 'Category', description: 'Description', visibility: 'In the shop', badge: 'Badge', image: 'Cover photo', colorImages: 'Photos',
  variants: 'Stock', wholesale: 'Bulk price', material: 'Material', fit: 'Fit', details: 'Details', care: 'Care', story: 'Story', slug: 'Link', colorHex: 'Colours',
  status: 'Step', items: 'Items', total: 'Total', customerName: 'Customer', customerPhone: 'Phone', customerEmail: 'Email', shippingAddress: 'Address', shippingCity: 'Area',
  amount: 'Amount', note: 'Note', message: 'Message', people: 'People', reason: 'Why', method: 'Paid with', job: 'Job', can: 'Can do', count: 'How many',
  deal: 'What it does', code: 'Code', starts: 'Starts', ends: 'Ends', limit: 'Can be used', who: 'For', most: 'Most off one order', bulk: 'Also on wholesale prices', chosen: 'Products',
  smsMaster: 'All texts', smsConfirmed: 'Text: order confirmed', smsSent: 'Text: order sent', smsTeam: 'Text the team about paid orders', smsDailyLimit: 'Most texts in a day',
  alertPaid: 'Alert: paid order', alertApprove: 'Alert: product to approve', alertTeam: 'Alert: team'
};

export type ActivityChange = { label: string; from: string; to: string };
type Values = Record<string, unknown>;

/** The same thing after a trip through the database: 150 and "150", null and nothing. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b || (a == null && b == null)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => sameValue(item, b[index]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const left = a as Values;
    const right = b as Values;
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => sameValue(left[key], right[key]));
  }
  return typeof a !== 'object' && typeof b !== 'object' && a != null && b != null && String(a) === String(b);
}

/** Only what is different, as it was and as it is. */
export function onlyChanged(before: Values, after: Values): { before: Values; after: Values } {
  const keys = Object.keys(after).filter((key) => !sameValue(before[key], after[key]));
  return { before: Object.fromEntries(keys.map((key) => [key, before[key] ?? null])), after: Object.fromEntries(keys.map((key) => [key, after[key] ?? null])) };
}

export const cedis = (value: number): string => `GH₵${value.toLocaleString('en-GH', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 })}`;

function show(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return key === 'badge' || key === 'wholesale' ? 'None' : 'Empty';
  if ((key === 'price' || key === 'total' || key === 'amount') && Number.isFinite(Number(value))) return cedis(Number(value));
  if (key === 'visibility') return value === 'hidden' ? 'Hidden' : 'Showing';
  if (key === 'image') return 'A photo';
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (key === 'wholesale' && typeof value === 'object') {
    const rule = value as { minQuantity?: number; unitPrice?: number };
    return `${rule.minQuantity}+ at ${cedis(Number(rule.unitPrice))}`;
  }
  if (Array.isArray(value)) return value.map(String).join(', ').slice(0, 160) || 'Empty';
  if (typeof value === 'object') return 'Changed';
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text.length > 110 ? `${text.slice(0, 110)}…` : text;
}

type Size = { color?: string; size?: string; inventory?: number | null; stockStatus?: string };
const stockText = (size: Size): string => (size.stockStatus === 'out_of_stock' || size.inventory === 0 ? 'sold out' : size.inventory == null ? 'in stock' : String(size.inventory));

/** "Black M: 5 to 3, White XL added with 4". */
function stockChange(before: Size[], after: Size[]): string {
  const key = (size: Size) => `${size.color} ${size.size}`;
  const old = new Map(before.map((size) => [key(size), size]));
  const now = new Set(after.map(key));
  const parts = [
    ...after.filter((size) => old.has(key(size)) && stockText(old.get(key(size))!) !== stockText(size)).map((size) => `${key(size)}: ${stockText(old.get(key(size))!)} to ${stockText(size)}`),
    ...after.filter((size) => !old.has(key(size))).map((size) => `${key(size)} added (${stockText(size)})`),
    ...before.filter((size) => !now.has(key(size))).map((size) => `${key(size)} taken off`)
  ];
  return parts.length > 6 ? `${parts.slice(0, 6).join(', ')} and ${parts.length - 6} more` : parts.join(', ') || 'New order';
}

const photoCount = (value: unknown): number => Object.values((value ?? {}) as Record<string, unknown>).reduce<number>((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0);

/** What changed, as "Price: GH₵150 → GH₵120" rows. */
export function changesOf(before: Values | null, after: Values | null): ActivityChange[] {
  const was = before ?? {};
  const is = after ?? {};
  const rows: ActivityChange[] = [];
  for (const key of new Set([...Object.keys(was), ...Object.keys(is)])) {
    if (!FIELDS[key] || sameValue(was[key], is[key])) continue;
    if (key === 'variants') {
      rows.push({ label: FIELDS[key], from: '', to: stockChange((was[key] as Size[]) ?? [], (is[key] as Size[]) ?? []) });
    } else if (key === 'colorImages') {
      const [from, to] = [photoCount(was[key]), photoCount(is[key])];
      rows.push({ label: FIELDS[key], from: '', to: from === to ? 'Changed or moved around' : `${from} before, ${to} now` });
    } else if (key !== 'colorHex') {
      rows.push({ label: FIELDS[key], from: key in was ? show(key, was[key]) : '', to: show(key, is[key]) });
    }
  }
  return rows;
}

/** One line of the record, ready to read. */
export interface ActivityRow {
  id: string;
  at: string;
  who: string;
  whoId: string;
  what: string;
  action: string;
  name: string | null;
  href: string | null;
  changes: ActivityChange[];
  canUndo: boolean;
  undone: boolean;
}
