'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatCurrency } from '@/lib/format';
import { describeDelivery, type DeliveryMethod } from '@/lib/delivery';
import { isRelayActive } from '@/lib/relay-shared';
import { useDeliverySettings } from '@/lib/use-delivery-settings';
import { StorePickupCard } from '@/components/delivery/StorePickupCard';
import { RelayTrackCard, type TrackedRelay } from './RelayTrackCard';
import styles from './TrackOrder.module.css';

interface TrackedItem {
  productSlug: string;
  productName: string;
  color: string;
  size: string;
  quantity: number;
  lineTotal: number;
}

interface TrackedOrder {
  /** "RD-123", or null while the payment is still being confirmed. */
  orderNumber: string | null;
  reference?: string;
  status: string;
  paymentStatus: string;
  items: TrackedItem[];
  extras?: { label: string; amount: number }[];
  price: number;
  discount?: number;
  serviceCharge?: number;
  deliveryMethod?: DeliveryMethod;
  deliveryFee?: number;
  relay?: TrackedRelay;
}

const STEPS = ['Placed', 'Processing', 'Shipped', 'Delivered'];
/** The same four steps, in the words that fit collecting from the store. */
const STORE_PICKUP_STEP_LABELS: Record<string, string> = { Shipped: 'Ready to collect', Delivered: 'Collected' };

/** What a store pickup customer should do next, for each status. */
function storePickupNote(status: string, paid: boolean, orderNumber: string | null): string {
  if (!paid) return 'Once your payment is confirmed, we’ll start getting it ready.';
  if (status === 'Shipped') return orderNumber ? `Your order is waiting for you. Show your order number ${orderNumber} when you come.` : 'Your order is waiting for you. Show your order text when you come.';
  if (status === 'Delivered') return 'Collected. Enjoy your order!';
  if (status === 'Cancelled') return 'This order was cancelled.';
  return 'We’re getting your order ready. We’ll text you as soon as you can collect it.';
}

function progressIndex(status: string) {
  return status === 'Pending' ? 0 : STEPS.indexOf(status);
}

function paymentLabel(status: string) {
  if (status === 'paid') return 'Paid';
  if (status === 'refunded') return 'Refunded';
  if (status === 'failed' || status === 'abandoned') return 'Payment not completed';
  return 'Awaiting payment confirmation';
}

export function TrackOrder() {
  const [refInput, setRefInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [order, setOrder] = useState<TrackedOrder | null>(null);

  const [activeRef, setActiveRef] = useState('');
  const { settings: deliverySettings } = useDeliverySettings();

  const lookupOrder = useCallback(async (reference: string) => {
    const trimmed = reference.trim();
    if (!trimmed) {
      setError('Enter your order reference to continue.');
      return;
    }
    setLoading(true);
    setError('');
    setOrder(null);
    try {
      const response = await fetch(`/api/orders?ref=${encodeURIComponent(trimmed)}`);
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.order) {
        throw new Error(data?.error || 'We could not find that order. Check the reference and try again.');
      }
      setOrder(data.order);
      setActiveRef(trimmed);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Order tracking is unavailable. Please try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('ref');
    if (!fromUrl) return;
    setRefInput(fromUrl);
    void lookupOrder(fromUrl);
  }, [lookupOrder]);

  // While a Relay rider or pickup is under way, keep the status fresh without a reload.
  const tracked = order?.relay;
  const relayMoving = Boolean(tracked?.booked && (tracked.pickup
    ? !['collected', 'cancelled', 'returned'].includes(tracked.pickup.status || '')
    : isRelayActive(tracked.status)));
  useEffect(() => {
    if (!relayMoving || !activeRef) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void fetch(`/api/orders?ref=${encodeURIComponent(activeRef)}`)
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => { if (data?.order) setOrder(data.order); })
        .catch(() => { /* The next tick tries again. */ });
    }, 45_000);
    return () => window.clearInterval(timer);
  }, [relayMoving, activeRef]);

  const currentStep = order ? progressIndex(order.status) : -1;
  const isStorePickup = order?.deliveryMethod === 'store-pickup';
  const stepLabel = (step: string) => (isStorePickup ? STORE_PICKUP_STEP_LABELS[step] || step : step);

  return (
    <section className={styles.panel} aria-labelledby="track-title">
      <div className={styles.intro}>
        <p className={styles.eyebrow}>Your order</p>
        <h1 id="track-title">Track order</h1>
        <p>Enter the reference from your checkout confirmation.</p>
      </div>
      <form className={styles.form} onSubmit={(event) => { event.preventDefault(); void lookupOrder(refInput); }}>
        <label className={styles.label} htmlFor="order-reference">Order reference</label>
        <div className={styles.formRow}>
          <input autoComplete="off" id="order-reference" onChange={(event) => setRefInput(event.target.value)} placeholder="RD-1025" required type="text" value={refInput} />
          <button disabled={loading} type="submit">{loading ? 'Checking…' : 'Track'}</button>
        </div>
      </form>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {loading && <p className={styles.feedback} role="status">Checking your order…</p>}

      {order && !loading && (
        <div className={styles.result} aria-live="polite">
          <div className={styles.summary}>
            <p className={styles.eyebrow}>{order.orderNumber ? `Order ${order.orderNumber}` : 'Order number given once payment is confirmed'}</p>
            <h2>{order.status === 'Pending' ? 'Order placed'
              // "Shipped" would send nobody to the pickup point.
              : order.status === 'Shipped' && (order.relay?.pickup || isStorePickup) ? 'Ready to collect'
                : order.status === 'Delivered' && isStorePickup ? 'Collected' : order.status}</h2>
            <p className={styles.payment} data-payment={order.paymentStatus}>{paymentLabel(order.paymentStatus)}</p>
            {(order.paymentStatus === 'failed' || order.paymentStatus === 'abandoned') && (
              <p className={styles.note}>If you were charged, contact us with your payment reference.</p>
            )}
            {!['paid', 'refunded', 'failed', 'abandoned'].includes(order.paymentStatus) && (
              <p className={styles.note}>If you have paid, your status will update after confirmation. Please do not pay again.</p>
            )}
          </div>
          {isStorePickup && deliverySettings.storePickup.address && (
            <div className={styles.storePickup}>
              <StorePickupCard
                note={storePickupNote(order.status, order.paymentStatus === 'paid', order.orderNumber)}
                ready={order.status === 'Shipped'}
                status={order.status === 'Shipped' ? 'Ready to collect' : order.status === 'Delivered' ? 'Collected' : 'Pick up at our store'}
                store={deliverySettings.storePickup}
              />
            </div>
          )}
          {order.relay && (
            <RelayTrackCard orderRef={activeRef || order.orderNumber || ''} paid={order.paymentStatus === 'paid'} relay={order.relay} />
          )}
          {currentStep >= 0 && !order.relay?.booked && (
            <details className={styles.details}>
              <summary>{isStorePickup ? 'Pickup progress' : 'Delivery progress'} <span aria-hidden="true">+</span></summary>
              <ol className={styles.steps}>
                {STEPS.map((step, index) => (
                  <li className={index <= currentStep ? styles.stepDone : ''} key={step} aria-current={index === currentStep ? 'step' : undefined}>
                    <span className={styles.stepMark} aria-hidden="true">{index < currentStep ? '✓' : index + 1}</span>{stepLabel(step)}
                  </li>
                ))}
              </ol>
            </details>
          )}
          <details className={styles.details}>
            <summary>Order details <span aria-hidden="true">+</span></summary>
            <div className={styles.detailBody}>
              {order.items?.map((item, index) => (
                <div className={styles.line} key={`${item.productSlug}-${item.color}-${item.size}-${index}`}>
                  <div><strong>{item.productName}</strong><small>{item.color} · Size {item.size} · Qty {item.quantity}</small></div>
                  <span>{formatCurrency(Number(item.lineTotal))}</span>
                </div>
              ))}
              {order.extras?.map((extra, index) => (
                <div className={styles.line} key={`${extra.label}-${index}`}><span>{extra.label}</span><span>{formatCurrency(Number(extra.amount))}</span></div>
              ))}
              {order.deliveryMethod && order.deliveryMethod !== 'none' && (
                <div className={styles.line}>
                  <div>
                    <strong>{describeDelivery(order.deliveryMethod, order.deliveryFee, { urgent: order.relay?.urgent }).label}</strong>
                    <small>{describeDelivery(order.deliveryMethod, order.deliveryFee, { urgent: order.relay?.urgent }).detail}</small>
                  </div>
                  <span>{order.deliveryFee ? formatCurrency(order.deliveryFee) : 'Free'}</span>
                </div>
              )}
              <div className={`${styles.line} ${styles.total}`}><strong>Total</strong><strong>{formatCurrency(Number(order.price))}</strong></div>
              {Number(order.discount) > 0 && <p className={styles.small}>Includes {formatCurrency(Number(order.discount))} discount.</p>}
              {Number(order.serviceCharge) > 0 && <p className={styles.small}>Includes service charge.</p>}
              {order.reference && <p className={styles.small}>Payment reference: {order.reference}</p>}
            </div>
          </details>
        </div>
      )}
    </section>
  );
}
