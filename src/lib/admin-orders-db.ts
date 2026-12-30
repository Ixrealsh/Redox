import type { Actor } from '@/lib/activity';
import { activityQuery, claimUndo, ensureActivityTable, releaseUndo, type StoredActivity } from '@/lib/activity-db';
import { orderDateWindow, type OrderDateFilter } from '@/lib/admin-metrics';
import { deliverDueDbOrders, ensureOrdersSchema, mapOrderRow } from '@/lib/catalog-db';
import { isDbConfigured, sql } from '@/lib/db';
import { whyNotEditable } from '@/lib/order-edit';
import { madeBy, missingText, moneyOf, movable, quickOrder, stepOf, type MadeBy, type Movable, type QuickOrder, type Tone } from '@/lib/order-steps';
import { isRelayOrderActive } from '@/lib/relay-shared';
import { soldKey, type Sold } from '@/lib/stock-watch';
import type { Order } from '@/types/product';

/**
 * Orders for the admin's screens: one page at a time, found and counted by the
 * database. (The old console loaded every order ever made, every 30 seconds.)
 */

const query = (text: string, params: unknown[]): Promise<any[]> => (sql as any).query(text, params);

export const ORDER_TABS = [
  { key: '', label: 'All' },
  { key: 'pack', label: 'To pack' },
  { key: 'packing', label: 'Packing' },
  { key: 'sent', label: 'Sent' },
  { key: 'done', label: 'Delivered' },
  { key: 'unpaid', label: 'Not paid' },
  { key: 'cancelled', label: 'Cancelled' }
] as const;
export type OrderTab = (typeof ORDER_TABS)[number]['key'];

/** "All" is every real order. A checkout nobody paid for has no number and waits under "Not paid". */
const IN_TAB: Record<OrderTab, string> = {
  '': 'o.order_number IS NOT NULL',
  pack: "o.status = 'Pending' AND o.order_number IS NOT NULL",
  packing: "o.status = 'Processing'",
  sent: "o.status = 'Shipped'",
  done: "o.status = 'Delivered'",
  // Someone can also put a numbered order back to waiting for its money.
  unpaid: "(o.order_number IS NULL OR o.status IN ('Awaiting Payment', 'Payment Failed')) AND o.status <> 'Cancelled'",
  cancelled: "o.status = 'Cancelled'"
};
/** Card and MoMo checkouts still unpaid after an hour. The automatic check normally settles these. */
export const STUCK_PAYMENT = "o.payment_status = 'unpaid' AND o.payment_method = 'PAYSTACK' AND o.created_at < NOW() - INTERVAL '1 hour' AND o.created_at > NOW() - INTERVAL '7 days'";
/** Relay asks more than the customer paid: someone has to say yes to the new price (needsRelayApproval). */
export const RIDER_PRICE = "o.relay->>'errorCode' IN ('express_price_changed', 'pickup_price_changed', 'pickup_point_changed') AND jsonb_typeof(o.relay->'newPrice') = 'number' AND o.relay->>'deliveryId' IS NULL AND o.payment_status = 'paid' AND o.status IN ('Pending', 'Processing')";
const RIDER_PROBLEM = "o.relay->>'error' IS NOT NULL AND o.relay->>'deliveryId' IS NULL AND o.payment_status = 'paid' AND o.status IN ('Pending', 'Processing')";
const FROM: Record<string, string> = {
  website: "o.source <> 'admin'",
  person: "o.source = 'admin' AND COALESCE(o.created_by_id, '') NOT LIKE 'bot:%' AND COALESCE(o.client_request_id, '') NOT LIKE 'wa-order-%'",
  whatsapp: "(o.created_by_id = 'bot:whatsapp' OR o.client_request_id LIKE 'wa-order-%')"
};
const PAID: Record<string, string> = { yes: "o.payment_status = 'paid'", no: "o.payment_status = 'unpaid'", back: "o.payment_status = 'refunded'" };
const SORT: Record<string, string> = {
  newest: 'o.created_at DESC, o.id DESC',
  oldest: 'o.created_at ASC, o.id ASC',
  highest: 'o.price DESC, o.id DESC',
  work: "CASE o.status WHEN 'Pending' THEN 0 WHEN 'Processing' THEN 1 WHEN 'Shipped' THEN 2 ELSE 3 END, o.created_at DESC, o.id DESC"
};
export const ORDERS_PAGE = 40;

export interface OrderFilters {
  q?: string;
  tab?: string;
  date?: string;
  day?: string;
  from?: string;
  paid?: string;
  who?: string;
  sort?: string;
  page?: number;
}

export interface OrderLine {
  id: number;
  number: string | null;
  customer: string;
  what: string;
  more: number;
  photo: string | null;
  total: number;
  step: { label: string; tone: Tone };
  money: { label: string; tone: Tone };
  by: MadeBy;
  area: string;
  at: string;
  /** Something is wrong and a person has to look. */
  problem: string | null;
  /** Who is packing it right now. */
  packer: string | null;
  /** What the status list needs, whether it has a number or not. */
  move: Movable;
  quick: QuickOrder | null;
  /** A text the customer has not had. */
  textMissing: 'sent' | 'confirmed' | null;
  /** Its items can be changed, by whoever may. */
  editable: boolean;
}

const like = (text: string) => `%${text.replace(/[%_\\]/g, '\\$&')}%`;

/** The words as typed: an order number, a phone in any style, or anything written on the order. */
function searchFor(q: string, params: unknown[]): string {
  const add = (value: unknown) => `$${params.push(value)}`;
  const number = /^#?\s*(?:rd\s*-?\s*)?(\d{1,9})$/i.exec(q);
  const digits = q.replace(/\D/g, '').replace(/^(?:00233|233|0)/, '');
  const parts: string[] = [];
  if (number) parts.push(`o.order_number = ${add(Number(number[1]))}`);
  if (/^[\d\s+()-]+$/.test(q) && digits.length >= 4) parts.push(`regexp_replace(o.customer_phone, '\\D', '', 'g') LIKE ${add(`%${digits}%`)}`);
  if (!number) {
    const words = q.split(/\s+/).filter(Boolean).slice(0, 6);
    const everywhere = "concat_ws(' ', o.customer_name, o.customer_email, o.shipping_city, o.shipping_address, o.product_name, o.items::text, o.payment_reference, 'RD-' || o.order_number)";
    parts.push(`(${words.map((word) => `${everywhere} ILIKE ${add(like(word))}`).join(' AND ')})`);
  }
  return `(${parts.join(' OR ')})`;
}

/** Photos by product and colour, so a row shows what was really bought. */
async function photosFor(orders: Order[]): Promise<(order: Order) => string | null> {
  const slugs = [...new Set(orders.map((order) => order.items[0]?.productSlug || order.productSlug).filter(Boolean))];
  if (!slugs.length) return () => null;
  const rows = await sql`SELECT slug, image, color_images FROM products WHERE slug = ANY(${slugs}::text[])`;
  const bySlug = new Map<string, any>(rows.map((row: any) => [row.slug, row]));
  return (order) => {
    const item = order.items[0];
    const row = bySlug.get(item?.productSlug || order.productSlug);
    return row?.color_images?.[item?.color ?? '']?.[0] || row?.image || null;
  };
}

function problemOf(order: Order): string | null {
  if (order.relay?.error && !order.relay.deliveryId && order.paymentStatus === 'paid' && ['Pending', 'Processing'].includes(order.status)) return 'The rider was not booked';
  if (order.relay?.failedReason && order.relay.status === 'failed') return 'The rider missed the customer';
  if (order.paymentStatus === 'failed' || order.paymentStatus === 'abandoned' || order.paymentStatus === 'refunded') return null;
  if (order.paymentStatus !== 'paid' && order.paymentMethod !== 'COD' && ['Processing', 'Shipped', 'Delivered'].includes(order.status)) return 'Going out, but not paid';
  return null;
}

export async function listOrders(filters: OrderFilters): Promise<{ rows: OrderLine[]; counts: Record<OrderTab, number>; tab: OrderTab; page: number; pages: number; total: number; money: number }> {
  const tab = (ORDER_TABS.some((entry) => entry.key === filters.tab) ? filters.tab : '') as OrderTab;
  const empty = { rows: [], counts: { '': 0, pack: 0, packing: 0, sent: 0, done: 0, unpaid: 0, cancelled: 0 }, tab, page: 1, pages: 1, total: 0, money: 0 };
  if (!isDbConfigured) return empty;
  await ensureOrdersSchema();
  await deliverDueDbOrders();

  const params: unknown[] = [];
  const where: string[] = ['TRUE'];
  const q = (filters.q ?? '').trim().slice(0, 100);
  if (q) where.push(searchFor(q, params));
  if (filters.from && FROM[filters.from]) where.push(FROM[filters.from]);
  if (filters.paid && PAID[filters.paid]) where.push(PAID[filters.paid]);
  if (filters.who) where.push(`o.created_by_id = $${params.push(filters.who)}`);
  if (filters.date === 'problem') where.push(`((${RIDER_PROBLEM}) OR (${STUCK_PAYMENT}))`);
  else if (filters.date) {
    const { start, end } = orderDateWindow(filters.date as OrderDateFilter, new Date(), filters.day);
    if (Number.isFinite(start)) where.push(`o.created_at >= $${params.push(new Date(start).toISOString())}::timestamptz AND o.created_at < $${params.push(new Date(end).toISOString())}::timestamptz`);
  }
  const base = where.join(' AND ');
  // Searching or following a problem looks everywhere, also among unpaid checkouts.
  const everywhere = !tab && (Boolean(q) || filters.date === 'problem' || filters.paid === 'no');
  const here = everywhere ? 'TRUE' : IN_TAB[tab];

  const page = Math.max(1, Math.trunc(filters.page ?? 1) || 1);
  // Whoever paid first is packed first.
  const sort = SORT[filters.sort ?? ''] ?? (tab === 'pack' ? SORT.oldest : SORT.newest);
  const [rows, [count]] = await Promise.all([
    query(`SELECT o.* FROM orders o WHERE ${base} AND ${here} ORDER BY ${sort} LIMIT ${ORDERS_PAGE} OFFSET ${(page - 1) * ORDERS_PAGE}`, params),
    query(
      `SELECT ${ORDER_TABS.map((entry) => `COUNT(*) FILTER (WHERE ${entry.key === '' && everywhere ? 'TRUE' : IN_TAB[entry.key]})::INT AS "n_${entry.key || 'all'}"`).join(', ')},
        COALESCE(SUM(COALESCE(o.amount_paid, o.price)) FILTER (WHERE ${here} AND o.payment_status = 'paid'), 0)::FLOAT AS money FROM orders o WHERE ${base}`,
      params
    )
  ]);
  const orders = rows.map((row) => ({ row, order: mapOrderRow(row) }));
  const [photo, packers] = await Promise.all([photosFor(orders.map((entry) => entry.order)), packersOf(orders.flatMap(({ order }) => (order.status === 'Processing' ? [order.id] : [])))]);
  const counts = Object.fromEntries(ORDER_TABS.map((entry) => [entry.key, Number(count?.[`n_${entry.key || 'all'}`]) || 0])) as Record<OrderTab, number>;
  return {
    rows: orders.map(({ row, order }) => ({
      id: order.id,
      number: order.orderNumber ?? null,
      customer: order.customerName || 'Walk-in customer',
      what: order.items[0] ? `${order.items[0].quantity > 1 ? `${order.items[0].quantity} × ` : ''}${order.items[0].productName.trim()}, ${[order.items[0].color, order.items[0].size].filter(Boolean).join(' ')}` : order.productName,
      more: Math.max(0, order.items.length - 1),
      photo: photo(order),
      total: order.price,
      step: stepOf(order),
      money: moneyOf(order),
      by: madeBy(row),
      area: order.shippingCity,
      at: order.createdAt,
      problem: problemOf(order),
      packer: packers.get(order.id) ?? null,
      move: movable(order),
      quick: quickOrder(order),
      textMissing: missingText(order),
      editable: whyNotEditable(order) === null
    })),
    counts,
    tab,
    page,
    pages: Math.max(1, Math.ceil(counts[tab] / ORDERS_PAGE)),
    total: counts[tab],
    money: Number(count?.money) || 0
  };
}

/** Who started packing each of these, as far as it was written down. */
async function packersOf(ids: number[]): Promise<Map<number, string>> {
  if (!ids.length) return new Map();
  await ensureActivityTable();
  const rows = await sql`
    SELECT DISTINCT ON (a.target_id) a.target_id, COALESCE(m.name, a.actor_name) AS name FROM admin_activity a LEFT JOIN admin_members m ON m.id = a.actor_id
    WHERE a.kind = 'order' AND a.action = 'order_status' AND a.after->>'status' = 'Packing' AND a.target_id = ANY(${ids.map(String)}::text[])
    ORDER BY a.target_id, a.at DESC
  `;
  return new Map(rows.map((row: any) => [Number(row.target_id), row.name]));
}

/** The most slips in one print: one page of the list. */
export const MOST_SLIPS = ORDERS_PAGE;

/**
 * The orders to print, and which of them this print put in packing. Two people
 * pressing Print at the same moment can't both take the same order: the
 * database gives each one to whoever was first.
 */
export async function takeForPrint(ids: number[], options: { pack: boolean; onlyWaiting: boolean }): Promise<{ orders: Order[]; started: Order[]; taken: { number: string; by: string | null }[] }> {
  await ensureOrdersSchema();
  const mine = options.pack
    ? new Set((await sql`
        UPDATE orders SET status = 'Processing', fulfilment_started_at = NOW(), auto_delivered_at = NULL
        WHERE id = ANY(${ids}::int[]) AND status = 'Pending' AND order_number IS NOT NULL RETURNING id
      `).map((row: any) => Number(row.id)))
    : new Set<number>();
  const rows = await sql`SELECT * FROM orders WHERE id = ANY(${ids}::int[]) AND order_number IS NOT NULL`;
  const byId = new Map<number, Order>(rows.map((row: any) => [Number(row.id), mapOrderRow(row)]));
  const all = ids.flatMap((id) => byId.get(id) ?? []);
  const others = options.onlyWaiting ? all.filter((order) => !mine.has(order.id)) : [];
  const packers = await packersOf(others.map((order) => order.id));
  return {
    orders: options.onlyWaiting ? all.filter((order) => mine.has(order.id)) : all,
    started: all.filter((order) => mine.has(order.id)),
    taken: others.map((order) => ({ number: order.orderNumber!, by: packers.get(order.id) ?? null }))
  };
}

/** A customer who bought before, by phone, so nobody types the same details twice. */
export async function findCustomer(phone: string): Promise<{ name: string; email: string; orders: number } | null> {
  const digits = phone.replace(/\D/g, '').slice(-9);
  if (!isDbConfigured || digits.length !== 9) return null;
  await ensureOrdersSchema();
  const rows = await sql`
    SELECT customer_name, customer_email FROM orders
    WHERE right(regexp_replace(customer_phone, '\\D', '', 'g'), 9) = ${digits} AND order_number IS NOT NULL AND status <> 'Cancelled' ORDER BY created_at DESC LIMIT 50
  `;
  // The newest order that has one: many sales at the counter carry only a phone number.
  const last = (pick: (row: any) => string) => rows.map(pick).find(Boolean) ?? '';
  return rows.length ? { name: last((row) => (row.customer_name === 'Walk-in customer' ? '' : row.customer_name)), email: last((row) => row.customer_email), orders: rows.length } : null;
}

/** How many of each colour and size went out, in the last week and the last 30 days. */
export async function soldLately(): Promise<Sold> {
  if (!isDbConfigured) return new Map();
  await ensureOrdersSchema();
  const rows = await sql`
    SELECT x."productSlug" AS slug, x.color, x.size, SUM(x.quantity)::INT AS month,
      COALESCE(SUM(x.quantity) FILTER (WHERE o.created_at > NOW() - INTERVAL '7 days'), 0)::INT AS week
    FROM orders o, jsonb_to_recordset(o.items) AS x("productSlug" TEXT, color TEXT, size TEXT, quantity INTEGER)
    WHERE o.order_number IS NOT NULL AND o.status <> 'Cancelled' AND o.created_at > NOW() - INTERVAL '30 days' GROUP BY 1, 2, 3
  `;
  return new Map(rows.map((row: any) => [soldKey(row.slug, row.color, row.size), { week: row.week, month: row.month }]));
}

export interface AdminOrder {
  order: Order;
  by: MadeBy;
  paidBy: string | null;
  photos: Record<string, string>;
  /** Other orders from the same phone number. */
  earlier: { count: number; spent: number };
  riderActive: boolean;
  /** The next one that waits to be packed, and how many wait. */
  upNext: { id: number; number: string; customer: string; waiting: number } | null;
}

export async function getAdminOrder(id: number): Promise<AdminOrder | null> {
  if (!isDbConfigured || !Number.isSafeInteger(id) || id <= 0) return null;
  await ensureOrdersSchema();
  await deliverDueDbOrders();
  const [row] = await sql`SELECT * FROM orders WHERE id = ${id}`;
  if (!row) return null;
  const order = mapOrderRow(row);
  const slugs = [...new Set(order.items.map((item) => item.productSlug))];
  const phone = order.customerPhone.replace(/\D/g, '').slice(-9);
  const [products, [earlier], [upNext]] = await Promise.all([
    sql`SELECT slug, image, color_images FROM products WHERE slug = ANY(${slugs}::text[])`,
    phone.length === 9
      ? sql`SELECT COUNT(*)::INT AS n, COALESCE(SUM(COALESCE(amount_paid, price)), 0)::FLOAT AS spent FROM orders
          WHERE right(regexp_replace(customer_phone, '\\D', '', 'g'), 9) = ${phone} AND id <> ${id} AND payment_status = 'paid'`
      : Promise.resolve([{ n: 0, spent: 0 }]),
    sql`SELECT id, order_number, customer_name, COUNT(*) OVER ()::INT AS waiting FROM orders WHERE status = 'Pending' AND order_number IS NOT NULL AND id <> ${id} ORDER BY created_at ASC, id ASC LIMIT 1`
  ]);
  const bySlug = new Map<string, any>(products.map((product: any) => [product.slug, product]));
  return {
    order,
    by: madeBy(row),
    paidBy: row.paid_by_name ?? null,
    photos: Object.fromEntries(order.items.flatMap((item) => {
      const product = bySlug.get(item.productSlug);
      const photo = product?.color_images?.[item.color]?.[0] || product?.image;
      return photo ? [[`${item.productSlug}|${item.color}`, photo]] : [];
    })),
    earlier: { count: Number(earlier?.n) || 0, spent: Number(earlier?.spent) || 0 },
    riderActive: Boolean(order.relay && isRelayOrderActive(order.relay)),
    upNext: upNext ? { id: Number(upNext.id), number: `RD-${upNext.order_number}`, customer: upNext.customer_name || 'Walk-in customer', waiting: upNext.waiting } : null
  };
}

/** Remembers who confirmed the money, or that nobody has any more. */
export async function setPaidBy(id: number, actor: Actor | null): Promise<void> {
  await sql`UPDATE orders SET paid_by_id = ${actor?.id ?? null}, paid_by_name = ${actor?.name ?? null} WHERE id = ${id}`;
}

/** The customer's own details on a website order, until it goes out. */
export async function saveOrderContact(id: number, contact: { customerName: string; customerPhone: string; customerEmail: string; shippingAddress: string; shippingCity: string }): Promise<Order | null> {
  const [row] = await sql`
    UPDATE orders SET customer_name = ${contact.customerName}, customer_phone = ${contact.customerPhone}, customer_email = ${contact.customerEmail},
      shipping_address = ${contact.shippingAddress}, shipping_city = ${contact.shippingCity}
    WHERE id = ${id} AND status NOT IN ('Shipped', 'Delivered', 'Cancelled') AND (relay IS NULL OR relay->>'deliveryId' IS NULL) RETURNING *
  `;
  return row ? mapOrderRow(row) : null;
}

/** Takes an order out, and keeps all of it in the record so it can come back exactly. */
export async function removeOrder(actor: Actor, id: number): Promise<string | null> {
  await Promise.all([ensureOrdersSchema(), ensureActivityTable()]);
  const [row] = await sql`
    WITH gone AS (DELETE FROM orders WHERE id = ${id} RETURNING *)
    INSERT INTO admin_activity (actor_id, actor_name, action, kind, target_id, target_name, after, kept)
    SELECT ${actor.id}, ${actor.name}, 'order_removed', 'order', gone.id::text, COALESCE('RD-' || gone.order_number, 'Checkout') || ' · ' || gone.customer_name,
      jsonb_build_object('total', gone.price), to_jsonb(gone) FROM gone RETURNING id
  `;
  return row ? String(row.id) : null;
}

export async function restoreOrder(actor: Actor, entry: StoredActivity): Promise<{ ok: true } | { ok: false; error: string }> {
  await ensureOrdersSchema();
  if (!(await claimUndo(entry.id, actor))) return { ok: false, error: 'It was already brought back.' };
  try {
    const [row] = await sql`INSERT INTO orders SELECT * FROM jsonb_populate_record(NULL::orders, ${JSON.stringify(entry.kept)}::jsonb) ON CONFLICT DO NOTHING RETURNING id`;
    if (!row) {
      await releaseUndo(entry.id);
      return { ok: false, error: 'That order is already here.' };
    }
    await activityQuery(actor, { action: 'order_restored', kind: 'order', targetId: entry.targetId, targetName: entry.targetName });
    return { ok: true };
  } catch (error) {
    await releaseUndo(entry.id).catch(() => undefined);
    throw error;
  }
}

// ── Home and the live check ───────────────────────────────────────

export interface OrderPulse {
  toPack: number;
  packing: number;
  sent: number;
  /** Riders not booked for another reason than their price. */
  riderProblems: number;
  /** Riders that wait for a yes to a new price. */
  riderPrices: number;
  stuckPayments: number;
  ordersToday: number;
  soldToday: number;
  itemsToday: number;
  lastPaidAt: string | null;
}

export async function getOrderPulse(): Promise<OrderPulse> {
  await ensureOrdersSchema();
  const today = new Date().toISOString().slice(0, 10);
  const [row] = await query(
    `SELECT COUNT(*) FILTER (WHERE ${IN_TAB.pack})::INT AS pack, COUNT(*) FILTER (WHERE ${IN_TAB.packing})::INT AS packing, COUNT(*) FILTER (WHERE ${IN_TAB.sent})::INT AS sent,
      COUNT(*) FILTER (WHERE (${RIDER_PROBLEM}) AND NOT COALESCE(${RIDER_PRICE}, FALSE))::INT AS rider, COUNT(*) FILTER (WHERE ${RIDER_PRICE})::INT AS price, COUNT(*) FILTER (WHERE ${STUCK_PAYMENT})::INT AS stuck,
      COUNT(*) FILTER (WHERE o.order_number IS NOT NULL AND o.status <> 'Cancelled' AND o.created_at >= $1::timestamptz)::INT AS today,
      COALESCE(SUM(COALESCE(o.amount_paid, o.price)) FILTER (WHERE o.payment_status = 'paid' AND COALESCE(o.paid_at, o.created_at) >= $1::timestamptz), 0)::FLOAT AS sold,
      COALESCE(SUM(o.total_quantity) FILTER (WHERE o.payment_status = 'paid' AND COALESCE(o.paid_at, o.created_at) >= $1::timestamptz), 0)::INT AS items,
      MAX(o.paid_at) AS last_paid
     FROM orders o`,
    [`${today}T00:00:00Z`]
  );
  return {
    toPack: row.pack, packing: row.packing, sent: row.sent, riderProblems: row.rider, riderPrices: row.price, stuckPayments: row.stuck,
    ordersToday: row.today, soldToday: Number(row.sold) || 0, itemsToday: row.items, lastPaidAt: row.last_paid ? new Date(row.last_paid).toISOString() : null
  };
}

/** Paid orders whose rider now costs more than the customer paid, oldest first. */
export async function listRiderPrices(): Promise<Order[]> {
  if (!isDbConfigured) return [];
  await ensureOrdersSchema();
  return (await query(`SELECT o.* FROM orders o WHERE ${RIDER_PRICE} ORDER BY o.created_at ASC LIMIT 50`, [])).map(mapOrderRow);
}

/** Website orders paid since the open screen last looked, for the "new paid order" message. */
export async function paidSince(since: string): Promise<{ id: number; orderNumber?: string; customerName: string; price: number }[]> {
  const rows = await sql`
    SELECT id, order_number, customer_name, price FROM orders
    WHERE payment_status = 'paid' AND source <> 'admin' AND paid_at > ${since}::timestamptz ORDER BY paid_at DESC LIMIT 5
  `;
  return rows.map((row: any) => ({ id: Number(row.id), orderNumber: row.order_number ? `RD-${row.order_number}` : undefined, customerName: row.customer_name, price: Number(row.price) }));
}

// ── Report ────────────────────────────────────────────────────────

export const REPORT_PERIODS = [
  { key: 'today', label: 'Today' },
  { key: 'week', label: '7 days' },
  { key: 'month', label: '30 days' },
  { key: 'all', label: 'All time' }
] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number]['key'];

export function periodStart(period: ReportPeriod, now = new Date()): Date {
  if (period === 'all') return new Date(0);
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - (period === 'today' ? 0 : period === 'week' ? 6 : 29));
  return day;
}

export interface WorkerLine {
  id: string;
  name: string;
  active: boolean;
  isOwner: boolean;
  sales: number;
  salesMoney: number;
  packed: number;
  sent: number;
  payments: number;
  products: number;
}

export interface Report {
  sold: number;
  orders: number;
  items: number;
  from: { key: 'website' | 'person' | 'whatsapp'; label: string; orders: number; money: number }[];
  best: { name: string; slug: string; items: number; money: number }[];
  days: { day: string; money: number }[];
  workers: WorkerLine[];
  /** When the shop started writing down who did what. */
  recordingSince: string | null;
}

export async function getReport(period: ReportPeriod): Promise<Report> {
  await Promise.all([ensureOrdersSchema(), ensureActivityTable()]);
  const since = periodStart(period).toISOString();
  const paidIn = "o.payment_status = 'paid' AND COALESCE(o.paid_at, o.created_at) >= $1::timestamptz";
  const [[total], from, best, days, workers, [first]] = await Promise.all([
    query(`SELECT COALESCE(SUM(COALESCE(o.amount_paid, o.price)), 0)::FLOAT AS sold, COUNT(*)::INT AS orders, COALESCE(SUM(o.total_quantity), 0)::INT AS items FROM orders o WHERE ${paidIn}`, [since]),
    query(
      `SELECT CASE WHEN ${FROM.whatsapp} THEN 'whatsapp' WHEN ${FROM.website} THEN 'website' ELSE 'person' END AS key, COUNT(*)::INT AS orders,
        SUM(COALESCE(o.amount_paid, o.price))::FLOAT AS money FROM orders o WHERE ${paidIn} GROUP BY 1`, [since]),
    query(
      `SELECT x."productSlug" AS slug, MAX(x."productName") AS name, SUM(x.quantity)::INT AS items, SUM(x."lineTotal")::FLOAT AS money
       FROM orders o, jsonb_to_recordset(o.items) AS x("productSlug" TEXT, "productName" TEXT, quantity INTEGER, "lineTotal" NUMERIC)
       WHERE ${paidIn} GROUP BY 1 ORDER BY items DESC, money DESC LIMIT 6`, [since]),
    query(
      `SELECT to_char(COALESCE(o.paid_at, o.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, SUM(COALESCE(o.amount_paid, o.price))::FLOAT AS money
       FROM orders o WHERE ${paidIn} GROUP BY 1 ORDER BY 1`, [periodStart(period === 'all' || period === 'today' ? 'month' : period).toISOString()]),
    query(
      `SELECT m.id, m.name, m.active, m.is_owner,
        (SELECT COUNT(*)::INT FROM orders o WHERE o.created_by_id = m.id AND o.status <> 'Cancelled' AND o.created_at >= $1::timestamptz) AS sales,
        (SELECT COALESCE(SUM(COALESCE(o.amount_paid, o.price)), 0)::FLOAT FROM orders o WHERE o.created_by_id = m.id AND o.payment_status = 'paid' AND o.created_at >= $1::timestamptz) AS sales_money,
        COUNT(DISTINCT a.target_id) FILTER (WHERE a.action = 'order_status' AND a.after->>'status' = 'Packing')::INT AS packed,
        COUNT(DISTINCT a.target_id) FILTER (WHERE a.action = 'order_status' AND a.after->>'status' IN ('Sent', 'Ready to collect'))::INT AS sent,
        COUNT(DISTINCT a.target_id) FILTER (WHERE a.action = 'order_paid')::INT AS payments,
        COUNT(DISTINCT a.target_id) FILTER (WHERE a.action = 'product_added')::INT AS products
       FROM admin_members m LEFT JOIN admin_activity a ON a.actor_id = m.id AND a.at >= $1::timestamptz
       GROUP BY m.id ORDER BY m.is_owner DESC, m.active DESC, m.name`, [since]),
    sql`SELECT MIN(at) AS at FROM admin_activity`
  ]);
  const label = { website: 'Website', person: 'In person', whatsapp: 'WhatsApp' } as const;
  return {
    sold: Number(total.sold) || 0, orders: total.orders, items: total.items,
    from: (['website', 'person', 'whatsapp'] as const).map((key) => { const row = from.find((entry) => entry.key === key); return { key, label: label[key], orders: row?.orders ?? 0, money: Number(row?.money) || 0 }; }),
    best: best.map((row) => ({ name: String(row.name).trim(), slug: row.slug, items: row.items, money: Number(row.money) || 0 })),
    days: days.map((row) => ({ day: row.day, money: Number(row.money) || 0 })),
    workers: workers
      .map((row) => ({ id: row.id, name: row.name, active: row.active, isOwner: row.is_owner, sales: row.sales, salesMoney: Number(row.sales_money) || 0, packed: row.packed, sent: row.sent, payments: row.payments, products: row.products }))
      .filter((row) => row.active || row.sales + row.packed + row.sent + row.payments + row.products > 0),
    recordingSince: first?.at ? new Date(first.at).toISOString() : null
  };
}
