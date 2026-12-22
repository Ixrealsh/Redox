/**
 * Rules for keeping the admin's order list up to date without a button press.
 *
 * The panel reloads orders on a short timer while it is on screen, and runs
 * the scheduled payment check (the same job the cron runs) on a longer one,
 * so a customer who paid shows up as paid without the merchant doing anything.
 */

/** How often the order list reloads while the panel is on screen. */
export const ORDER_POLL_MS = 30_000;

/** Coming back to the tab reloads at once if the list is older than this. */
export const RESYNC_ON_RETURN_MS = 10_000;

/** How often the open panel asks Paystack about unpaid orders. */
export const PAYMENT_CHECK_MS = 5 * 60_000;

/** Shared by every open admin tab, so two tabs do not both run the check. */
export const PAYMENT_CHECK_STORAGE_KEY = 'redox.admin.lastPaymentCheck';

interface OrderPaymentState {
  id: number;
  paymentStatus?: string;
}

export function paidOrderIds(orders: readonly OrderPaymentState[]): Set<number> {
  return new Set(orders.filter((order) => order.paymentStatus === 'paid').map((order) => order.id));
}

/**
 * Orders that are paid now but were not paid (or did not exist) in the list
 * the admin was already looking at. `null` means nothing was loaded before, so
 * nothing counts as new: the first load must not announce every old order.
 */
export function findNewlyPaidOrders<T extends OrderPaymentState>(
  previousPaidIds: ReadonlySet<number> | null,
  orders: readonly T[]
): T[] {
  if (!previousPaidIds) return [];
  return orders.filter((order) => order.paymentStatus === 'paid' && !previousPaidIds.has(order.id));
}

/** Whether enough time has passed since the last payment check, in any tab. */
export function isPaymentCheckDue(lastCheckedAt: number | null, now: number): boolean {
  if (lastCheckedAt === null || !Number.isFinite(lastCheckedAt)) return true;
  // A last-check time in the future means a clock moved; do not wait on it.
  if (lastCheckedAt > now) return true;
  return now - lastCheckedAt >= PAYMENT_CHECK_MS;
}

/** The message shown when the automatic reload finds money that came in. */
export function describeNewlyPaid(orders: readonly { id: number; orderNumber?: string; customerName?: string; price: number | string }[]): string {
  if (orders.length === 0) return '';
  if (orders.length === 1) {
    const [order] = orders;
    const name = String(order.customerName || '').trim();
    // A paid order always has its number; the fallback only covers a stale list.
    return `New paid order${order.orderNumber ? ` #${order.orderNumber}` : ''}${name ? ` from ${name}` : ''} (GH₵${Number(order.price).toFixed(2)}).`;
  }
  return `${orders.length} new paid orders came in.`;
}
