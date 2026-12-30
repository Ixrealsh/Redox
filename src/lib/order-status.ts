import {
  claimDbOrderShippedSms,
  getDbOrderById,
  releaseDbOrderShippedSmsClaim,
  setDbOrderStatus
} from '@/lib/catalog-db';
import { sendShippedSms } from '@/lib/sms';
import { orderLogLabel } from '@/lib/order-reference';
import { cancelRelayForOrder } from '@/lib/relay-dispatch';
import { canCancelRelay, isRelayOrderActive } from '@/lib/relay-shared';
import { ORDER_STATUSES, type Order } from '@/types/product';

const allowedOrderStatuses = new Set<string>(ORDER_STATUSES);

export type OrderStatusResult =
  | { ok: false; status: number; error: string }
  | { ok: true; message: string; order: Order | undefined; shippedSmsSent?: boolean; shippedSmsReason?: string };

/**
 * Change an order's fulfilment status, with the side effects the shop relies on:
 * cancelling an active Relay delivery and sending the shipping SMS once.
 * Shared by the admin panel and the Telegram admin bot. `text: false` sends it
 * without a word to the customer; that text can still go out afterwards.
 */
export async function applyOrderStatus(orderId: number, status: string, { text = true }: { text?: boolean } = {}): Promise<OrderStatusResult> {
  if (!status) return { ok: false, status: 400, error: 'orderId and status are required.' };
  if (!allowedOrderStatuses.has(status)) return { ok: false, status: 400, error: 'Unsupported order status.' };

  let updated = await setDbOrderStatus(orderId, status);

  // A cancelled order should not leave a rider heading to the shop.
  let relayNote = '';
  if (status === 'Cancelled' && updated?.relay?.deliveryId && canCancelRelay(updated.relay.status)) {
    const cancelled = await cancelRelayForOrder(updated, 'Order cancelled by the shop');
    relayNote = ` ${cancelled.message}`;
    if (cancelled.order) updated = cancelled.order;
  } else if (status === 'Cancelled' && updated?.relay?.pickup && isRelayOrderActive(updated.relay)) {
    relayNote = ' The pickup is still open in Relay: cancel it there too, under Pickup orders.';
  }

  let shippedSmsSent: boolean | undefined;
  let shippedSmsReason: string | undefined;
  // Relay texts a pickup customer itself, with their code, when the order is ready.
  if (text && status === 'Shipped' && updated && !updated.shippedSmsSent && updated.deliveryMethod !== 'relay-pickup') {
    const claimed = await claimDbOrderShippedSms(orderId);
    if (claimed) {
      try {
        const result = await sendShippedSms(updated);
        shippedSmsSent = result.sent;
        shippedSmsReason = result.reason;
        if (!result.sent) await releaseDbOrderShippedSmsClaim(orderId);
        // Switched off by the shop: nothing went wrong, so nothing to report.
        if (result.reason === 'switched_off') shippedSmsSent = undefined;
      } catch (error) {
        console.error(`[orders] Shipping SMS failed for ${orderLogLabel(updated)}:`, error);
        shippedSmsSent = false;
        shippedSmsReason = 'send_failed';
        await releaseDbOrderShippedSmsClaim(orderId);
      }
    }
  }

  // For a store pickup, "Shipped" means it is waiting at the store.
  const marked = updated?.deliveryMethod === 'store-pickup' ? 'Order marked ready for pickup' : 'Order marked as shipped';
  return {
    ok: true,
    message: shippedSmsSent === false
      ? shippedSmsReason === 'not_configured'
        ? `${marked}, but Hubtel SMS credentials are not configured. Add them, then retry the SMS.`
        : shippedSmsReason === 'daily_limit'
          ? `${marked}, but today’s text limit is reached, so the customer was not texted.`
        : shippedSmsReason === 'customer_phone_invalid'
          ? `${marked}, but the customer phone number is invalid. Correct it, then retry the SMS.`
          : `${marked}, but the SMS was not accepted. Check the SMS gateway and retry.`
      : shippedSmsSent === true
        ? `${marked}. ${updated?.deliveryMethod === 'store-pickup' ? 'Ready-for-pickup' : 'Shipping'} SMS accepted by the gateway.`
        : `Order status updated successfully.${relayNote}`,
    shippedSmsSent,
    shippedSmsReason,
    order: shippedSmsSent === undefined ? updated : await getDbOrderById(orderId)
  };
}
