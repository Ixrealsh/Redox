/**
 * Bulk SMS ("Messages" in the admin): who can be texted, reading numbers the
 * admin pastes or types, and the per-person text. No server-only imports, so
 * the composer, the API route and the tests all share exactly this logic.
 */
import { countSmsSegments, toGsm7 } from './gsm7.ts';
import { formatGhanaPhone } from './phone.ts';

/** Three SMS parts. Past that a promo costs more than it earns. */
export const MAX_BROADCAST_CHARS = 459;
/** Numbers per request: small enough that one request never nears a timeout. */
export const BROADCAST_BATCH_SIZE = 25;
/** Numbers in one send. A guard against a paste gone wrong, not a business limit. */
export const MAX_BROADCAST_RECIPIENTS = 20_000;

/**
 * Ghana mobile numbers only: 233 then a 2x/5x network prefix. Landlines and
 * foreign numbers cannot receive these texts and would still be billed.
 */
const GHANA_MOBILE = /^233[25]\d{8}$/;

export function toGhanaMobile(raw: string): string | null {
  const digits = (raw || '').replace(/\D/g, '');
  // Nine digits that begin 233 are a country code missing its tail, not a local number.
  if (digits.length === 9 && digits.startsWith('233')) return null;
  const msisdn = formatGhanaPhone(digits);
  return GHANA_MOBILE.test(msisdn) ? msisdn : null;
}

/** 233558058348 → 055 805 8348, the way people here write numbers. */
export function formatLocalPhone(msisdn: string): string {
  if (!/^233\d{9}$/.test(msisdn)) return msisdn;
  const local = `0${msisdn.slice(3)}`;
  return `${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
}

export interface ParsedContact {
  msisdn: string;
  name?: string;
}

export interface ParsedNumbers {
  contacts: ParsedContact[];
  /** What could not be read as a Ghana mobile number, as typed. */
  invalid: string[];
  /** Numbers that appeared more than once and will be texted once. */
  duplicates: number;
}

const NUMBERISH = /^[+(]*\d[\d().+-]*$/;

/**
 * Reads numbers however they arrive: one per line, comma-separated, copied
 * from WhatsApp as "+233 55 805 8348", or as "Ama 0241234567". A name next to
 * a single number on a line is kept, so {name} works for typed numbers too.
 */
export function parseNumberList(text: string): ParsedNumbers {
  const contacts: ParsedContact[] = [];
  const invalid: string[] = [];
  const seen = new Map<string, ParsedContact>();
  let duplicates = 0;

  const add = (msisdn: string, name?: string) => {
    const existing = seen.get(msisdn);
    if (existing) {
      duplicates += 1;
      if (!existing.name && name) existing.name = name;
      return;
    }
    const contact: ParsedContact = name ? { msisdn, name } : { msisdn };
    seen.set(msisdn, contact);
    contacts.push(contact);
  };

  for (const chunk of (text || '').split(/[\n\r,;|]+|\t+/)) {
    const tokens = chunk.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;

    const found: string[] = [];
    const words: string[] = [];
    let digits = '';
    let raw: string[] = [];

    const flushInvalid = () => {
      if (digits) invalid.push(raw.join(' '));
      digits = '';
      raw = [];
    };

    tokens.forEach((token, index) => {
      if (!NUMBERISH.test(token)) {
        flushInvalid();
        const word = token.replace(/[^\p{L}'.-]/gu, '');
        if (/\p{L}/u.test(word)) words.push(word);
        return;
      }

      digits += token.replace(/\D/g, '');
      raw.push(token);

      const msisdn = toGhanaMobile(digits);
      if (msisdn) {
        // "024 412 3456": keep reading while the next piece still makes a longer valid number.
        const next = tokens[index + 1];
        const longer = next && NUMBERISH.test(next) ? toGhanaMobile(digits + next.replace(/\D/g, '')) : null;
        if (!longer) {
          found.push(msisdn);
          digits = '';
          raw = [];
        }
      } else if (digits.length >= 12) {
        flushInvalid();
      }
    });
    flushInvalid();

    const name = found.length === 1 ? cleanName(words.join(' ')) : undefined;
    for (const msisdn of found) add(msisdn, name);
  }

  return { contacts, invalid, duplicates };
}

function cleanName(value: string): string | undefined {
  const name = value.replace(/\s+/g, ' ').trim().slice(0, 40);
  return name.length >= 2 ? name : undefined;
}

const NAME_TOKEN = /\{\s*(?:first\s*)?name\s*\}/gi;

export function hasNameToken(template: string): boolean {
  return new RegExp(NAME_TOKEN.source, 'i').test(template);
}

/** "kofi  MENSAH" → "Kofi". Only the first name: friendly, and short. */
export function firstName(name?: string): string {
  const first = toGsm7(name || '')
    .trim()
    .split(/\s+/)[0]
    ?.replace(/[^A-Za-z'-]/g, '')
    .slice(0, 20);
  if (!first || first.length < 2) return '';
  return first[0].toUpperCase() + first.slice(1).toLowerCase();
}

/**
 * The text one person receives. {name} becomes their first name; with no name
 * known, the token and the space before it go, so "Hi {name}, ..." reads
 * "Hi, ..." rather than "Hi , ..." or "Hi Customer, ...".
 */
export function personalizeSms(template: string, name?: string): string {
  const first = firstName(name);
  const filled = first
    ? template.replace(NAME_TOKEN, first)
    : template.replace(new RegExp(`[ \\t]*${NAME_TOKEN.source}`, 'gi'), '');
  return toGsm7(filled).replace(/[ \t]+\n/g, '\n').trim();
}

export interface BroadcastEstimate {
  /** Length of the longest text anyone receives. */
  maxLength: number;
  /** Parts in that longest text. */
  segments: number;
  /** Hubtel credits for the whole send: every person's parts added up. */
  credits: number;
}

export function estimateBroadcast(template: string, names: (string | undefined)[]): BroadcastEstimate {
  if (!names.length) {
    const text = personalizeSms(template);
    return { maxLength: text.length, segments: text ? countSmsSegments(text) : 0, credits: 0 };
  }
  let maxLength = 0;
  let credits = 0;
  // Names only change the length, so identical first names are measured once.
  const cache = new Map<string, number>();
  for (const name of names) {
    const key = firstName(name);
    let length = cache.get(key);
    if (length === undefined) {
      length = personalizeSms(template, name).length;
      cache.set(key, length);
    }
    maxLength = Math.max(maxLength, length);
    credits += length ? countSmsSegments('x'.repeat(length)) : 0;
  }
  return { maxLength, segments: maxLength ? countSmsSegments('x'.repeat(maxLength)) : 0, credits };
}

// ── Customers from orders ───────────────────────────────────────

export interface ContactOrder {
  customerName: string;
  customerPhone: string;
  paymentStatus: string;
  price: number;
  createdAt: string;
  source?: string;
}

export interface CustomerContact {
  msisdn: string;
  name: string;
  orders: number;
  paidOrders: number;
  /** Money from paid orders. */
  spent: number;
  lastOrderAt: string;
  inStore: boolean;
  online: boolean;
}

/** One entry per phone number, however many orders it placed. Newest first. */
export function collectCustomerContacts(orders: ContactOrder[]): CustomerContact[] {
  const byPhone = new Map<string, CustomerContact>();
  for (const order of orders) {
    const msisdn = toGhanaMobile(order.customerPhone);
    if (!msisdn) continue;
    const paid = order.paymentStatus === 'paid';
    const inStore = order.source === 'admin';
    const entry = byPhone.get(msisdn);
    if (!entry) {
      byPhone.set(msisdn, {
        msisdn,
        name: (order.customerName || '').trim(),
        orders: 1,
        paidOrders: paid ? 1 : 0,
        spent: paid ? Number(order.price) || 0 : 0,
        lastOrderAt: order.createdAt,
        inStore,
        online: !inStore
      });
      continue;
    }
    entry.orders += 1;
    if (paid) {
      entry.paidOrders += 1;
      entry.spent += Number(order.price) || 0;
    }
    entry.inStore ||= inStore;
    entry.online ||= !inStore;
    // The latest order carries the name the customer uses now.
    if (Date.parse(order.createdAt) > Date.parse(entry.lastOrderAt)) {
      entry.lastOrderAt = order.createdAt;
      if (order.customerName?.trim()) entry.name = order.customerName.trim();
    } else if (!entry.name && order.customerName?.trim()) {
      entry.name = order.customerName.trim();
    }
  }
  return [...byPhone.values()].sort((a, b) => Date.parse(b.lastOrderAt) - Date.parse(a.lastOrderAt));
}

export type BroadcastAudience = 'saved' | 'everyone' | 'all' | 'paid' | 'unpaid' | 'recent' | 'repeat' | 'instore' | 'online' | 'none';

export const AUDIENCES: { id: BroadcastAudience; label: string; hint: string }[] = [
  { id: 'saved', label: 'Saved numbers', hint: 'The ones you brought in' },
  { id: 'everyone', label: 'Everyone', hint: 'All customers and saved numbers, each once' },
  { id: 'all', label: 'All customers', hint: 'Everyone who has ordered' },
  { id: 'paid', label: 'Paying customers', hint: 'At least one paid order' },
  { id: 'unpaid', label: 'Never paid', hint: 'Started checkout, never paid: win them back' },
  { id: 'recent', label: 'Last 30 days', hint: 'Ordered in the last month' },
  { id: 'repeat', label: 'Repeat buyers', hint: 'Two or more paid orders' },
  { id: 'instore', label: 'In-store', hint: 'Bought in person' },
  { id: 'online', label: 'Online', hint: 'Ordered on the website' },
  { id: 'none', label: 'Only typed numbers', hint: 'Nobody from the customer list' }
];

export function matchesAudience(contact: CustomerContact, audience: BroadcastAudience, now = Date.now()): boolean {
  switch (audience) {
    case 'everyone':
    case 'all':
      return true;
    case 'paid':
      return contact.paidOrders > 0;
    case 'unpaid':
      return contact.paidOrders === 0;
    case 'recent':
      return now - Date.parse(contact.lastOrderAt) <= 30 * 24 * 60 * 60 * 1000;
    case 'repeat':
      return contact.paidOrders >= 2;
    case 'instore':
      return contact.inStore;
    case 'online':
      return contact.online;
    // Saved numbers are kept apart from customers (saved-contacts-db.ts).
    case 'saved':
    case 'none':
      return false;
  }
}
