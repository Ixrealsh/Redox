import { after } from 'next/server';
import {
  getDbOrderById,
  getDbOrderByNumber,
  listDbActiveRelayOrders,
  listDbRelayOrdersToDispatch,
  setDbOrderStatus,
  updateDbOrderRelay
} from '@/lib/catalog-db';
import { relayAutoBookingOn, usesRelay } from '@/lib/delivery';
import { getDeliverySettings } from '@/lib/delivery-settings-db';
import { orderLogLabel, parsePublicOrderId } from '@/lib/order-reference';
import {
  cancelRelayDelivery,
  createRelayCollection,
  createRelayDelivery,
  findRelayCollection,
  findRelayDelivery,
  getRelayCollection,
  getRelayDelivery,
  getRelayFulfilment,
  isRelayConfigured,
  quoteRelay,
  relayKeyMode,
  RelayError
} from '@/lib/relay';
import {
  agreedRelayPrice,
  buildRelayCollectionBody,
  buildRelayDeliveryBody,
  canCancelRelay,
  canRebookRelay,
  relayIdempotencyKey,
  relayOrderRef,
  relayPickupToOrderStatus,
  relayStatusToOrderStatus,
  toRelayPickupSnapshot,
  toRelaySnapshot,
  withCurrentRelayStatus,
  type RelayApiCollection,
  type RelayApiDelivery,
  type RelayOrderInfo
} from '@/lib/relay-shared';
import type { Order } from '@/types/product';

/**
 * Relay Dispatch, end to end, for one order:
 *
 *   paid  →  book a rider (POST /deliveries, keyed by the order number)
 *         →  Relay posts each status change to /api/relay/webhook
 *         →  the order stays Pending until a rider is assigned, then moves
 *            Processing → Shipped → Delivered on its own.
 *
 * Every step is safe to repeat. Relay's Idempotency-Key means booking the same
 * order twice returns the delivery it already made, so the payment confirmation,
 * the webhook, the cron sweep and the admin button can all call in here without
 * ever sending two riders.
 *
 * An order for a pickup point follows the same path with POST /collections.
 * Relay sends no updates for those, so their status is asked for instead.
 */

export interface RelayActionResult {
  ok: boolean;
  message: string;
  order?: Order;
}

function now() {
  return new Date().toISOString();
}

function errorMessage(error: unknown): string {
  if (error instanceof RelayError) return error.message;
  return error instanceof Error ? error.message : 'Relay Dispatch could not be reached.';
}

const money = (value: number) => `GH₵${value.toFixed(2)}`;

interface Refusal {
  message: string;
  errorCode: string | null;
  /** What Relay charges now, when the shop can agree to it and book again. */
  newPrice: number | null;
}

function refusal(error: unknown, newPrice: number | null = null): Refusal {
  return { message: errorMessage(error), errorCode: error instanceof RelayError ? error.code : null, newPrice };
}

const hasCode = (error: unknown, ...codes: string[]) => error instanceof RelayError && codes.includes(error.code);

/**
 * Applies Relay's latest record of a delivery to the order, then moves the
 * order's own status forward to match. Returns the order as it now stands.
 */
export async function applyRelayDelivery(order: Order, delivery: RelayApiDelivery): Promise<Order> {
  const snapshot = toRelaySnapshot(delivery);
  const updated = await updateDbOrderRelay(order.id, { ...snapshot, syncedAt: now() }, {
    deliveryId: delivery.id,
    updatedAt: delivery.updated_at
  });
  // Older than what we already have, or about a delivery this order replaced.
  if (!updated) return order;

  const next = relayStatusToOrderStatus(updated.relay?.status, updated.status);
  if (next) {
    const moved = await setDbOrderStatus(order.id, next);
    if (moved) {
      console.info(`[relay] ${orderLogLabel(order)} ${updated.relay?.ref || delivery.id} is ${updated.relay?.status}; order now ${next}.`);
      return moved;
    }
  }
  return updated;
}

/** The same for a pickup order. */
async function applyRelayCollection(order: Order, collection: RelayApiCollection): Promise<Order> {
  const pickup = order.relay?.pickup;
  if (!pickup) return order;
  const updated = await updateDbOrderRelay(
    order.id,
    { ...toRelayPickupSnapshot(collection, pickup), syncedAt: now() },
    { deliveryId: collection.id }
  );
  if (!updated) return order;
  const next = relayPickupToOrderStatus(updated.relay?.pickup?.status, updated.status);
  return next ? (await setDbOrderStatus(order.id, next)) || updated : updated;
}

/**
 * Books the rider, or finds the one already booked. Relay refuses a repeated key
 * whose details differ, which only happens when an earlier try did go through
 * but its answer never reached us: that delivery is the order's delivery.
 */
async function bookRider(order: Order, attempt: number): Promise<RelayApiDelivery> {
  try {
    return await createRelayDelivery(buildRelayDeliveryBody(order), relayIdempotencyKey(order.id, attempt));
  } catch (error) {
    if (hasCode(error, 'idempotency_mismatch')) {
      const made = await findRelayDelivery(relayOrderRef(order));
      if (made) return made;
    }
    throw error;
  }
}

async function bookPickup(order: Order, attempt: number): Promise<RelayApiCollection> {
  try {
    return await createRelayCollection(buildRelayCollectionBody(order), relayIdempotencyKey(order.id, attempt));
  } catch (error) {
    if (hasCode(error, 'idempotency_mismatch')) {
      const made = await findRelayCollection(relayOrderRef(order));
      if (made) return made;
    }
    throw error;
  }
}

/** Relay's price for this order's drop-off right now. Null when it cannot be read. */
async function currentRiderPrice(relay: RelayOrderInfo): Promise<number | null> {
  try {
    const quote = await quoteRelay({ area: relay.area, lat: relay.landmark?.lat, lng: relay.landmark?.lng, urgent: relay.urgent });
    return quote.price;
  } catch (error) {
    console.error('[relay] Could not read the new price:', errorMessage(error));
    return null;
  }
}

/**
 * Records that the shop agrees to Relay's current price, so the next booking
 * asks for that one. The customer's own payment is never touched. For a pickup
 * order the point's current details are taken over as well.
 */
async function agreeToPrice(order: Order, relay: RelayOrderInfo, price: number): Promise<Order | Refusal> {
  const clear = { error: null, errorCode: null, newPrice: null };
  if (!relay.pickup) {
    return (await updateDbOrderRelay(order.id, { ...clear, acceptedPrice: price })) || order;
  }
  const { points } = await getRelayFulfilment({ fresh: true });
  const point = points.find((candidate) => candidate.id === relay.pickup?.id);
  if (!point) {
    return { message: 'That pickup point is closed. Call the customer to arrange another way.', errorCode: 'pickup_point_unavailable', newPrice: null };
  }
  if (point.fee !== price) {
    return { message: `The pickup fee changed again and is now ${money(point.fee)}.`, errorCode: 'pickup_price_changed', newPrice: point.fee };
  }
  return (await updateDbOrderRelay(order.id, { ...clear, acceptedPrice: price, pickup: point })) || order;
}

type Booking = { delivery: RelayApiDelivery } | { collection: RelayApiCollection };

/** One booking at the agreed price. Says what Relay charges now when that is why it was refused. */
async function bookWithRelay(order: Order, relay: RelayOrderInfo, attempt: number): Promise<Booking | Refusal> {
  if (relay.pickup) {
    try {
      return { collection: await bookPickup(order, attempt) };
    } catch (error) {
      if (!hasCode(error, 'pickup_price_changed', 'pickup_point_changed')) return refusal(error);
      const points = await getRelayFulfilment({ fresh: true }).then((options) => options.points).catch(() => []);
      return refusal(error, points.find((point) => point.id === relay.pickup?.id)?.fee ?? null);
    }
  }

  try {
    return { delivery: await bookRider(order, attempt) };
  } catch (error) {
    if (!hasCode(error, 'express_price_changed')) return refusal(error);
    const price = await currentRiderPrice(relay);
    if (price === null || price > agreedRelayPrice(relay)) return refusal(error, price);
    // It got cheaper. The customer has already paid enough, so nobody needs to decide anything.
    const agreed = await agreeToPrice(order, relay, price);
    if (!('id' in agreed)) return agreed;
    try {
      return { delivery: await bookRider(agreed, attempt) };
    } catch (second) {
      return refusal(second);
    }
  }
}

export interface DispatchOptions {
  /** Books afresh when the last one was cancelled or came back to the shop. */
  rebook?: boolean;
  /** The changed price the admin saw and agreed to. Anything else Relay asks for is refused. */
  acceptPrice?: number;
}

/** Books the Relay rider or pickup for a paid order. Safe to call any number of times. */
export async function dispatchRelayForOrder(
  orderId: number,
  options: DispatchOptions = {}
): Promise<RelayActionResult> {
  if (!isRelayConfigured()) {
    return { ok: false, message: 'Relay Dispatch is not connected. Add RELAY_API_KEY to the server.' };
  }

  let order = await getDbOrderById(orderId);
  if (!order) return { ok: false, message: 'That order no longer exists.' };
  let relay = order.relay;
  if (!usesRelay(order.deliveryMethod) || !relay) {
    return { ok: false, order, message: `${orderLogLabel(order)} is not a Relay delivery.` };
  }
  const what = relay.pickup ? 'pickup' : 'rider';
  if (order.paymentStatus !== 'paid' || !order.orderNumber) {
    return { ok: false, order, message: `${orderLogLabel(order)} is not paid yet. Book the ${what} once the payment is confirmed.` };
  }
  if (order.status === 'Cancelled' || order.status === 'Delivered') {
    return { ok: false, order, message: `${orderLogLabel(order)} is ${order.status.toLowerCase()}; no ${what} needed.` };
  }

  if (relay.deliveryId && !(options.rebook && canRebookRelay(relay.pickup ? relay.pickup.status : relay.status))) {
    return { ok: true, order, message: `${orderLogLabel(order)} is already with Relay (${relay.ref || relay.deliveryId}).` };
  }

  const attempt = relay.deliveryId ? (relay.attempt || 1) + 1 : relay.attempt || 1;
  const attemptedAt = now();

  let booking: Booking | Refusal;
  try {
    if (options.acceptPrice !== undefined) {
      const agreed = await agreeToPrice(order, relay, options.acceptPrice);
      if ('id' in agreed) {
        order = agreed;
        relay = agreed.relay || relay;
        booking = await bookWithRelay(order, relay, attempt);
      } else {
        booking = agreed;
      }
    } else {
      booking = await bookWithRelay(order, relay, attempt);
    }
  } catch (error) {
    booking = refusal(error);
  }

  if ('message' in booking) {
    const { message, errorCode, newPrice } = booking;
    await updateDbOrderRelay(order.id, { error: message, errorCode, newPrice, lastAttemptAt: attemptedAt });
    console.error(`[relay] Could not book a ${what} for ${orderLogLabel(order)}: ${message}`);
    return {
      ok: false,
      order: (await getDbOrderById(order.id)) || order,
      message: newPrice !== null
        ? `Relay’s price is now ${money(newPrice)}; the customer paid ${money(relay.quotedPrice)}. Agree to it on the order to book.`
        : `Relay: ${message}`
    };
  }

  if ('collection' in booking) return recordPickup(order, relay, booking.collection, attempt, attemptedAt);
  const { delivery } = booking;

  // A rebook replaces the old delivery outright, so the write is unguarded. A
  // first booking is guarded: if a status update for this same delivery beat
  // the response here, the newer status it brought is kept.
  const patch = {
    ...toRelaySnapshot(delivery),
    attempt,
    dispatchedAt: attemptedAt,
    lastAttemptAt: attemptedAt,
    syncedAt: now(),
    ...NO_ERROR
  };
  let updated = attempt > (relay.attempt || 1)
    ? await updateDbOrderRelay(order.id, { rider: null, eta: null, dueBy: null, failedReason: null, receivedBy: null, ...patch, updatedAt: delivery.updated_at })
    : await updateDbOrderRelay(order.id, patch, { deliveryId: delivery.id, updatedAt: delivery.updated_at });
  if (!updated) {
    updated = await updateDbOrderRelay(order.id, { attempt, dispatchedAt: attemptedAt, lastAttemptAt: attemptedAt, ...NO_ERROR });
  }

  const current = updated || order;
  const next = relayStatusToOrderStatus(current.relay?.status || 'received', current.status);
  const finalOrder = next ? (await setDbOrderStatus(order.id, next)) || current : current;

  const label = delivery.ref || delivery.id;
  console.info(`[relay] Rider booked for ${orderLogLabel(order)}: ${label}${delivery.test ? ' (test)' : ''}, GH₵${delivery.price ?? '?'}.`);
  return {
    ok: true,
    order: finalOrder,
    message: `Rider booked with Relay: ${label}${delivery.test ? ' (test mode, no rider is sent)' : ''}.`
  };
}

const NO_ERROR = { error: null, errorCode: null, newPrice: null } as const;

/** Writes a booked pickup onto the order. */
async function recordPickup(
  order: Order,
  relay: RelayOrderInfo,
  collection: RelayApiCollection,
  attempt: number,
  attemptedAt: string
): Promise<RelayActionResult> {
  const updated = (await updateDbOrderRelay(order.id, {
    ...toRelayPickupSnapshot(collection, relay.pickup!),
    attempt,
    dispatchedAt: attemptedAt,
    lastAttemptAt: attemptedAt,
    syncedAt: now(),
    ...NO_ERROR
  })) || order;
  const next = relayPickupToOrderStatus(updated.relay?.pickup?.status || 'awaiting_point', updated.status);
  const finalOrder = next ? (await setDbOrderStatus(order.id, next)) || updated : updated;
  console.info(`[relay] Pickup booked for ${orderLogLabel(order)}: ${collection.id}${collection.test ? ' (test)' : ''}.`);
  return {
    ok: true,
    order: finalOrder,
    message: `Pickup booked at ${relay.pickup!.name}${collection.test ? ' (test mode)' : ''}. Send the parcel to the point, then mark it ready in Relay.`
  };
}

/**
 * Books the rider after the response has gone out, when the shop has
 * auto-booking on. Called whenever a payment is confirmed; does nothing for
 * orders that are not Relay deliveries or already have a rider.
 */
export function queueRelayDispatch(order: Order | undefined): void {
  if (!order || !usesRelay(order.deliveryMethod) || !order.relay || order.relay.deliveryId) return;
  if (order.paymentStatus !== 'paid' || !isRelayConfigured()) return;

  const task = async () => {
    try {
      // Relay switched off, or auto-booking off: the admin books by hand.
      if (!relayAutoBookingOn(await getDeliverySettings())) return;
      await dispatchRelayForOrder(order.id);
    } catch (error) {
      // The cron sweep and the admin button both retry, so this is never final.
      console.error(`[relay] Auto-booking failed for ${orderLogLabel(order)}:`, error);
    }
  };

  try {
    after(task);
  } catch {
    // Outside a request (scripts, tests): just run it.
    void task();
  }
}

/** Pulls Relay's current record for one booked delivery or pickup. */
export async function syncRelayOrder(order: Order, timeoutMs = 8_000): Promise<RelayActionResult> {
  const deliveryId = order.relay?.deliveryId;
  if (!deliveryId) return { ok: false, order, message: 'No Relay rider has been booked for this order yet.' };
  try {
    if (order.relay?.pickup) {
      const updated = await applyRelayCollection(order, await getRelayCollection(deliveryId, timeoutMs));
      return { ok: true, order: updated, message: `Relay pickup: ${updated.relay?.pickup?.status?.replace(/_/g, ' ') || 'updated'}.` };
    }
    const delivery = await getRelayDelivery(deliveryId, timeoutMs);
    const updated = await applyRelayDelivery(order, delivery);
    return { ok: true, order: updated, message: `Relay ${updated.relay?.ref || deliveryId}: ${updated.relay?.status?.replace(/_/g, ' ') || 'updated'}.` };
  } catch (error) {
    return { ok: false, order, message: `Relay: ${errorMessage(error)}` };
  }
}

/** Cancels the rider. Relay allows it only until the package is picked up. */
export async function cancelRelayForOrder(order: Order, reason?: string): Promise<RelayActionResult> {
  const relay = order.relay;
  if (!relay?.deliveryId) return { ok: false, order, message: 'No Relay rider is booked for this order.' };
  // Relay has no way to cancel a pickup from here, so say where to do it.
  if (relay.pickup) return { ok: false, order, message: 'Cancel this pickup in Relay: open your shop there, then Pickup orders.' };
  if (!canCancelRelay(relay.status)) {
    return {
      ok: false,
      order,
      message: relay.status === 'cancelled'
        ? 'This Relay delivery is already cancelled.'
        : 'The rider already has the package. Call Relay Dispatch to stop it.'
    };
  }
  try {
    await cancelRelayDelivery(relay.deliveryId, reason);
    const updated = await updateDbOrderRelay(order.id, { status: 'cancelled', syncedAt: now() }, { deliveryId: relay.deliveryId });
    return { ok: true, order: updated || order, message: `Relay rider cancelled (${relay.ref || relay.deliveryId}).` };
  } catch (error) {
    if (error instanceof RelayError && error.code === 'already_picked_up') {
      void syncRelayOrder(order);
      return { ok: false, order, message: 'The rider already has the package. Call Relay Dispatch to stop it.' };
    }
    return { ok: false, order, message: `Relay: ${errorMessage(error)}` };
  }
}

export type RelayWebhookOutcome = 'applied' | 'stale' | 'ignored';

/**
 * Handles one verified status update from Relay. Unknown or foreign deliveries
 * (Relay's "Send test", another shop system on the same account) are ignored.
 */
export async function handleRelayStatusUpdate(delivery: RelayApiDelivery | undefined): Promise<RelayWebhookOutcome> {
  if (!delivery?.id) return 'ignored';
  const orderNumber = parsePublicOrderId(String(delivery.order_ref || ''));
  if (!orderNumber) return 'ignored';

  const order = await getDbOrderByNumber(orderNumber);
  if (!order?.relay || order.deliveryMethod !== 'relay') return 'ignored';

  if (order.relay.deliveryId) {
    if (order.relay.deliveryId !== delivery.id) return 'ignored';
  } else {
    // The "created" update can land before the booking response does. Accept
    // it only when it is unmistakably this order's delivery: paid, and made
    // with the same kind of key (test or live) this server uses.
    const mode = relayKeyMode();
    if (order.paymentStatus !== 'paid') return 'ignored';
    if (mode && typeof delivery.test === 'boolean' && delivery.test !== (mode === 'test')) return 'ignored';
  }

  const updated = await applyRelayDelivery(order, withCurrentRelayStatus(delivery));
  return updated === order ? 'stale' : 'applied';
}

export interface RelaySweepSummary {
  booked: number;
  bookingFailed: number;
  refreshed: number;
}

/**
 * The safety net, run by the scheduled job: books riders for paid orders that
 * never got one, and refreshes deliveries whose status updates may have been
 * missed (for example before the webhook address was saved in Relay).
 */
export async function sweepRelayDeliveries(options: { limit?: number } = {}): Promise<RelaySweepSummary> {
  const summary: RelaySweepSummary = { booked: 0, bookingFailed: 0, refreshed: 0 };
  if (!isRelayConfigured()) return summary;
  const limit = Math.min(Math.max(options.limit ?? 15, 1), 50);

  try {
    // Booking only while Relay is on. Refreshing below always runs, so riders
    // already on the road still reach Delivered after Relay is switched off.
    if (relayAutoBookingOn(await getDeliverySettings())) {
      const waiting = await listDbRelayOrdersToDispatch(limit, new Date(Date.now() - 2 * 60_000).toISOString());
      for (const order of waiting) {
        const result = await dispatchRelayForOrder(order.id);
        if (result.ok) summary.booked += 1;
        else summary.bookingFailed += 1;
      }
    }
  } catch (error) {
    console.error('[relay] Booking sweep failed:', error);
  }

  summary.refreshed = await refreshStaleRelayDeliveries({ limit, staleMs: 5 * 60_000 });

  if (summary.booked || summary.bookingFailed || summary.refreshed) {
    console.info(`[relay] Sweep: ${summary.booked} booked, ${summary.bookingFailed} failed, ${summary.refreshed} refreshed.`);
  }
  return summary;
}

/** Refreshes deliveries on the road that have not heard from Relay for a while. Never throws. */
export async function refreshStaleRelayDeliveries(options: { limit?: number; staleMs?: number } = {}): Promise<number> {
  if (!isRelayConfigured()) return 0;
  try {
    const stale = await listDbActiveRelayOrders(
      options.limit ?? 10,
      new Date(Date.now() - (options.staleMs ?? 5 * 60_000)).toISOString()
    );
    let refreshed = 0;
    for (const order of stale) {
      const result = await syncRelayOrder(order, 6_000);
      if (result.ok) refreshed += 1;
    }
    return refreshed;
  } catch (error) {
    console.error('[relay] Refresh sweep failed:', error);
    return 0;
  }
}
