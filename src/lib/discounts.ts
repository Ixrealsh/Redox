/**
 * What a discount is, what it takes off a basket, and how it reads in words.
 *
 * The admin, the bag and the payment all use this one file, so a customer is
 * charged exactly what they were told. The server has the last word: it works
 * the discount out again from its own prices before any money moves.
 *
 * One order gets one discount, the best one. They never add up.
 */

import { calcServiceCharge } from '@/lib/format';
import { KIND_LABELS, type ProductKind } from '@/lib/product-display';

export type DiscountGive = 'percent' | 'amount' | 'gift' | 'delivery';

/** "From this much, this is what they get." More than one makes "spend more, save more". */
export interface DiscountStep { min: number; value: number }

export interface DiscountRule {
  give: DiscountGive;
  /** Cedis off every piece: two pieces, twice the money. Without it they come off once, from the whole order. */
  each?: boolean;
  /** What `min` counts: cedis, or pieces. */
  by: 'spend' | 'pieces';
  /** From small to big. For free delivery the value is the most it pays, 0 for all of it. */
  steps: DiscountStep[];
  /** Buy this many, get that many free. The cheapest ones are the free ones. */
  buy: number;
  free: number;
  on: 'all' | 'types' | 'products';
  /** The shop's own tabs: tees, caps. The category on a product is free text, so it can't be trusted here. */
  types: ProductKind[];
  /** Product slugs. */
  products: string[];
  /** The most it ever takes off one order. */
  most: number | null;
  /** Also on pieces that already have the wholesale price. */
  wholesaleToo: boolean;
}

export interface DiscountFields {
  name: string;
  /** Empty: it comes off by itself. */
  code: string | null;
  rule: DiscountRule;
  startsAt: string | null;
  endsAt: string | null;
  maxUses: number | null;
  /** Once for each phone number. */
  once: boolean;
  /** Only for someone who has not bought before. */
  newOnly: boolean;
}

export interface Discount extends DiscountFields { id: number; isOn: boolean }

/** One line of a basket: its normal price, and what a piece costs in this basket. */
export interface OfferLine { slug: string; kind: ProductKind; price: number; unitPrice: number; quantity: number }

/** What a basket gets. */
export interface Offer {
  id: number; name: string; code: string | null; words: string;
  goods: number; delivery: number; off: number;
  /** Free delivery that waits for the delivery price. */
  later: boolean;
}
export interface OfferAnswer { offer: Offer | null; nudge: string | null; codeError: string | null }
/** One that comes off by itself, as the shop shows it. */
export interface ShopOffer { id: number; name: string; label: string; words: string; on: DiscountRule['on']; types: ProductKind[]; products: string[]; endsAt: string | null; newOnly: boolean }

/** The bill, the same on the screen and at the payment. The 2% covers the payment, so it is on what is really paid for the products. */
export function billWith(subtotal: number, fee: number, offer: Pick<Offer, 'goods' | 'off'> | null) {
  const serviceCharge = calcServiceCharge(subtotal - (offer?.goods ?? 0));
  const discount = offer?.off ?? 0;
  return { serviceCharge, discount, total: Math.round((subtotal + serviceCharge + fee - discount) * 100) / 100 };
}

export const MAX_STEPS = 5;
/** However it is set up, a customer always pays at least a tenth of the goods. */
export const MOST_PERCENT = 90;

const round = (value: number) => Math.round(value * 100) / 100;
export const money = (value: number): string => `GH₵${value.toLocaleString('en-GH', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 })}`;
export const perPiece = (rule: Pick<DiscountRule, 'give' | 'each'>): boolean => rule.give === 'amount' && rule.each === true;
const pieces = (count: number) => `${count} piece${count === 1 ? '' : 's'}`;

export const isOn = (rule: Pick<DiscountRule, 'on' | 'types' | 'products'>, product: { slug: string; kind: ProductKind }): boolean =>
  rule.on === 'all' || (rule.on === 'types' ? rule.types.includes(product.kind) : rule.products.includes(product.slug));

export interface Applied {
  /** Off the products. */
  goods: number;
  /** Off the delivery. */
  delivery: number;
  off: number;
  /** It counts for this basket, though the delivery price may not be known yet. */
  reached: boolean;
  /** What is still missing for it, or for its next step. */
  next: { missing: number; by: 'spend' | 'pieces'; value: number; gain: number } | null;
}

/** What one discount does to one basket. `fee` is null until the customer chose their delivery. */
export function applyRule(rule: DiscountRule, lines: OfferLine[], fee: number | null): Applied {
  const counted = lines.filter((line) => line.quantity > 0 && isOn(rule, line) && (rule.wholesaleToo || line.unitPrice >= line.price));
  const spend = round(counted.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0));
  const count = counted.reduce((sum, line) => sum + line.quantity, 0);
  const none: Applied = { goods: 0, delivery: 0, off: 0, reached: false, next: null };
  const limit = Math.min(rule.most ?? Infinity, (spend * MOST_PERCENT) / 100);

  if (rule.give === 'gift') {
    const group = rule.buy + rule.free;
    if (rule.buy < 1 || rule.free < 1) return none;
    const prices = counted.flatMap((line) => Array.from({ length: line.quantity }, () => line.unitPrice)).sort((a, b) => a - b);
    const goods = round(Math.min(prices.slice(0, Math.floor(count / group) * rule.free).reduce((sum, price) => sum + price, 0), limit));
    const missing = group - (count % group);
    return { goods, delivery: 0, off: goods, reached: goods > 0, next: count > 0 ? { missing, by: 'pieces', value: rule.free, gain: goods + (prices[0] ?? 0) } : null };
  }

  const have = rule.by === 'spend' ? spend : count;
  const at = [...rule.steps].reverse().find((step) => have >= step.min && have > 0);
  const up = rule.steps.find((step) => have < step.min);
  const gain = (step: DiscountStep) => (rule.give === 'percent' ? round((Math.max(spend, rule.by === 'spend' ? step.min : 0) * step.value) / 100) : perPiece(rule) ? round(step.value * Math.max(count, rule.by === 'pieces' ? step.min : 0)) : step.value);
  const next = up && count > 0 ? { missing: round(up.min - have), by: rule.by, value: up.value, gain: gain(up) } : null;
  if (!at) return { ...none, next };
  if (rule.give === 'delivery') {
    const delivery = fee === null ? 0 : round(Math.min(fee, at.value || Infinity));
    return { goods: 0, delivery, off: delivery, reached: fee === null || delivery > 0, next: null };
  }
  // Off each piece, no piece goes under a tenth of its own price: a big discount on a cheap cap never eats into the shirt beside it.
  const taken = rule.give === 'percent' ? (spend * at.value) / 100 : perPiece(rule) ? counted.reduce((sum, line) => sum + round(Math.min(at.value, (line.unitPrice * MOST_PERCENT) / 100)) * line.quantity, 0) : at.value;
  const goods = round(Math.min(taken, limit));
  return { goods, delivery: 0, off: goods, reached: goods > 0, next };
}

// ── In words ──────────────────────────────────────────────────────

const gives = (rule: DiscountRule, value: number) =>
  rule.give === 'percent' ? `${value}% off` : rule.give === 'amount' ? `${money(value)} off ${rule.each ? 'each piece' : 'your order'}` : value > 0 ? `up to ${money(value)} off delivery` : 'free delivery';
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const listed = (names: string[]) => (names.length < 2 ? names.join('') : names.length === 2 ? names.join(' and ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`);

export const kindWords = (kind: ProductKind): string => (kind === 'other' ? 'Other pieces' : KIND_LABELS[kind].many);

/** What it is on: "Tees and Caps", "chosen products", or nothing for the whole shop. */
export const scopeWords = (rule: DiscountRule): string => (rule.on === 'all' ? '' : rule.on === 'types' ? listed(rule.types.map(kindWords)) : 'chosen products');

/** The whole deal in one sentence: "10% off when you spend GH₵300 on Tees". Cedis always say what they come off: each piece, or the order. */
export function discountWords(rule: DiscountRule): string {
  const scope = scopeWords(rule);
  const on = scope ? ` on ${scope}` : '';
  if (rule.give === 'gift') return `Buy ${rule.buy}, get ${rule.free} free${on}`;
  const needs = (step: DiscountStep) => (rule.by === 'spend' ? `spend ${money(step.min)}` : `buy ${pieces(step.min)}`);
  if (rule.steps.length > 1) return rule.steps.map((step) => capital(`${needs(step)}, get ${gives(rule, step.value)}`)).join('. ') + (on ? `. Only${on}` : '');
  const [step] = rule.steps;
  if (!step) return '';
  const any = step.min <= 0 || (rule.by === 'pieces' && step.min <= 1);
  if (any && rule.give === 'amount') return `${capital(gives(rule, step.value))}${rule.each ? on : on && ` when you buy ${scope}`}`;
  if (any) return `${capital(gives(rule, step.value))}${rule.give === 'delivery' ? (on ? ` when you buy ${scope}` : '') : scope ? ` ${scope}` : ' everything'}`;
  return `${capital(gives(rule, step.value))} when you ${needs(step)}${on}`;
}

/** A few letters for a small label: "10% off", "Buy 3 get 1 free", "10% off from 5". */
export function discountLabel(rule: DiscountRule): string {
  if (rule.give === 'gift') return `Buy ${rule.buy} get ${rule.free} free`;
  const last = rule.steps.at(-1);
  if (!last) return '';
  const short = rule.give === 'amount' ? `${money(last.value)} off${rule.each ? ' each' : ''}` : gives(rule, last.value);
  if (rule.steps.length > 1) return `Up to ${short}`;
  const from = last.min <= 0 || (rule.by === 'pieces' && last.min <= 1) ? '' : ` from ${rule.by === 'spend' ? money(last.min) : last.min}`;
  return `${capital(short)}${from}`;
}

/** What to add to the bag to get it. */
export function nudgeWords(rule: DiscountRule, next: NonNullable<Applied['next']>): string {
  const more = next.by === 'spend' ? `${money(next.missing)} more` : `${pieces(next.missing).replace(' piece', ' more piece')}`;
  const scope = scopeWords(rule);
  const from = scope ? ` of ${scope}` : '';
  if (rule.give === 'gift') return `Add ${more}${from}, ${next.value === 1 ? 'the cheapest one is free' : `the ${next.value} cheapest are free`}`;
  return `Add ${more}${from} to get ${gives(rule, next.value)}`;
}

// ── Where it stands ───────────────────────────────────────────────

export type DiscountState = 'running' | 'soon' | 'off' | 'ended';

export function discountState(discount: Pick<Discount, 'isOn' | 'startsAt' | 'endsAt' | 'maxUses'>, uses: number, now = new Date()): DiscountState {
  if ((discount.endsAt && new Date(discount.endsAt) <= now) || (discount.maxUses !== null && uses >= discount.maxUses)) return 'ended';
  if (!discount.isOn) return 'off';
  return discount.startsAt && new Date(discount.startsAt) > now ? 'soon' : 'running';
}

// ── Setting one up ────────────────────────────────────────────────

/** Letters and numbers only, so it can be read out on the phone and typed without mistakes. */
export const cleanCode = (value: string): string => value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);

export const emptyDiscount = (): DiscountFields => ({
  name: '', code: null, startsAt: null, endsAt: null, maxUses: null, once: false, newOnly: false,
  rule: { give: 'percent', by: 'spend', steps: [{ min: 0, value: 10 }], buy: 3, free: 1, on: 'all', types: [], products: [], most: null, wholesaleToo: false }
});

const whole = (value: number) => Number.isInteger(value);

/** The first thing that is not right, in words, or null. The form and the server ask the same questions. */
export function discountProblem({ name, code, rule, startsAt, endsAt, maxUses }: DiscountFields, now = new Date()): string | null {
  const { give, by, steps } = rule;
  if (give === 'gift') {
    if (!whole(rule.buy) || rule.buy < 1 || rule.buy > 50) return 'Say how many they buy: 1 to 50.';
    if (!whole(rule.free) || rule.free < 1 || rule.free > rule.buy) return 'They can’t get more free pieces than they buy.';
  } else {
    if (!steps.length || steps.length > MAX_STEPS || (give === 'delivery' && steps.length > 1)) return 'Say what they get.';
    for (const [index, step] of steps.entries()) {
      const before = steps[index - 1];
      if (give === 'percent' && !(step.value >= 1 && step.value <= MOST_PERCENT)) return `Type how many percent: 1 to ${MOST_PERCENT}.`;
      if (give === 'amount' && !(step.value >= 1 && step.value <= 10_000)) return 'Type how many cedis come off.';
      if (give === 'delivery' && !(step.value >= 0 && step.value <= 10_000)) return 'Check the most it pays for delivery.';
      if (!(step.min >= 0 && step.min <= 1_000_000)) return 'Check how much they must buy.';
      if (by === 'pieces' && (!whole(step.min) || step.min > 1000)) return 'Pieces are whole numbers.';
      if (give === 'amount' && !rule.each && by === 'spend' && step.min <= step.value) return `Say how much they must spend first. It has to be more than the ${money(step.value)} that comes off.`;
      if (steps.length > 1 && step.min <= 0) return 'Each step needs its own amount to buy.';
      if (before && step.min <= before.min) return 'Each step has to ask for more than the one before.';
      if (before && step.value <= before.value) return 'Each step has to give more than the one before.';
    }
  }
  if (rule.on === 'types' && !rule.types.length) return 'Choose what kind of products it is on.';
  if (rule.on === 'products' && !rule.products.length) return 'Choose the products it is on.';
  if (rule.most !== null && !(rule.most >= 1 && rule.most <= 100_000)) return 'Check the most it takes off one order.';
  if (code !== null && cleanCode(code).length < 3) return 'A code needs at least 3 letters or numbers.';
  if (startsAt && Number.isNaN(Date.parse(startsAt))) return 'Check the day it starts.';
  if (endsAt && Number.isNaN(Date.parse(endsAt))) return 'Check the day it ends.';
  if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) return 'It has to end after it starts.';
  if (endsAt && new Date(endsAt) <= now) return 'The end is already over. Choose a later day.';
  if (maxUses !== null && (!whole(maxUses) || maxUses < 1 || maxUses > 1_000_000)) return 'Check how many times it can be used.';
  if (name.trim().length < 2) return 'Give it a name. Customers see it.';
  return null;
}

/** Things that are allowed, but worth a second look. */
export function discountWarnings({ code, rule, endsAt, maxUses, once }: DiscountFields): string[] {
  const top = rule.steps.at(-1)?.value ?? 0;
  const free = rule.give === 'percent' && !(rule.steps[0]!.min > (rule.by === 'pieces' ? 1 : 0));
  return [
    rule.give === 'percent' && top >= 50 ? `${top}% is a lot. Be sure you still earn on it.` : '',
    rule.give === 'gift' && rule.free / (rule.buy + rule.free) >= 0.5 ? 'They pay for half or less of the pieces.' : '',
    free && rule.on === 'all' && !code && rule.give === 'percent' ? 'Everybody gets it on everything, even on one piece. Asking for a small amount first makes orders bigger.' : '',
    !endsAt && maxUses === null ? 'It has no end. An end date makes people buy sooner.' : '',
    code && !once && maxUses === null ? 'Anyone can use this code again and again.' : ''
  ].filter(Boolean);
}
