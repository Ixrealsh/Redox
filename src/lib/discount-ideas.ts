import { cleanCode, emptyDiscount, type DiscountFields, type DiscountRule } from '@/lib/discounts';

/** Ready-made discounts that work, with amounts that fit this shop's own orders. */

export type IdeaKey = 'each' | 'bigger' | 'gift' | 'steps' | 'delivery' | 'welcome' | 'back' | 'weekend' | 'slow' | 'blank';
export interface Idea { key: IdeaKey; title: string; why: string; fields: DiscountFields }

/** Amounts people remember: 310, 450, 1,250. */
export function niceAmount(value: number): number {
  const step = value < 100 ? 5 : value < 500 ? 10 : value < 2000 ? 50 : 100;
  return Math.max(step, Math.ceil(value / step) * step);
}

export function freeCode(base: string, taken: string[]): string {
  const code = cleanCode(base);
  if (!taken.includes(code)) return code;
  let number = 2;
  while (taken.includes(`${code}${number}`)) number += 1;
  return `${code}${number}`;
}

const days = (from: Date, count: number) => { const day = new Date(from); day.setUTCDate(day.getUTCDate() + count); day.setUTCHours(23, 59, 0, 0); return day.toISOString(); };

/** The Friday evening to Sunday night that is on now, or comes next. Ghana keeps UTC all year. */
export function weekend(now: Date): { startsAt: string | null; endsAt: string } {
  const friday = new Date(now);
  const day = now.getUTCDay();
  // Saturday and Sunday belong to the Friday before them.
  friday.setUTCDate(now.getUTCDate() + (day === 6 ? -1 : day === 0 ? -2 : 5 - day));
  friday.setUTCHours(17, 0, 0, 0);
  return { startsAt: friday > now ? friday.toISOString() : null, endsAt: days(friday, 2) };
}

export function discountIdeas({ orders, spend, slow }: { orders: number; /** The order in the middle. */ spend: number; slow: string[] }, taken: string[], now = new Date()): Idea[] {
  const usual = spend || 200;
  const known = orders >= 5;
  const is = (value: number) => value.toLocaleString('en-GH');
  const make = (rule: Partial<DiscountRule>, more: Partial<DiscountFields> = {}): DiscountFields => ({ ...emptyDiscount(), ...more, rule: { ...emptyDiscount().rule, ...rule } });
  const above = niceAmount(usual * 1.25);
  const steps = [niceAmount(usual * 1.15), niceAmount(usual * 1.7), niceAmount(usual * 2.5)];
  const ideas: Array<Idea | false> = [
    { key: 'each', title: 'Money off every piece', why: 'GH₵5 off each one, so two pieces are GH₵10 off and three are GH₵15 off.', fields: make({ give: 'amount', each: true, steps: [{ min: 0, value: 5 }] }, { endsAt: days(now, 7) }) },
    { key: 'bigger', title: 'Make orders bigger', why: known ? `10% off from GH₵${is(above)}. Your usual order is GH₵${is(usual)}, so many will add one more thing.` : `10% off once they spend GH₵${is(above)}.`, fields: make({ steps: [{ min: above, value: 10 }] }, { endsAt: days(now, 14) }) },
    { key: 'gift', title: 'Buy 3, get 1 free', why: 'Sells more pieces at once. The cheapest one is free, never the dearest.', fields: make({ give: 'gift', steps: [], buy: 3, free: 1 }, { endsAt: days(now, 7) }) },
    { key: 'steps', title: 'Spend more, save more', why: `5% from GH₵${is(steps[0]!)}, 10% from GH₵${is(steps[1]!)}, 15% from GH₵${is(steps[2]!)}. There is always a next step to reach.`, fields: make({ steps: steps.map((min, index) => ({ min, value: (index + 1) * 5 })) }, { endsAt: days(now, 14) }) },
    { key: 'delivery', title: 'Free delivery', why: `From GH₵${is(above)}, and it pays GH₵50 at most. Delivery is what makes many people stop.`, fields: make({ give: 'delivery', steps: [{ min: above, value: 50 }] }, { endsAt: days(now, 14) }) },
    { key: 'welcome', title: 'First order', why: '10% off for someone who never bought from you. Once for each phone number.', fields: make({}, { code: freeCode('WELCOME10', taken), once: true, newOnly: true }) },
    { key: 'back', title: 'Bring people back', why: 'A code to text to people who bought before. It works once for each, for two weeks.', fields: make({ steps: [{ min: 0, value: 15 }] }, { code: freeCode('COMEBACK15', taken), once: true, endsAt: days(now, 14) }) },
    { key: 'weekend', title: 'Weekend sale', why: 'Friday evening to Sunday night. It starts and stops by itself.', fields: make({}, weekend(now)) },
    slow.length > 0 && { key: 'slow', title: 'Clear old stock', why: `20% off ${slow.length === 1 ? 'the one product' : `the ${is(slow.length)} products`} you have but nobody bought in two months.`, fields: make({ steps: [{ min: 0, value: 20 }], on: 'products', products: slow.slice(0, 500) }, { endsAt: days(now, 14) }) },
    { key: 'blank', title: 'My own', why: 'Start empty and choose everything yourself.', fields: make({}) }
  ];
  return ideas.filter((idea): idea is Idea => idea !== false);
}
