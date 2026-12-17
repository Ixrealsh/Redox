import type { Order } from '@/types/product';
import { chargeMobileMoney } from '@/lib/paystack-server';
import { settleOrderPayment } from '@/lib/payment-service';
import { formatGhanaPhone } from '@/lib/phone';
import { touchDbOrderVerification } from '@/lib/catalog-db';

/** Caller must own a durable, unique order claim before invoking this once. */
export async function sendClaimedPhonePayment(order: Order, provider: 'mtn' | 'atl' | 'vod', email: string) {
  try {
    const result = await chargeMobileMoney({
      email, amountPesewas: Math.round(order.price * 100), reference: order.paymentReference!,
      phone: `0${formatGhanaPhone(order.customerPhone).slice(3)}`, provider
    });
    if (result.ok && result.status === 'success') {
      const settled = await settleOrderPayment(order, { source: 'admin', allowStockRelease: false });
      return { order: settled.order, message: settled.message, requestAccepted: true };
    }
    if (!result.ok) {
      await touchDbOrderVerification(order.id, result.message);
    }
    return { order: result.ok ? order : { ...order, gatewayResponse: result.message }, message: result.message, requestAccepted: result.ok };
  } catch (error) {
    console.error('[phone-payment] Saved request needs reconciliation:', error);
    return { order, requestAccepted: false,
      message: 'Order saved. The payment response is uncertain. Check Paystack before taking another payment.' };
  }
}
