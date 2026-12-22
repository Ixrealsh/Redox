import {
  deleteDbUnconfirmedOrders,
  getDbOrderById,
  listDbUnconfirmedOrders
} from '@/lib/catalog-db';
import {
  CLEANUP_BATCH_LIMIT,
  cleanupBlocker,
  cleanupCutoff,
  type CleanupCriteria
} from '@/lib/order-cleanup-rules';
import { orderLabel } from '@/lib/order-reference';
import { releaseUnconfirmedReservation, settleOrderPayment } from '@/lib/payment-service';
import type { Order } from '@/types/product';

/**
 * Clears checkouts that never became orders: payment failed, abandoned, or
 * never made. Nothing with an order number is ever touched.
 *
 * Every Paystack checkout is asked about once more first. One that turns out to
 * be paid is confirmed (and gets its number and SMS) instead of being removed,
 * and one Paystack cannot answer for is left alone. The delete then checks every
 * rule again in the database, so a payment that lands mid-way keeps its order.
 */

export interface CleanupResult {
  cleared: number;
  /** Total value of the cleared checkouts. Money never received. */
  clearedValue: number;
  /** Turned out to be paid: confirmed instead of cleared. */
  rescued: { id: number; orderNumber?: string; customerName: string }[];
  /** Left in place, with the reason. */
  kept: { id: number; label: string; reason: string }[];
  /** More orders match than one run handles; run it again. */
  more: boolean;
}

const PAYSTACK_CHECKS_AT_ONCE = 5;

type Verdict = { clear: true; order: Order } | { clear: false; rescued?: Order; reason?: string };

async function checkBeforeClearing(order: Order): Promise<Verdict> {
  let current = order;

  if (order.paymentMethod === 'PAYSTACK' && (order.paymentReference || order.momoNumber)) {
    const result = await settleOrderPayment(order, {
      source: 'admin',
      allowStockRelease: true,
      releaseGraceSeconds: 0
    });
    if (result.outcome === 'paid') return { clear: false, rescued: result.order };
    if (result.outcome !== 'failed' && result.outcome !== 'abandoned') {
      return {
        clear: false,
        reason: result.outcome === 'pending'
          ? 'Paystack is still processing a payment for it.'
          : result.outcome === 'mismatch'
            ? 'Money moved but did not match it. Review it in Paystack.'
            : 'Paystack could not confirm it was unpaid, so it was kept.'
      };
    }
    current = result.order;
  }

  // Normally nothing: web checkouts take stock only once paid.
  await releaseUnconfirmedReservation(current);
  return { clear: true, order: (await getDbOrderById(current.id)) || current };
}

async function mapInBatches<T, R>(items: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += size) {
    results.push(...await Promise.all(items.slice(start, start + size).map(run)));
  }
  return results;
}

export async function clearUnconfirmedOrders(
  criteria: CleanupCriteria,
  options: { orderIds?: number[]; now?: number } = {}
): Promise<CleanupResult> {
  const now = options.now ?? Date.now();
  const found = await listDbUnconfirmedOrders({
    kinds: criteria.kinds,
    createdBefore: new Date(cleanupCutoff(criteria, now)).toISOString(),
    limit: CLEANUP_BATCH_LIMIT + 1,
    ids: options.orderIds
  });

  const result: CleanupResult = { cleared: 0, clearedValue: 0, rescued: [], kept: [], more: found.length > CLEANUP_BATCH_LIMIT };
  const batch = found.slice(0, CLEANUP_BATCH_LIMIT).filter((order) => {
    const blocker = cleanupBlocker(order, criteria, now);
    if (blocker) result.kept.push({ id: order.id, label: orderLabel(order), reason: blocker });
    return !blocker;
  });

  const verdicts = await mapInBatches(batch, PAYSTACK_CHECKS_AT_ONCE, async (order) => {
    try {
      return { order, verdict: await checkBeforeClearing(order) };
    } catch (error) {
      console.error(`[cleanup] Could not check ${orderLabel(order)}:`, error);
      return { order, verdict: { clear: false, reason: 'It could not be checked just now.' } as Verdict };
    }
  });

  const toClear: Order[] = [];
  for (const { order, verdict } of verdicts) {
    if (verdict.clear) toClear.push(verdict.order);
    else if (verdict.rescued) result.rescued.push({ id: order.id, orderNumber: verdict.rescued.orderNumber, customerName: order.customerName });
    else result.kept.push({ id: order.id, label: orderLabel(order), reason: verdict.reason || 'It was kept.' });
  }

  const removed = new Set(await deleteDbUnconfirmedOrders(toClear.map((order) => order.id)));
  for (const order of toClear) {
    if (removed.has(order.id)) {
      result.cleared += 1;
      result.clearedValue += Number(order.price) || 0;
    } else {
      result.kept.push({ id: order.id, label: orderLabel(order), reason: 'It changed while clearing (paid, numbered or holding stock), so it was kept.' });
    }
  }
  result.clearedValue = Math.round(result.clearedValue * 100) / 100;

  console.info(
    `[cleanup] Cleared ${result.cleared} unconfirmed checkout(s) (GH₵${result.clearedValue.toFixed(2)}), ` +
      `${result.rescued.length} turned out paid, ${result.kept.length} kept.`
  );
  return result;
}

/** One sentence for the admin about what happened. */
export function describeCleanup(result: CleanupResult): string {
  const parts = [
    result.cleared > 0
      ? `Cleared ${result.cleared} unconfirmed checkout${result.cleared === 1 ? '' : 's'}.`
      : 'Nothing was cleared.'
  ];
  if (result.rescued.length > 0) {
    const numbers = result.rescued.map((order) => order.orderNumber).filter(Boolean).join(', ');
    parts.push(`${result.rescued.length} turned out to be paid and ${result.rescued.length === 1 ? 'is' : 'are'} now confirmed${numbers ? ` (${numbers})` : ''}.`);
  }
  if (result.kept.length > 0) parts.push(`${result.kept.length} kept to be safe.`);
  if (result.more) parts.push('More remain: run it again.');
  return parts.join(' ');
}
