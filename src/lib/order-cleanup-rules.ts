import type { Order } from '@/types/product';

/**
 * Which unconfirmed orders the admin may clear away.
 *
 * Shared by the admin panel (to preview) and the server (to decide), so the
 * list the merchant approves is the list the server works from. The server
 * still checks each order with Paystack again before anything is removed.
 */

/** The kinds of unconfirmed order, by payment state. */
export type UnconfirmedKind = 'failed' | 'abandoned' | 'unpaid';

export const UNCONFIRMED_KINDS: readonly UnconfirmedKind[] = ['failed', 'abandoned', 'unpaid'];

/**
 * Nothing younger than this is ever cleared. A customer can still be on the
 * Paystack page, or approving a mobile-money prompt, and Paystack lets a failed
 * attempt be retried on the same reference: deleting the order under them
 * would leave a payment with no order.
 */
export const MIN_CLEANUP_AGE_HOURS = 1;

/** Orders handled per request, so the Paystack checks finish in good time. */
export const CLEANUP_BATCH_LIMIT = 40;

export const CLEANUP_AGE_OPTIONS: readonly { hours: number; label: string }[] = [
  { hours: 1, label: '1 hour' },
  { hours: 24, label: '1 day' },
  { hours: 72, label: '3 days' },
  { hours: 168, label: '7 days' },
  { hours: 720, label: '30 days' }
];

export interface CleanupCriteria {
  kinds: UnconfirmedKind[];
  olderThanHours: number;
}

/** Reads criteria from a request body. Null when nothing valid was chosen. */
export function parseCleanupCriteria(input: unknown): CleanupCriteria | null {
  const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const kinds = Array.isArray(body.kinds)
    ? UNCONFIRMED_KINDS.filter((kind) => (body.kinds as unknown[]).includes(kind))
    : [];
  if (kinds.length === 0) return null;

  const hours = Number(body.olderThanHours);
  return {
    kinds,
    olderThanHours: Number.isFinite(hours) ? Math.min(Math.max(hours, MIN_CLEANUP_AGE_HOURS), 24 * 365) : 24
  };
}

/** The moment before which an order is old enough to clear. */
export function cleanupCutoff(criteria: CleanupCriteria, now: number): number {
  return now - Math.max(criteria.olderThanHours, MIN_CLEANUP_AGE_HOURS) * 3_600_000;
}

type CleanupCandidate = Pick<Order, 'orderNumber' | 'paymentStatus' | 'status' | 'createdAt' | 'relay'>;

/** Why this order cannot be cleared, or null when it can. */
export function cleanupBlocker(order: CleanupCandidate, criteria: CleanupCriteria, now: number): string | null {
  if (order.orderNumber) return 'It is a confirmed order with a number.';
  if (!(criteria.kinds as string[]).includes(order.paymentStatus)) return 'Its payment state is not selected.';
  if (['Processing', 'Shipped', 'Delivered'].includes(order.status)) return 'It is being fulfilled.';
  if (order.relay?.deliveryId) return 'A Relay booking exists for it.';
  const created = new Date(order.createdAt).getTime();
  if (!Number.isFinite(created) || created > cleanupCutoff(criteria, now)) return 'It is too recent.';
  return null;
}

export function isClearable(order: CleanupCandidate, criteria: CleanupCriteria, now: number): boolean {
  return cleanupBlocker(order, criteria, now) === null;
}

/** What the merchant can clear from this one row: every kind, at the minimum age. */
export const SINGLE_ORDER_CRITERIA: CleanupCriteria = {
  kinds: [...UNCONFIRMED_KINDS],
  olderThanHours: MIN_CLEANUP_AGE_HOURS
};
