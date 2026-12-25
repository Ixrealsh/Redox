/** Store reporting uses Ghana's calendar day (UTC year-round). */
export type RevenueRange = 'allTime' | 'today' | 'week' | 'last30' | 'lastMonth';

interface PaidOrder {
  paymentStatus: string;
  paidAt?: string;
  createdAt: string;
  amountPaid?: number;
  price: number;
}

export function revenueWindow(range: RevenueRange, now = new Date()) {
  if (range === 'allTime') return { start: Number.NEGATIVE_INFINITY, end: Number.POSITIVE_INFINITY };
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (range === 'today') return { start: today.getTime(), end: now.getTime() + 1 };
  if (range === 'week') {
    const monday = new Date(today);
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
    return { start: monday.getTime(), end: now.getTime() + 1 };
  }
  if (range === 'last30') return { start: now.getTime() - 30 * 24 * 60 * 60 * 1000, end: now.getTime() + 1 };
  return {
    start: Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1),
    end: Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)
  };
}

export function revenueForRange(orders: PaidOrder[], range: RevenueRange, now = new Date()) {
  const { start, end } = revenueWindow(range, now);
  let amount = 0;
  let count = 0;
  for (const order of orders) {
    if (order.paymentStatus !== 'paid') continue;
    const paidAt = new Date(order.paidAt || order.createdAt).getTime();
    if (!Number.isFinite(paidAt) || paidAt < start || paidAt >= end) continue;
    amount += Number(order.amountPaid ?? order.price) || 0;
    count += 1;
  }
  return { amount: Math.round(amount * 100) / 100, count };
}

const dateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Africa/Accra',
  dateStyle: 'medium',
  timeStyle: 'short',
  hour12: true
});

export function formatAdminDateTime(value: string | Date) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? 'Date unavailable' : dateTimeFormatter.format(date);
}

/** Order list dates, on the same Ghana calendar day as the revenue figures. */
export type OrderDateFilter = 'all' | 'today' | 'yesterday' | 'last7' | 'month' | 'day';
export type OrderSort = 'newest' | 'oldest' | 'highest' | 'pending';

export interface DateWindow {
  start: number;
  end: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const ALL_DATES: DateWindow = { start: Number.NEGATIVE_INFINITY, end: Number.POSITIVE_INFINITY };

function dayStart(date: Date) {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/** "2026-12-24": the Ghana calendar day of a moment, as a date input writes it. */
export function ghanaDayKey(value: Date | string | number): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

/** The span of time a date filter covers. `day` is a "YYYY-MM-DD" for the 'day' filter. */
export function orderDateWindow(filter: OrderDateFilter, now = new Date(), day = ''): DateWindow {
  const today = dayStart(now);
  switch (filter) {
    case 'today':
      return { start: today, end: today + DAY_MS };
    case 'yesterday':
      return { start: today - DAY_MS, end: today };
    case 'last7':
      return { start: today - 6 * DAY_MS, end: today + DAY_MS };
    case 'month':
      return { start: Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1), end: today + DAY_MS };
    case 'day': {
      const picked = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : Number.NaN;
      return Number.isFinite(picked) ? { start: picked, end: picked + DAY_MS } : ALL_DATES;
    }
    default:
      return ALL_DATES;
  }
}

/** Whether an order was placed inside the window. Undated orders only show under all dates. */
export function placedWithin(order: { createdAt: string }, window: DateWindow): boolean {
  if (window.start === Number.NEGATIVE_INFINITY && window.end === Number.POSITIVE_INFINITY) return true;
  const placed = Date.parse(order.createdAt);
  return Number.isFinite(placed) && placed >= window.start && placed < window.end;
}

/** How many orders each quick date filter holds, for the counts on its button. */
export function countOrdersByDate(orders: { createdAt: string }[], now = new Date()) {
  const windows = {
    today: orderDateWindow('today', now),
    yesterday: orderDateWindow('yesterday', now),
    last7: orderDateWindow('last7', now),
    month: orderDateWindow('month', now)
  };
  const counts = { all: orders.length, today: 0, yesterday: 0, last7: 0, month: 0 };
  for (const order of orders) {
    for (const key of ['today', 'yesterday', 'last7', 'month'] as const) {
      if (placedWithin(order, windows[key])) counts[key] += 1;
    }
  }
  return counts;
}

/** Work still to do comes first: Pending, then the steps after it, finished and dead orders last. */
const STATUS_RANK: Record<string, number> = {
  Pending: 0,
  'Awaiting Payment': 1,
  Processing: 2,
  Shipped: 3,
  Delivered: 4,
  Cancelled: 5,
  'Payment Failed': 6
};

/** How many orders hold each fulfilment status. */
export function countOrdersByStatus(orders: { status: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const order of orders) counts[order.status] = (counts[order.status] || 0) + 1;
  return counts;
}

/** A sorted copy. Ties fall back to newest first, so the list never jumps around. */
export function sortOrders<T extends { id: number; createdAt: string; price: number; status?: string }>(orders: T[], sort: OrderSort): T[] {
  const placed = (order: T) => Date.parse(order.createdAt) || 0;
  const newestFirst = (a: T, b: T) => placed(b) - placed(a) || b.id - a.id;
  const rank = (order: T) => STATUS_RANK[order.status || ''] ?? 7;
  const sorted = [...orders];
  if (sort === 'oldest') sorted.sort((a, b) => -newestFirst(a, b));
  else if (sort === 'pending') sorted.sort((a, b) => rank(a) - rank(b) || newestFirst(a, b));
  else if (sort === 'highest') sorted.sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0) || newestFirst(a, b));
  else sorted.sort(newestFirst);
  return sorted;
}
