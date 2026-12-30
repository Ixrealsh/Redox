import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { onlyChanged } from '@/lib/activity';
import { recordActivity } from '@/lib/activity-db';
import { requireStaff, type Needs } from '@/lib/admin-auth';
import { getOrderDesk } from '@/lib/admin-order-desk';
import { MOST_SLIPS, removeOrder, saveOrderContact, setPaidBy, takeForPrint } from '@/lib/admin-orders-db';
import {
  editDbInPersonOrder,
  getDbOrderById,
  markDbOrderPaid,
  markDbOrderRefunded,
  moveDbOrderStock,
  revertDbOrderToUnpaid,
  setDbOrderStatus,
  updateDbOrderSmsDetails
} from '@/lib/catalog-db';
import { sql } from '@/lib/db';
import { isPhonePayment } from '@/lib/in-person-payment';
import { clearUnconfirmedOrders, describeCleanup } from '@/lib/order-cleanup';
import { parseCleanupCriteria, SINGLE_ORDER_CRITERIA } from '@/lib/order-cleanup-rules';
import { samePieces, soldAt, whyNotEditable } from '@/lib/order-edit';
import { priceOrderDraft } from '@/lib/order-pricing';
import { orderLabel } from '@/lib/order-reference';
import { adminOrderEditSchema, resolveDiscount, sumOrderExtras } from '@/lib/order-schema';
import { applyOrderStatus } from '@/lib/order-status';
import { stepOf } from '@/lib/order-steps';
import { notifyOrderOnce, reconcilePendingPayments, resendOrderSms, settleOrderPayment } from '@/lib/payment-service';
import { formatGhanaPhone, isValidGhanaPhone } from '@/lib/phone';
import { cancelRelayForOrder, dispatchRelayForOrder, queueRelayDispatch, syncRelayOrder } from '@/lib/relay-dispatch';
import { SMS_HELD_TEXT } from '@/lib/sms';
import { can, type Staff } from '@/lib/staff-permissions';
import { ORDER_STATUSES, type Order } from '@/types/product';

export const dynamic = 'force-dynamic';
// Moving ten orders at once can mean ten texts, each given 8 seconds, four at a time.
export const maxDuration = 60;

/** What each button needs. An action that is not in this list does not exist. */
const NEEDS: Record<string, Needs> = {
  reconcile: ['orders_pack', 'orders_money'],
  clearUnconfirmed: 'orders_remove',
  editOrder: ['orders_sell', 'orders_money'],
  editContact: 'orders_pack',
  verifyPayment: 'orders_view',
  markPaid: 'orders_money',
  markUnpaid: 'orders_money',
  markRefunded: 'orders_money',
  resendSms: ['orders_pack', 'orders_sell'],
  updateSms: ['orders_pack', 'orders_sell'],
  relayDispatch: 'orders_pack',
  relayRefresh: 'orders_pack',
  relayCancel: 'orders_pack',
  updateStatus: 'orders_pack',
  updateMany: 'orders_pack',
  print: 'orders_view',
  cancel: 'orders_remove',
  note: 'orders_view'
};

const no = (error: string, status: number, extra: Record<string, unknown> = {}) => NextResponse.json({ error, ...extra }, { status });
const yes = (body: Record<string, unknown>) => NextResponse.json({ success: true, ...body });
const nameOf = (order: Order) => `${order.orderNumber ?? 'Checkout'} · ${order.customerName || 'Walk-in customer'}`;
const about = (order: Order) => ({ kind: 'order' as const, targetId: order.id, targetName: nameOf(order) });

const contactSchema = z.object({
  customerName: z.string().trim().min(1, 'Type the customer’s name.').max(255),
  customerPhone: z.string().trim().max(100).refine((phone) => isValidGhanaPhone(formatGhanaPhone(phone)), 'Type a Ghana phone number, like 024 123 4567.'),
  customerEmail: z.union([z.email('Check the email address.').max(255), z.literal('')]),
  shippingAddress: z.string().trim().max(500),
  shippingCity: z.string().trim().max(255)
});

/** Whoever recorded a sale may fix it. Anyone else's needs the "Confirm payments" switch. */
async function mayEdit(staff: Staff, orderId: number): Promise<boolean> {
  if (can(staff, 'orders_money')) return true;
  const [row] = await sql`SELECT created_by_id FROM orders WHERE id = ${orderId}`;
  return row?.created_by_id === staff.id;
}

async function editInPerson(staff: Staff, order: Order, body: any) {
  const why = whyNotEditable(order);
  if (why) return no(why, 409);
  if (!(await mayEdit(staff, order.id))) return no('Only the person who recorded this sale, or someone who confirms payments, can change it.', 403);
  // A number that was already on the order is not questioned again.
  const samePhone = String(body?.customerPhone ?? '').trim() === order.customerPhone;
  const parsed = adminOrderEditSchema.safeParse(samePhone ? { ...body, customerPhone: '' } : body);
  if (!parsed.success) return no(parsed.error.issues[0]?.message ?? 'Check the order.', 400);
  const input = { ...parsed.data, ...(samePhone ? { customerPhone: order.customerPhone } : {}) };
  // The same pieces: they stay exactly as sold, even when the product has since changed or gone.
  const pricing = samePieces(input.items, order.items) ? null : await priceOrderDraft(input.items, {
    // Pieces already sold on this order may have brought the count to zero. The
    // database checks only the extra ones needed.
    applyServiceCharge: false, allowOutOfStock: true, sold: soldAt(order.items)
  });
  if (pricing && !pricing.ok) return no(pricing.error, pricing.status);
  const draft = pricing?.draft ?? { items: order.items, subtotal: Math.round(order.items.reduce((sum, item) => sum + item.lineTotal, 0) * 100) / 100, summaryColor: order.selectedColor, summarySize: order.selectedSize, totalQuantity: order.totalQuantity };
  const extras = (input.extras || []).map((extra) => ({ label: extra.label.trim(), amount: Math.round(extra.amount * 100) / 100 }));
  const bill = Math.round((draft.subtotal + sumOrderExtras(extras) + (order.deliveryFee || 0)) * 100) / 100;
  const discount = resolveDiscount(bill, input.discountType, input.discountValue);
  const total = Math.round((bill - discount) * 100) / 100;
  const more = order.paymentStatus === 'paid' && total > (order.amountPaid ?? order.price);
  if (more && body?.confirmAdditionalPaid !== true) return no('Confirm that the extra money was received first.', 400);
  const primary = draft.items[0];
  const updated = await editDbInPersonOrder(order.id, {
    productId: primary.productId, productName: primary.productName, productSlug: primary.productSlug,
    selectedColor: draft.summaryColor, selectedSize: draft.summarySize, items: draft.items, totalQuantity: draft.totalQuantity,
    subtotal: draft.subtotal, extras, discount, price: total, amountPaid: more ? total : order.amountPaid,
    customerName: input.customerName || 'Walk-in customer', customerPhone: input.customerPhone, customerEmail: input.customerEmail,
    shippingAddress: input.shippingAddress, shippingCity: input.shippingCity, paymentNote: input.note
  }, input.allowOutOfStock === true);
  // Taken off by hand, so it is free for somebody else again.
  if (order.offer && !discount) await sql`UPDATE orders SET discount_id = NULL, discount_name = NULL, discount_code = NULL WHERE id = ${order.id}`;
  const shape = (o: Order) => ({
    items: o.items.map((item) => `${item.quantity} × ${item.productName.trim()} ${item.color} ${item.size}`), total: o.price, customerName: o.customerName,
    customerPhone: o.customerPhone, customerEmail: o.customerEmail, shippingAddress: o.shippingAddress, shippingCity: o.shippingCity, note: o.paymentNote ?? ''
  });
  const { before, after: now } = onlyChanged(shape(order), shape(updated));
  if (Object.keys(now).length) await recordActivity(staff, { action: 'order_edited', ...about(updated), before, after: now });
  return yes({ order: updated, message: 'Saved' });
}

/** The steps an order has before anyone works on it, and the ones where its pieces belong to it. */
const NOT_STARTED = ['Cancelled', 'Payment Failed', 'Awaiting Payment'];
const IN_WORK = ['Pending', 'Processing', 'Shipped', 'Delivered'];

type Moved =
  | { ok: true; order: Order; message: string; smsSent: boolean; smsFailed: boolean }
  | { ok: false; error: string; status: number; moved?: true };

/**
 * Puts one order in any step, at any time, with all that goes with it: the text
 * to the customer, the pieces in stock, and who did it in the record.
 */
async function moveOrder(staff: Staff, order: Order, status: string, options: { from?: unknown; reason?: unknown; text?: boolean; returnStock?: boolean } = {}): Promise<Moved> {
  // The screen it was pressed on may be old: someone else can have moved it since.
  if (options.from && order.status !== options.from) return { ok: false, error: `${order.orderNumber ?? 'It'} was already moved. It is now: ${stepOf(order).label}.`, status: 409, moved: true };
  // Cancelling, and undoing it, belong to the people trusted with that.
  if ((status === 'Cancelled' || order.status === 'Cancelled') && !can(staff, 'orders_remove')) return { ok: false, error: 'You don’t have access to cancel orders. Ask the main admin.', status: 403 };
  // "To pack" is for orders with a number, and packing is what gives a checkout its number.
  if (status === 'Pending' && !order.orderNumber) await setDbOrderStatus(order.id, 'Processing');
  const result = await applyOrderStatus(order.id, status, { text: options.text !== false });
  if (!result.ok) return result;
  let stock = '';
  if (status === 'Cancelled' && options.returnStock !== false && (await moveDbOrderStock(order.id, true))) stock = ' The pieces are back in stock.';
  if (NOT_STARTED.includes(order.status) && IN_WORK.includes(status) && (await moveDbOrderStock(order.id, false))) stock = ' The pieces were taken out of stock again.';
  if (stock) for (const path of ['/', '/shop']) revalidatePath(path);
  const updated = result.order ?? order;
  if (order.status !== status) {
    const reason = String(options.reason || '').trim().slice(0, 300);
    await recordActivity(staff, { action: 'order_status', ...about(updated), before: { status: stepOf(order).label }, after: { status: stepOf(updated).label, ...(reason ? { reason } : {}) } });
  }
  const smsSent = result.shippedSmsSent === true;
  const smsFailed = result.shippedSmsSent === false;
  const why = result.shippedSmsReason === 'daily_limit' ? ' Today’s text limit is reached, so no text went out.' : result.shippedSmsReason === 'customer_phone_invalid' ? ' The phone number can’t get texts.' : ' The text did not go out.';
  return { ok: true, order: updated, smsSent, smsFailed, message: `${updated.orderNumber ?? 'Order'}: ${stepOf(updated).label}.${smsSent ? ' The customer got a text.' : smsFailed ? why : ''}${stock}` };
}

/** Orders moved together in one request. The screen sends more than this in turns. */
const MOST_MOVED = 10;

/** One order with everything about it, for the list where it opens. */
export async function GET(request: Request) {
  const auth = await requireStaff('orders_view');
  if ('response' in auth) return auth.response;
  try {
    const desk = await getOrderDesk(auth.staff, new URL(request.url).searchParams.get('id') ?? '');
    return desk ? NextResponse.json(desk, { headers: { 'Cache-Control': 'no-store' } }) : no('That order is not here any more.', 404);
  } catch (error) {
    console.error('[orders] Opening an order failed:', error);
    return no('Could not open that order. Try again.', 503);
  }
}

/** Everything that can be done to an order. Each action checks its own switch, then writes down who did it. */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const action = String(body?.action || '');
  if (!(action in NEEDS)) return no('Unknown action.', 400);
  const auth = await requireStaff(NEEDS[action]);
  if ('response' in auth) return auth.response;
  const { staff } = auth;

  try {
    if (action === 'reconcile') {
      const result = await reconcilePendingPayments({ limit: 50, minAgeSeconds: 0, source: 'admin' });
      return yes({
        message: result.rescued > 0
          ? `${result.rescued} order${result.rescued === 1 ? ' was' : 's were'} paid after all, and ${result.rescued === 1 ? 'is' : 'are'} now ready to pack.`
          : result.checked > 0 ? `Checked ${result.checked}. No new payments.` : 'Nothing is waiting for a payment.'
      });
    }

    // Slips, one or many. Printing one that waits starts its packing, for people who pack.
    if (action === 'print') {
      const ids = [...new Set<number>(Array.isArray(body?.orderIds) ? body.orderIds.map(Number) : [])].filter((id) => Number.isSafeInteger(id) && id > 0 && id < 2 ** 31).slice(0, MOST_SLIPS);
      if (!ids.length) return no('Which order?', 400);
      const { orders, started, taken } = await takeForPrint(ids, { pack: can(staff, 'orders_pack'), onlyWaiting: body?.start === true && can(staff, 'orders_pack') });
      for (const order of started) await recordActivity(staff, { action: 'order_status', ...about(order), before: { status: 'To pack' }, after: { status: stepOf(order).label } });
      if (!orders.length) {
        return taken.length ? no(`${taken[0]!.by ?? 'Someone'} already started ${taken.length === 1 ? `packing ${taken[0]!.number}` : 'packing these'}. Open the order if you need the slip again.`, 409, { taken }) : no('There is no slip for that yet.', 404);
      }
      const late = taken.length ? ` ${taken.length} left out: someone already started ${taken.length === 1 ? 'it' : 'them'}.` : '';
      return yes({
        orders, started: started.map((order) => order.id),
        message: started.length ? `${started.length === 1 ? `${started[0]!.orderNumber} is` : `${started.length} orders are`} being packed.${late}` : orders.length === 1 ? 'Here is the slip' : `${orders.length} slips`
      });
    }

    // Many orders, one step. Each one is moved, texted and written down like it is alone, so one that fails never stops the others.
    if (action === 'updateMany') {
      const ids = [...new Set<number>(Array.isArray(body?.orderIds) ? body.orderIds.map(Number) : [])].filter((id) => Number.isSafeInteger(id) && id > 0 && id < 2 ** 31);
      const status = String(body?.status || '');
      if (!ids.length) return no('Choose the orders first.', 400);
      if (ids.length > MOST_MOVED) return no(`At most ${MOST_MOVED} orders at once.`, 400);
      if (!(ORDER_STATUSES as readonly string[]).includes(status)) return no('Choose where they go.', 400);
      if (status === 'Cancelled' && !can(staff, 'orders_remove')) return no('You don’t have access to cancel orders. Ask the main admin.', 403);
      const results: Array<{ id: number; number: string | null; ok: boolean; error?: string; smsSent?: boolean; smsFailed?: boolean }> = [];
      const queue = [...ids];
      const work = async () => {
        for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
          const order = await getDbOrderById(id).catch(() => undefined);
          if (!order) { results.push({ id, number: null, ok: false, error: 'It is not here any more.' }); continue; }
          const number = order.orderNumber ?? null;
          try {
            const moved = await moveOrder(staff, order, status, { text: body?.text !== false });
            results.push(moved.ok ? { id, number: moved.order.orderNumber ?? number, ok: true, smsSent: moved.smsSent, smsFailed: moved.smsFailed } : { id, number, ok: false, error: moved.error });
          } catch (error) {
            console.error(`[orders] Moving order ${id} failed:`, error);
            results.push({ id, number, ok: false, error: 'That did not work.' });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, ids.length) }, work));
      return yes({ results: ids.map((id) => results.find((result) => result.id === id)) });
    }

    // Clear checkouts nobody paid for: many at once, or one row. Never anything with an order number.
    if (action === 'clearUnconfirmed') {
      const singleId = Number(body?.orderId);
      const single = Number.isSafeInteger(singleId) && singleId > 0;
      const criteria = single ? SINGLE_ORDER_CRITERIA : parseCleanupCriteria(body);
      if (!criteria) return no('Choose which ones to clear.', 400);
      const cleanup = await clearUnconfirmedOrders(criteria, single ? { orderIds: [singleId] } : {});
      if (cleanup.cleared > 0) await recordActivity(staff, { action: 'orders_cleared', kind: 'order', after: { count: cleanup.cleared } });
      return yes({ message: single && cleanup.cleared === 0 && cleanup.kept[0] ? `Not cleared: ${cleanup.kept[0].reason}` : describeCleanup(cleanup), cleanup });
    }

    const orderId = Number(body?.orderId);
    if (!Number.isSafeInteger(orderId) || orderId <= 0) return no('Which order?', 400);
    const order = await getDbOrderById(orderId);
    if (!order) return no('That order is not here any more.', 404);

    const locked = isPhonePayment(order.paymentReference);
    if (locked && (['editOrder', 'markPaid', 'markUnpaid', 'markRefunded'].includes(action) ||
      (['updateSms', 'editContact'].includes(action) && String(body?.customerPhone || '').trim() !== order.customerPhone))) {
      return no('A MoMo request was sent for this order, so Paystack decides if it is paid. Use “Check payment”.', 409);
    }

    switch (action) {
      case 'editOrder':
        return await editInPerson(staff, order, body);

      case 'editContact': {
        const parsed = contactSchema.safeParse(body);
        if (!parsed.success) return no(parsed.error.issues[0]?.message ?? 'Check the details.', 400);
        const updated = await saveOrderContact(orderId, parsed.data);
        if (!updated) return no('It is already on its way, so these can’t change any more.', 409);
        const shape = (o: Order) => ({ customerName: o.customerName, customerPhone: o.customerPhone, customerEmail: o.customerEmail, shippingAddress: o.shippingAddress, shippingCity: o.shippingCity });
        const { before, after: now } = onlyChanged(shape(order), shape(updated));
        if (Object.keys(now).length) await recordActivity(staff, { action: 'order_edited', ...about(updated), before, after: now });
        return yes({ message: 'Saved' });
      }

      case 'verifyPayment': {
        // Asking from the admin must never quietly put pieces back on sale.
        const result = await settleOrderPayment(order, { source: 'admin', allowStockRelease: false });
        return yes({ outcome: result.outcome, changed: result.transitioned, message: result.message, order: result.order });
      }

      case 'markPaid': {
        const note = String(body?.note || '').trim().slice(0, 400);
        const amount = Number(body?.amountPaid);
        const method = ['cash', 'mobile_money', 'bank_transfer'].includes(body?.channel) ? String(body.channel) : 'manual';
        const paid = Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : order.price;
        const result = await markDbOrderPaid(orderId, { amountPaid: paid, paidAt: new Date().toISOString(), channel: method, note: note || undefined, source: 'admin' });
        if (!result.transitioned || !result.order) return yes({ changed: false, message: 'It was already paid.' });
        await setPaidBy(orderId, staff);
        await recordActivity(staff, {
          action: 'order_paid', ...about(result.order),
          after: { amount: paid, method: { cash: 'Cash', mobile_money: 'Mobile money', bank_transfer: 'Bank transfer', manual: 'Not said' }[method], ...(note ? { note } : {}) }
        });
        const smsSent = body?.notifyCustomer === true ? await notifyOrderOnce(result.order) : false;
        queueRelayDispatch(result.order);
        return yes({ changed: true, smsSent, message: `${result.order.orderNumber ?? 'The order'} is paid${smsSent ? ', and the customer got a text' : ''}.` });
      }

      case 'markUnpaid':
      case 'markRefunded': {
        const back = action === 'markRefunded';
        const note = String(body?.note || '').trim().slice(0, 400);
        const result = back ? await markDbOrderRefunded(orderId, note || undefined) : await revertDbOrderToUnpaid(orderId, note || undefined);
        if (!result.transitioned) return yes({ changed: false, message: back ? 'It was already refunded.' : 'It was already not paid.' });
        if (!back) await setPaidBy(orderId, null);
        await recordActivity(staff, { action: back ? 'order_refunded' : 'order_unpaid', ...about(order), after: { amount: order.amountPaid ?? order.price, ...(note ? { note } : {}) } });
        return yes({ changed: true, message: back ? 'Marked as refunded. Send the money back yourself.' : 'Marked as not paid.' });
      }

      case 'resendSms':
      case 'updateSms': {
        if (action === 'updateSms' && order.source !== 'admin') return no('Change the phone under “Customer”.', 400);
        const sendNow = action === 'resendSms' || body?.sendSms === true;
        const phone = action === 'updateSms' ? String(body?.customerPhone || '').trim() : order.customerPhone;
        if (phone.length < 8 || phone.length > 100) return no('Type a phone number first.', 400);
        if (sendNow && !isValidGhanaPhone(formatGhanaPhone(phone))) return no('That is not a Ghana phone number, so it can’t get a text.', 400);
        // The text says "Order confirmed!". To someone who has not paid that would be a lie, and it costs money.
        if (sendNow && order.paymentStatus !== 'paid' && !(order.source === 'admin' && !locked)) return no('It is not paid yet, so a “confirmed” text would be wrong.', 400);
        const saved = await updateDbOrderSmsDetails(orderId, phone, sendNow);
        if (!saved) return no('That order is not here any more.', 404);
        if (!sendNow) return yes({ smsSent: saved.smsSent, message: 'Phone number saved.', order: saved });
        const again = saved.smsSent ? await resendOrderSms(saved) : null;
        const sent = again ? again.sent : await notifyOrderOnce(saved);
        const now = await getDbOrderById(orderId);
        if (sent) {
          await recordActivity(staff, { action: 'order_text', ...about(saved) });
          return yes({ smsSent: true, message: 'The customer got a text.', order: now });
        }
        const held = again?.reason ? SMS_HELD_TEXT[again.reason] : now?.smsDeferred ? SMS_HELD_TEXT.switched_off : undefined;
        return no(held ?? 'The text did not go out. Try again later.', 409, { order: now });
      }

      case 'relayDispatch':
      case 'relayRefresh':
      case 'relayCancel': {
        const result = action === 'relayDispatch'
          ? await dispatchRelayForOrder(orderId, {
              rebook: true,
              // Only the price this person was shown and agreed to; Relay refuses any other.
              ...(typeof body?.acceptPrice === 'number' && Number.isFinite(body.acceptPrice) && body.acceptPrice >= 0 ? { acceptPrice: body.acceptPrice } : {})
            })
          : action === 'relayRefresh' ? await syncRelayOrder(order) : await cancelRelayForOrder(order, String(body?.reason || '').trim() || undefined);
        if (result.ok && action !== 'relayRefresh') await recordActivity(staff, { action: action === 'relayDispatch' ? 'order_rider' : 'order_rider_cancelled', ...about(order) });
        return NextResponse.json({ success: result.ok, message: result.message, order: result.order || order, ...(result.ok ? {} : { error: result.message }) }, { status: result.ok ? 200 : 409 });
      }

      case 'updateStatus':
      case 'cancel': {
        const moved = await moveOrder(staff, order, action === 'cancel' ? 'Cancelled' : String(body?.status || ''), {
          from: action === 'cancel' ? undefined : body?.from, reason: body?.reason, text: body?.text !== false, returnStock: body?.returnStock !== false
        });
        if (!moved.ok) return no(moved.error, moved.status, moved.moved ? { moved: true } : {});
        const { order: updated, smsSent, smsFailed, message } = moved;
        return yes({ order: updated, smsSent, smsFailed, message });
      }

      case 'note': {
        const note = String(body?.note || '').trim().slice(0, 500);
        if (!note) return no('Type the note first.', 400);
        await recordActivity(staff, { action: 'order_note', ...about(order), after: { note } });
        return yes({ message: 'Note saved' });
      }
    }
    return no('Unknown action.', 400);
  } catch (error: any) {
    console.error(`[orders] "${action}" failed:`, error);
    // The database's own rules answer in words meant for people (P0001); anything else stays in the log.
    return no(error?.code === 'P0001' ? error.message : 'That did not work. Nothing was changed; try again.', error?.code === 'P0001' ? 409 : 500);
  }
}

export async function DELETE(request: Request) {
  const auth = await requireStaff('orders_remove');
  if ('response' in auth) return auth.response;
  try {
    const orderId = Number(new URL(request.url).searchParams.get('orderId'));
    const order = Number.isSafeInteger(orderId) && orderId > 0 ? await getDbOrderById(orderId) : undefined;
    if (!order) return no('That order is not here any more.', 404);
    if (isPhonePayment(order.paymentReference)) return no('Orders with a MoMo request are kept, so the money can always be traced.', 409);
    const activityId = await removeOrder(auth.staff, orderId);
    if (!activityId) return no('That order is not here any more.', 404);
    return yes({ message: `${orderLabel(order)} was removed. You can bring it back from Activity for 30 days.`, activityId });
  } catch (error) {
    console.error('[orders] Removing failed:', error);
    return no('Could not remove that order. Try again.', 500);
  }
}
