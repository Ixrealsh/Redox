import {
  claimDbOrderAdminSms,
  claimDbOrderSms,
  claimDbOrderStockRelease,
  getDbOrderById,
  holdDbOrderSms,
  listDbOrdersAwaitingPayment,
  listDbOrdersMissingSms,
  markDbOrderPaid,
  markDbOrderUnsuccessful,
  postponeDbOrderSms,
  releaseDbOrderSmsClaim,
  touchDbOrderVerification,
  unclaimDbOrderStockRelease
} from '@/lib/catalog-db';
import { releaseOrderStock } from '@/lib/order-pricing';
import { adjudicatePayment, verifyPaystackTransaction } from '@/lib/paystack-server';
import { queueRelayDispatch } from '@/lib/relay-dispatch';
import { alertTeam } from '@/lib/alerts';
import { getShopSettings } from '@/lib/admin-settings-db';
import { sendOrderSms, sendTeamOrderSms, type SmsResult } from '@/lib/sms';
import { listTeam } from '@/lib/staff-db';
import { can } from '@/lib/staff-permissions';
import type { Order, PaymentVerificationSource } from '@/types/product';
import { isPhonePayment } from '@/lib/in-person-payment';
import { orderLogLabel } from '@/lib/order-reference';

/**
 * The one function that decides whether an order has been paid for.
 *
 * Four independent callers reach it — the browser callback, the Paystack
 * webhook, the reconciliation sweep and the admin panel — and all four ask
 * Paystack directly rather than believing whatever they were handed. That is
 * what makes a dropped connection after payment survivable: the order row
 * already exists, and any one of the four is enough to settle it.
 */

/**
 * Grace period before an unsettled order's stock goes back on sale. Mobile-money
 * authorisations in Ghana routinely take several minutes (the customer has to
 * leave the page, approve a USSD prompt, and come back), so releasing early
 * would cancel real, in-flight purchases.
 */
export const STOCK_RELEASE_GRACE_SECONDS = 30 * 60;

/** How long after creation the sweep starts checking on an order. */
export const SWEEP_MIN_AGE_SECONDS = 5 * 60;

export type SettlementOutcome =
  /** Money confirmed and the order is now live. */
  | 'paid'
  /** Paystack declined the charge. */
  | 'failed'
  /** The customer never completed (or never started) the charge. */
  | 'abandoned'
  /** Paystack is still processing — check again shortly. */
  | 'pending'
  /** Money moved, but not for this order's amount or currency. Needs a human. */
  | 'mismatch'
  /** We could not reach Paystack. Nothing was changed. */
  | 'unverifiable';

export interface SettlementResult {
  outcome: SettlementOutcome;
  /** True when this call is the one that changed the order's payment state. */
  transitioned: boolean;
  order: Order;
  message: string;
  /** Present when this call also released the reservation back to inventory. */
  stockReleased?: boolean;
  /** Present when this call sent the confirmation SMS. */
  smsSent?: boolean;
}

export interface SettleOptions {
  source: PaymentVerificationSource;
  /**
   * Set false to leave inventory reserved no matter the verdict — used by the
   * customer-facing paths, where a "not paid yet" answer is often just a slow
   * mobile-money confirmation.
   */
  allowStockRelease?: boolean;
  /** Overrides the default grace period before stock is handed back. */
  releaseGraceSeconds?: number;
  /** Skips the SMS (the caller has already notified, or is a dry run). */
  skipSms?: boolean;
}

function ageSeconds(order: Order): number {
  const created = new Date(order.createdAt).getTime();
  if (Number.isNaN(created)) return Number.POSITIVE_INFINITY;
  return (Date.now() - created) / 1000;
}

/**
 * Hands an unpaid order's reservation back to inventory, exactly once.
 * A partial failure keeps the claim held on purpose — retrying would credit the
 * slugs that already succeeded a second time.
 */
async function releaseReservationOnce(order: Order): Promise<boolean> {
  const claimed = await claimDbOrderStockRelease(order.id);
  if (!claimed) return false;

  const report = await releaseOrderStock(claimed);

  if (report.failed.length > 0) {
    if (report.restored.length === 0) {
      // Nothing was credited, so it is safe to let a later run try again.
      await unclaimDbOrderStockRelease(order.id);
      return false;
    }
    console.error(
      `[payments] Order #${order.id}: stock released for ${report.restored.join(', ')} but NOT for ` +
        `${report.failed.join(', ')}. Adjust those variants by hand in the admin panel.`
    );
  }

  return report.restored.length > 0;
}

/**
 * Hands back the stock an unconfirmed order still holds, before it is cleared.
 * True when nothing is held any more.
 */
export async function releaseUnconfirmedReservation(order: Order): Promise<boolean> {
  if (order.paymentStatus === 'paid' || !order.stockReserved || order.stockReleased) return true;
  return releaseReservationOnce(order);
}

/**
 * A payment can land after we already handed the reservation back — a customer
 * closes the popup, we release the units, and their mobile-money authorisation
 * completes a minute later. Take the stock out again and leave a note on the
 * order so the merchant knows the sequence was unusual.
 */
/**
 * Failures a retry cannot fix: there is no customer number worth dialling.
 * The order keeps its claim so the sweep does not try it again.
 */
const PERMANENT_SMS_FAILURES = new Set(['customer_phone_invalid', 'no_valid_recipients']);

/**
 * Tells the shop about a new website order, once per order however often the
 * customer's own text is retried: a free alert on the phone and, only if the
 * main admin wants to pay for it, a text. A sale the team typed in themselves
 * is no news to them.
 */
async function tellTeamOnce(order: Order): Promise<void> {
  if (order.source === 'admin' || !(await claimDbOrderAdminSms(order.id))) return;
  alertTeam('paid', {
    title: `${order.paymentStatus === 'paid' ? 'New paid order' : 'New order'} ${order.orderNumber}`,
    body: `${order.customerName || 'A customer'} · ${order.totalQuantity} item${order.totalQuantity === 1 ? '' : 's'} · GH₵${Number(order.price).toFixed(2)}`,
    url: `/admin/orders/${order.id}`
  });
  const { smsTeam } = await getShopSettings();
  if (smsTeam === 'off') return;
  const phones = [process.env.ADMIN_PHONE_NUMBER || ''];
  if (smsTeam === 'team') phones.push(...(await listTeam()).filter((member) => !member.isOwner && can(member, 'orders_view')).map((member) => member.phone));
  await sendTeamOrderSms(order, phones);
}

/** Sends the confirmation SMS once per order, freeing the claim if it fails. */
export async function notifyOrderOnce(order: Order): Promise<boolean> {
  // "Order confirmed" is only true once the order has its number.
  if (!order.orderNumber) return false;
  await tellTeamOnce(order).catch((error) => console.error(`[payments] Could not tell the team about ${orderLogLabel(order)}:`, error));

  const claimed = await claimDbOrderSms(order.id);
  if (!claimed) return false;

  try {
    const result = await sendOrderSms(order);
    if (result.reason === 'switched_off') {
      // Not a failure: the shop chose not to send these. Held, so no sweep tries it again.
      await holdDbOrderSms(order.id);
      return false;
    }
    if (result.reason === 'daily_limit') {
      await postponeDbOrderSms(order.id);
      return false;
    }
    if (!result.sent) {
      const permanent = PERMANENT_SMS_FAILURES.has(result.reason || '');
      console.error(
        `[payments] Order ${orderLogLabel(order)} is paid but the SMS failed (${result.reason}).` +
          (permanent ? ' Not retrying: the customer number cannot be texted.' : '')
      );
      if (!permanent) await releaseDbOrderSmsClaim(order.id);
      return false;
    }
    return true;
  } catch (error) {
    console.error(`[payments] Order ${orderLogLabel(order)} SMS threw:`, error);
    await releaseDbOrderSmsClaim(order.id);
    return false;
  }
}

/**
 * Sends an order's confirmation again, on purpose, ignoring the once-only claim.
 *
 * The claim exists to stop the automatic paths from texting a customer twice; a
 * merchant pressing "Resend" has decided the first attempt did not arrive, so it
 * is deliberately bypassed. The claim is then left in the state that matches
 * reality, which keeps the reconciliation sweep's retry pass correct: held on
 * success, free again on failure.
 */
export async function resendOrderSms(order: Order): Promise<SmsResult> {
  try {
    const result = await sendOrderSms(order);

    if (result.sent) {
      await claimDbOrderSms(order.id);
    } else if (result.reason !== 'switched_off' && result.reason !== 'daily_limit') {
      await releaseDbOrderSmsClaim(order.id);
    }

    return result;
  } catch (error) {
    console.error(`[payments] Manual SMS resend for order ${orderLogLabel(order)} threw:`, error);
    await releaseDbOrderSmsClaim(order.id);
    return { sent: false, recipients: [], deliveries: [], reason: 'send_failed' };
  }
}

/**
 * Verifies one order against Paystack and moves it to its true state.
 * Safe to call repeatedly and concurrently.
 */
export async function settleOrderPayment(
  order: Order,
  options: SettleOptions
): Promise<SettlementResult> {
  const allowStockRelease = options.allowStockRelease !== false;
  const graceSeconds = options.releaseGraceSeconds ?? STOCK_RELEASE_GRACE_SECONDS;

  // Already settled: report it and stop. Never re-verify a paid order into a
  // different state, and never charge the customer's inventory a second time.
  if (order.paymentStatus === 'paid') {
    // A rider that failed to book earlier gets another try; a no-op otherwise.
    queueRelayDispatch(order);
    return {
      outcome: 'paid',
      transitioned: false,
      order,
      message: 'Payment was already confirmed for this order.'
    };
  }

  if (order.paymentStatus === 'refunded') {
    return {
      outcome: 'failed',
      transitioned: false,
      order,
      message: 'This order was refunded.'
    };
  }

  const reference = order.paymentReference || order.momoNumber;
  if (!reference) {
    return {
      outcome: 'unverifiable',
      transitioned: false,
      order,
      message: 'This order has no payment reference to verify.'
    };
  }

  const verification = await verifyPaystackTransaction(reference);

  if (!verification.ok) {
    if (isPhonePayment(reference)) {
      await touchDbOrderVerification(order.id);
      return {
        outcome: 'unverifiable', transitioned: false, order,
        message: 'The phone payment cannot yet be verified. Check Paystack before taking another payment.'
      };
    }
    // "Paystack has never seen this reference" is a definitive answer: the
    // customer closed checkout before the charge was ever created.
    if (verification.reason === 'transaction_not_found') {
      const transition = await markDbOrderUnsuccessful(order.id, {
        status: 'abandoned',
        gatewayResponse: 'No transaction was ever started for this reference.',
        source: options.source
      });

      const current = transition.order || order;
      let stockReleased = false;
      if (allowStockRelease && ageSeconds(current) >= graceSeconds) {
        stockReleased = await releaseReservationOnce(current);
      }

      return {
        outcome: 'abandoned',
        transitioned: transition.transitioned,
        order: (await getDbOrderById(order.id)) || current,
        message: 'Checkout was never completed — no payment was started.',
        stockReleased
      };
    }

    // Anything else means we could not get an answer. Change nothing: the money
    // may well be there, and guessing is how orders get lost.
    await touchDbOrderVerification(order.id);
    return {
      outcome: 'unverifiable',
      transitioned: false,
      order,
      message:
        verification.reason === 'gateway_not_configured'
          ? 'The Paystack secret key is not configured on the server.'
          : 'Paystack could not be reached. The order is untouched — try verifying again shortly.'
    };
  }

  const transaction = verification.transaction;
  if (isPhonePayment(reference) && transaction.status === 'success' && (
    transaction.reference !== reference || transaction.currency !== 'GHS' ||
    transaction.channel !== 'mobile_money' || !transaction.id ||
    !Number.isSafeInteger(transaction.amount) || Number(transaction.amount) < Math.round(order.price * 100)
  )) {
    await touchDbOrderVerification(order.id, 'Phone payment verification mismatch. Review in Paystack.');
    return { outcome: 'mismatch', transitioned: false, order, message: 'Payment details did not match this phone request. Review in Paystack.' };
  }
  const verdict = adjudicatePayment(transaction, order.price);

  if (verdict.outcome === 'paid') {
    const transition = await markDbOrderPaid(order.id, {
      amountPaid: verdict.amountPaid,
      paidAt: verdict.paidAt,
      channel: verdict.channel,
      transactionId: verdict.transactionId,
      gatewayResponse: verdict.gatewayResponse,
      source: options.source
    });

    const current = transition.order || order;

    // Money arrived after we had already put the units back on sale.
    let smsSent: boolean | undefined;

    if (!options.skipSms) {
      smsSent = await notifyOrderOnce(current);
    }

    // Relay orders: book the rider (or the pickup) once the response is out.
    queueRelayDispatch(current);

    return {
      outcome: 'paid',
      transitioned: transition.transitioned,
      order: current,
      message: transition.transitioned
        ? `Payment of GH₵${verdict.amountPaid.toFixed(2)} confirmed via ${verdict.channel || 'Paystack'}.`
        : 'Payment was already confirmed for this order.',
      smsSent
    };
  }

  if (verdict.outcome === 'mismatch') {
    // Money moved but it does not match this order. Leave it unpaid and leave
    // the stock reserved — this needs a person, not an automatic decision.
    await touchDbOrderVerification(order.id, verdict.reason);
    console.error(`[payments] Order #${order.id} amount/currency mismatch: ${verdict.reason}`);
    return {
      outcome: 'mismatch',
      transitioned: false,
      order: (await getDbOrderById(order.id)) || order,
      message: `Payment mismatch — needs review. ${verdict.reason}`
    };
  }

  if (verdict.outcome === 'pending') {
    await touchDbOrderVerification(order.id, verdict.reason);
    return {
      outcome: 'pending',
      transitioned: false,
      order,
      message: 'Paystack has not finalised this payment yet. It will be confirmed automatically.'
    };
  }

  // failed | abandoned
  const transition = await markDbOrderUnsuccessful(order.id, {
    status: verdict.outcome,
    gatewayResponse: verdict.outcome === 'failed' ? verdict.gatewayResponse || verdict.reason : verdict.reason,
    source: options.source
  });

  const current = transition.order || order;
  let stockReleased = false;
  if (allowStockRelease && ageSeconds(current) >= graceSeconds) {
    stockReleased = await releaseReservationOnce(current);
  }

  return {
    outcome: verdict.outcome,
    transitioned: transition.transitioned,
    order: (await getDbOrderById(order.id)) || current,
    message:
      verdict.outcome === 'failed'
        ? `Paystack declined this payment: ${verdict.reason}`
        : 'Checkout was abandoned before payment completed.',
    stockReleased
  };
}

// ----------------------------------------------------------------
// Reconciliation sweep
// ----------------------------------------------------------------

export interface ReconcileSummary {
  checked: number;
  rescued: number;
  failed: number;
  abandoned: number;
  pending: number;
  mismatched: number;
  unverifiable: number;
  smsResent: number;
  stockReleased: number;
}

export interface ReconcileOptions {
  limit?: number;
  minAgeSeconds?: number;
  releaseGraceSeconds?: number;
  source?: PaymentVerificationSource;
}

/**
 * The safety net. Walks every card order still waiting on money and settles it
 * against Paystack — rescuing payments whose browser callback *and* webhook
 * both failed to land, and returning genuinely abandoned reservations to stock.
 *
 * Also retries confirmation texts for orders that were paid but never notified.
 */
export async function reconcilePendingPayments(
  options: ReconcileOptions = {}
): Promise<ReconcileSummary> {
  const limit = Math.min(Math.max(options.limit ?? 25, 1), 100);
  const minAgeSeconds = options.minAgeSeconds ?? SWEEP_MIN_AGE_SECONDS;
  const source = options.source ?? 'sweep';

  const summary: ReconcileSummary = {
    checked: 0,
    rescued: 0,
    failed: 0,
    abandoned: 0,
    pending: 0,
    mismatched: 0,
    unverifiable: 0,
    smsResent: 0,
    stockReleased: 0
  };

  const pendingOrders = await listDbOrdersAwaitingPayment({ minAgeSeconds, limit });

  for (const order of pendingOrders) {
    summary.checked += 1;

    try {
      const result = await settleOrderPayment(order, {
        source,
        allowStockRelease: true,
        releaseGraceSeconds: options.releaseGraceSeconds
      });

      if (result.stockReleased) summary.stockReleased += 1;

      switch (result.outcome) {
        case 'paid':
          if (result.transitioned) summary.rescued += 1;
          if (result.smsSent) summary.smsResent += 1;
          break;
        case 'failed':
          summary.failed += 1;
          break;
        case 'abandoned':
          summary.abandoned += 1;
          break;
        case 'pending':
          summary.pending += 1;
          break;
        case 'mismatch':
          summary.mismatched += 1;
          break;
        default:
          summary.unverifiable += 1;
      }
    } catch (error) {
      summary.unverifiable += 1;
      console.error(`[payments] Reconciliation failed for order #${order.id}:`, error);
    }
  }

  // Paid orders whose SMS never went out get another attempt here.
  const missingSms = await listDbOrdersMissingSms(limit);
  for (const order of missingSms) {
    try {
      if (await notifyOrderOnce(order)) summary.smsResent += 1;
    } catch (error) {
      console.error(`[payments] SMS retry failed for order #${order.id}:`, error);
    }
  }

  if (summary.checked > 0 || summary.smsResent > 0) {
    console.log(
      `[payments] Reconciled ${summary.checked} order(s): ${summary.rescued} rescued, ` +
        `${summary.abandoned} abandoned, ${summary.failed} failed, ${summary.pending} still pending, ` +
        `${summary.mismatched} mismatched, ${summary.unverifiable} unverifiable, ` +
        `${summary.stockReleased} stock release(s), ${summary.smsResent} SMS re-sent.`
    );
  }

  return summary;
}
