import { ensureOrdersSchema } from '@/lib/catalog-db';
import { sql } from '@/lib/db';
import { productKind, type ProductKind } from '@/lib/product-display';
import { applyRule, cleanCode, discountLabel, discountState, discountWords, nudgeWords, type Applied, type Discount, type DiscountFields, type DiscountRule, type DiscountState, type Offer, type OfferAnswer, type OfferLine, type ShopOffer } from '@/lib/discounts';

/** Discounts as they are kept, and which one a basket gets. */

const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);
const toDiscount = (row: any): Discount => ({
  id: Number(row.id), name: row.name, code: row.code, rule: (typeof row.rule === 'string' ? JSON.parse(row.rule) : row.rule) as DiscountRule, isOn: row.is_on === true,
  startsAt: iso(row.starts_at), endsAt: iso(row.ends_at), maxUses: row.max_uses === null ? null : Number(row.max_uses), once: row.once === true, newOnly: row.new_only === true
});
/** A phone number as the database compares it, whichever way it was typed. */
const nine = (phone = '') => phone.replace(/\D/g, '').slice(-9);

export interface DiscountRow extends Discount {
  state: DiscountState;
  uses: number;
  /** Taken off paid orders, and what those orders brought in. */
  given: number;
  sold: number;
  by: string | null;
}

export async function listDiscounts(): Promise<DiscountRow[]> {
  await ensureOrdersSchema();
  const rows = await sql`
    SELECT d.*, discount_uses(d.id) AS uses, COALESCE(s.given, 0) AS given, COALESCE(s.sold, 0) AS sold
    FROM discounts d LEFT JOIN (
      SELECT discount_id, SUM(discount) AS given, SUM(price) AS sold FROM orders
      WHERE discount_id IS NOT NULL AND payment_status = 'paid' AND status <> 'Cancelled' GROUP BY discount_id
    ) s ON s.discount_id = d.id
    WHERE d.removed_at IS NULL ORDER BY d.id DESC
  `;
  return rows.map((row: any) => {
    const discount = toDiscount(row);
    const uses = Number(row.uses);
    return { ...discount, uses, state: discountState(discount, uses), given: Number(row.given), sold: Number(row.sold), by: row.created_by_name };
  });
}

export async function getDiscount(id: number): Promise<Discount | null> {
  await ensureOrdersSchema();
  const [row] = await sql`SELECT * FROM discounts WHERE id = ${id} AND removed_at IS NULL`;
  return row ? toDiscount(row) : null;
}

export interface DiscountFigures { orders: number; given: number; sold: number; /** What an order is worth with a discount, and without one. */ withOne: number; without: number }

/** What discounts did in the last 30 days. */
export async function discountFigures(): Promise<DiscountFigures> {
  await ensureOrdersSchema();
  const [row] = await sql`
    SELECT COUNT(*) FILTER (WHERE discount_id IS NOT NULL)::INTEGER AS orders,
      COALESCE(SUM(discount) FILTER (WHERE discount_id IS NOT NULL), 0) AS given, COALESCE(SUM(price) FILTER (WHERE discount_id IS NOT NULL), 0) AS sold,
      COALESCE(AVG(price) FILTER (WHERE discount_id IS NOT NULL), 0) AS with_one, COALESCE(AVG(price) FILTER (WHERE discount_id IS NULL), 0) AS without
    FROM orders WHERE payment_status = 'paid' AND status <> 'Cancelled' AND created_at > NOW() - INTERVAL '30 days'
  `;
  return { orders: Number(row.orders), given: Number(row.given), sold: Number(row.sold), withOne: Math.round(Number(row.with_one)), without: Math.round(Number(row.without)) };
}

export class CodeTaken extends Error {}

export async function saveDiscount(id: number | null, fields: DiscountFields, by: string): Promise<Discount | null> {
  await ensureOrdersSchema();
  const values = [fields.name.trim(), fields.code, JSON.stringify(fields.rule), fields.startsAt, fields.endsAt, fields.maxUses, fields.once, fields.newOnly] as const;
  try {
    const [row] = id === null
      ? await sql`
          INSERT INTO discounts (name, code, rule, starts_at, ends_at, max_uses, once, new_only, created_by_name)
          VALUES (${values[0]}, ${values[1]}, ${values[2]}::jsonb, ${values[3]}, ${values[4]}, ${values[5]}, ${values[6]}, ${values[7]}, ${by}) RETURNING *
        `
      : await sql`
          UPDATE discounts SET name = ${values[0]}, code = ${values[1]}, rule = ${values[2]}::jsonb, starts_at = ${values[3]}, ends_at = ${values[4]},
            max_uses = ${values[5]}, once = ${values[6]}, new_only = ${values[7]}, updated_at = NOW()
          WHERE id = ${id} AND removed_at IS NULL RETURNING *
        `;
    return row ? toDiscount(row) : null;
  } catch (error: any) {
    if (error?.code === '23505') throw new CodeTaken();
    throw error;
  }
}

export async function switchDiscount(id: number, on: boolean): Promise<Discount | null> {
  await ensureOrdersSchema();
  const [row] = await sql`UPDATE discounts SET is_on = ${on}, updated_at = NOW() WHERE id = ${id} AND removed_at IS NULL RETURNING *`;
  return row ? toDiscount(row) : null;
}

/** Off the list and out of the shop. Orders that used it keep its name. */
export async function removeDiscount(id: number): Promise<Discount | null> {
  await ensureOrdersSchema();
  const [row] = await sql`UPDATE discounts SET is_on = FALSE, removed_at = NOW() WHERE id = ${id} AND removed_at IS NULL RETURNING *`;
  return row ? toDiscount(row) : null;
}

/** Everything that counts right now, codes too. */
export async function runningDiscounts(phone = ''): Promise<Discount[]> {
  await ensureOrdersSchema();
  const rows = await sql`
    SELECT * FROM discounts
    WHERE removed_at IS NULL AND is_on AND (starts_at IS NULL OR starts_at <= NOW()) AND (ends_at IS NULL OR ends_at > NOW())
      AND (max_uses IS NULL OR discount_uses(id, ${nine(phone)}) < max_uses)
    ORDER BY id
  `;
  return rows.map(toDiscount);
}

// ── What a basket gets ────────────────────────────────────────────

/** What the shop may show: the ones that come off by themselves. A code is never given away, only that one exists. */
export async function shopOffers(): Promise<{ offers: ShopOffer[]; codes: boolean }> {
  const running = await runningDiscounts();
  return {
    offers: running.filter((discount) => !discount.code).map(({ id, name, rule, endsAt, newOnly }) => ({ id, name, label: discountLabel(rule), words: discountWords(rule), on: rule.on, types: rule.types, products: rule.products, endsAt, newOnly })),
    codes: running.some((discount) => discount.code)
  };
}

/** Why this phone number can't have it, or null. An unknown number is not refused yet. */
async function refusal(discount: Discount, phone: string): Promise<string | null> {
  if (!(discount.once || discount.newOnly) || nine(phone).length < 9) return null;
  const [past] = await sql`SELECT * FROM discount_history(${discount.id}, ${nine(phone)})`;
  if (discount.once && past?.used) return 'This phone number already used it.';
  return discount.newOnly && past?.bought ? 'It is only for a first order.' : null;
}

const missingWords = (discount: Discount, applied: Applied) => (applied.next ? `${nudgeWords(discount.rule, applied.next)}.` : 'It is not for what is in your bag.');

/**
 * The best discount for a basket: one, never two together. `code` is what the
 * customer typed. Without a phone number the ones "once for each customer" and
 * "first order" wait: they are checked, and given, at the payment step.
 */
export async function findOffer(lines: OfferLine[], { phone = '', code = '', fee = null }: { phone?: string; code?: string | null; fee?: number | null }): Promise<OfferAnswer> {
  const typed = cleanCode(code ?? '');
  const known = nine(phone).length === 9;
  const running = await runningDiscounts(phone);
  let codeError: string | null = null;
  let mine: Discount | undefined;
  if (typed) {
    mine = running.find((discount) => discount.code === typed);
    if (!mine) codeError = await deadCode(typed);
    else {
      const refused = await refusal(mine, phone);
      const applied = applyRule(mine.rule, lines, fee);
      if (refused) codeError = refused;
      else if (!applied.reached) codeError = fee !== null && mine.rule.give === 'delivery' && applied.next === null ? 'Your delivery is free already.' : missingWords(mine, applied);
      if (codeError) mine = undefined;
    }
  }
  const able: Discount[] = mine ? [mine] : [];
  for (const discount of running) if (!discount.code && (known || !(discount.once || discount.newOnly)) && !(await refusal(discount, phone))) able.push(discount);

  const tried = able.map((discount) => ({ discount, applied: applyRule(discount.rule, lines, fee) }));
  // Free delivery is worth something nobody can say yet, so real money goes first until the price is known.
  const best = tried.filter(({ applied }) => applied.reached).sort((a, b) => b.applied.off - a.applied.off || Number(Boolean(b.discount.code)) - Number(Boolean(a.discount.code)))[0];
  if (mine && best && best.discount !== mine) codeError = `You already get more with “${best.discount.name}”.`;

  // One nudge: the nearest thing that gives more than they have now.
  const near = tried
    .filter(({ applied }) => applied.next && (applied.next.by === 'pieces' ? applied.next.missing <= 5 : true) && (applied.next.gain > (best?.applied.off ?? 0)))
    .map(({ discount, applied }) => ({ discount, next: applied.next!, far: applied.next!.missing / (applied.next!.by === 'pieces' ? 5 : 200) }))
    .sort((a, b) => a.far - b.far)[0];
  const waits = known ? undefined : running.find((discount) => !discount.code && (discount.once || discount.newOnly) && applyRule(discount.rule, lines, fee).reached);

  return {
    offer: best ? { id: best.discount.id, name: best.discount.name, code: best.discount.code, words: discountWords(best.discount.rule), goods: best.applied.goods, delivery: best.applied.delivery, off: best.applied.off, later: best.discount.rule.give === 'delivery' && fee === null } : null,
    nudge: near && near.far <= 1 ? nudgeWords(near.discount.rule, near.next) : waits ? `${waits.newOnly ? 'First order? ' : ''}${discountWords(waits.rule)}. We check it at checkout` : null,
    codeError
  };
}

/** A code that does nothing now: say why, without giving away the ones that wait to start. */
async function deadCode(code: string): Promise<string> {
  const [row] = await sql`SELECT *, discount_uses(id) AS uses FROM discounts WHERE code = ${code} AND removed_at IS NULL`;
  if (!row) return 'That code is not right. Check the letters.';
  const state = discountState(toDiscount(row), Number(row.uses));
  return state === 'ended' ? 'That code has ended.' : 'That code is not on right now.';
}

/** One discount a team member picked for someone in front of them. */
export async function offerById(id: number, lines: OfferLine[], { phone = '', fee = 0 }: { phone?: string; fee?: number }): Promise<{ offer: Offer } | { error: string }> {
  const discount = (await runningDiscounts(phone)).find((entry) => entry.id === id);
  if (!discount) return { error: 'That discount is not running any more.' };
  if ((discount.once || discount.newOnly) && nine(phone).length < 9) return { error: `“${discount.name}” needs the customer’s phone number.` };
  const refused = await refusal(discount, phone);
  if (refused) return { error: `${discount.name}: ${refused}` };
  const applied = applyRule(discount.rule, lines, fee);
  if (!applied.reached) return { error: `${discount.name}: ${missingWords(discount, applied)}` };
  return { offer: { id, name: discount.name, code: discount.code, words: discountWords(discount.rule), goods: applied.goods, delivery: applied.delivery, off: applied.off, later: false } };
}

// ── Learning from past orders ─────────────────────────────────────

export const LOOK_BACK_DAYS = 60;

interface PastOrder { spend: number; pieces: number; fee: number; lines: OfferLine[] }

async function pastOrders(): Promise<PastOrder[]> {
  await ensureOrdersSchema();
  const [orders, products] = await Promise.all([
    sql`SELECT items, delivery_fee FROM orders WHERE payment_status = 'paid' AND status <> 'Cancelled' AND created_at > NOW() - ${LOOK_BACK_DAYS} * INTERVAL '1 day' ORDER BY id DESC LIMIT 3000`,
    sql`SELECT slug, name, category, price, wholesale_price FROM products`
  ]);
  const known = new Map(products.map((row: any) => [row.slug, { kind: productKind({ name: row.name, category: row.category ?? '', description: '' }), price: Number(row.price), bulk: Number(row.wholesale_price) || null }] as const));
  return orders.map((row: any) => {
    const items = (typeof row.items === 'string' ? JSON.parse(row.items) : row.items) as Array<{ productSlug: string; unitPrice: number; quantity: number }>;
    const lines = (Array.isArray(items) ? items : []).map((item) => {
      const product = known.get(item.productSlug) as { kind: ProductKind; price: number; bulk: number | null } | undefined;
      const unitPrice = Number(item.unitPrice) || 0;
      return { slug: item.productSlug, kind: product?.kind ?? 'other', price: product?.bulk === unitPrice ? product.price : unitPrice, unitPrice, quantity: Number(item.quantity) || 0 };
    });
    return { lines, fee: Number(row.delivery_fee) || 0, spend: lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0), pieces: lines.reduce((sum, line) => sum + line.quantity, 0) };
  }).filter((order: PastOrder) => order.spend > 0);
}

export interface PastCheck { orders: number; got: number; /** Money is hidden from people who may not see the figures. */ cost: number | null; sold: number | null; close: number; closeBy: number; by: 'spend' | 'pieces' }

/** What a discount would have done to the orders of the last two months, before a cedi is spent on it. */
export async function tryOnPast(rule: DiscountRule): Promise<PastCheck> {
  const orders = await pastOrders();
  const check = { orders: orders.length, got: 0, cost: 0, sold: 0, close: 0, closeBy: 0, by: rule.give === 'gift' ? ('pieces' as const) : rule.by };
  for (const order of orders) {
    const applied = applyRule(rule, order.lines, order.fee);
    if (applied.reached) { check.got += 1; check.cost += applied.off; check.sold += order.spend; }
    else if (applied.next && applied.next.missing <= (check.by === 'pieces' ? 2 : order.spend * 0.5)) { check.close += 1; check.closeBy += applied.next.missing; }
  }
  return { ...check, cost: Math.round(check.cost), sold: Math.round(check.sold), closeBy: check.close ? Math.round(check.closeBy / check.close) : 0 };
}

export interface ShopHabits { orders: number; /** What the order in the middle was worth, and how many pieces. */ spend: number; pieces: number; /** In stock for a month or more, and not sold once in two. */ slow: string[] }

export async function shopHabits(): Promise<ShopHabits> {
  const [orders, products] = await Promise.all([pastOrders(), sql`SELECT slug, variants, visibility, created_at FROM products`]);
  const middle = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
  const sold = new Set(orders.flatMap((order) => order.lines.map((line) => line.slug)));
  const slow = products.filter((row: any) => {
    const variants = (typeof row.variants === 'string' ? JSON.parse(row.variants) : row.variants) as Array<{ stockStatus?: string; inventory?: number }> | null;
    return row.visibility !== 'hidden' && !sold.has(row.slug) && Date.now() - new Date(row.created_at).getTime() > 30 * 86_400_000 && (variants ?? []).some((variant) => variant.stockStatus !== 'out_of_stock' && variant.inventory !== 0);
  }).map((row: any) => String(row.slug));
  return { orders: orders.length, spend: Math.round(middle(orders.map((order) => order.spend))), pieces: middle(orders.map((order) => order.pieces)), slow };
}
