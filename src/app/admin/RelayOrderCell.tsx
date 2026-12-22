'use client';

import { useState } from 'react';
import { RelayLogo } from '@/components/delivery/RelayLogo';
import { formatCurrency } from '@/lib/format';
import {
  canCancelRelay,
  canRebookRelay,
  formatRelayArrival,
  formatRelayDeadline,
  relayPromisedBy,
  isRelayOrderActive,
  needsRelayApproval,
  RELAY_PICKUP_STATUS_TEXT,
  RELAY_STATUS_TEXT,
  type RelayPickupStatus,
  type RelayStatus
} from '@/lib/relay-shared';
import type { Order } from '@/types/product';
import styles from './RelayAdmin.module.css';
import { orderLabel } from '@/lib/order-reference';

function tone(status: RelayStatus | RelayPickupStatus | undefined) {
  if (status === 'delivered' || status === 'collected') return 'ok';
  if (status === 'picked_up' || status === 'on_the_way' || status === 'ready') return 'move';
  if (status === 'failed' || status === 'returned' || status === 'cancelled') return 'bad';
  return 'wait';
}

interface RelayOrderCellProps {
  order: Order;
  onUpdated: (order: Order) => void;
  notify: (message: string, tone: 'success' | 'error') => void;
}

/** Relay Dispatch status and controls inside an order row. */
export function RelayOrderCell({ order, onUpdated, notify }: RelayOrderCellProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const relay = order.relay;
  if (!relay) return null;

  const pickup = relay.pickup;
  const run = async (action: 'relayDispatch' | 'relayRefresh' | 'relayCancel', acceptPrice?: number) => {
    if (action === 'relayCancel' && !window.confirm(`Cancel the Relay rider for ${orderLabel(order)}?`)) return;
    if (acceptPrice !== undefined && !window.confirm(
      `Book ${orderLabel(order)} at ${formatCurrency(acceptPrice)}?\n\nThe customer paid ${formatCurrency(relay.quotedPrice)} for delivery. They are not charged again: your shop covers any difference.` +
      (pickup ? '\n\nThe pickup point’s details may have changed too. Tell the customer.' : '')
    )) return;
    setBusy(action);
    try {
      const response = await fetch('/api/admin/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, orderId: order.id, acceptPrice })
      });
      const data = await response.json().catch(() => null);
      if (data?.order) onUpdated(data.order);
      notify(data?.message || data?.error || 'Relay did not answer.', response.ok ? 'success' : 'error');
    } catch {
      notify('Could not reach the server. Check your connection.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const booked = Boolean(relay.deliveryId);
  const status = relay.status;
  const progress = pickup ? pickup.status : status;
  const changed = !booked && needsRelayApproval(relay);
  const label = booked
    ? pickup
      ? pickup.status ? RELAY_PICKUP_STATUS_TEXT[pickup.status].label : 'Pickup booked'
      : status ? RELAY_STATUS_TEXT[status].label : 'Booked'
    : changed ? 'Price changed' : 'Not booked';
  const eta = formatRelayArrival(relay.eta);
  const dueBy = booked && isRelayOrderActive(relay) && !eta ? formatRelayDeadline(relayPromisedBy(relay)) : '';
  const collectBy = pickup?.status === 'ready' ? formatRelayDeadline(pickup.collectBy) : '';
  const paid = order.paymentStatus === 'paid';
  const canBook = paid && !['Cancelled', 'Delivered'].includes(order.status) && (!booked || canRebookRelay(progress));

  return (
    <div className={styles.cell}>
      <div className={styles.cellTop}>
        <RelayLogo size={12} />
        <span className={styles.status} data-tone={booked ? tone(progress) : changed ? 'bad' : 'wait'}>{label}</span>
        {pickup && <span className={styles.tag}>Pickup</span>}
        {relay.urgent && <span className={styles.tag}>Express</span>}
        {relay.test && <span className={styles.tag}>Test</span>}
      </div>
      <div className={styles.meta}>
        {pickup ? pickup.name : relay.area}
        {relay.ref ? ` · ${relay.ref}` : ''}
        {` · ${formatCurrency(relay.price ?? relay.quotedPrice)}`}
        {relay.rider ? ` · Rider ${relay.rider}` : ''}
        {eta ? ` · ${eta}` : ''}
        {dueBy ? ` · by ${dueBy}` : ''}
        {collectBy ? ` · collect before ${collectBy}` : ''}
        {relay.digital ? ` · ${relay.digital}` : ''}
      </div>
      {status === 'failed' && relay.failedReason && <div className={styles.error}>{relay.failedReason}</div>}
      {status === 'delivered' && relay.receivedBy && <div className={styles.meta}>Received by {relay.receivedBy}</div>}
      {changed ? (
        <div className={styles.error}>
          ⚠ Relay now charges {formatCurrency(relay.newPrice!)}. The customer paid {formatCurrency(relay.quotedPrice)}.
        </div>
      ) : !booked && relay.error && <div className={styles.error}>⚠ {relay.error}</div>}
      {!paid && <div className={styles.meta}>{pickup ? 'Pickup' : 'Rider'} is booked once paid.</div>}
      {pickup?.status === 'awaiting_point' && <div className={styles.meta}>Send the parcel to the point, then mark it ready in Relay.</div>}

      <div className={styles.actions}>
        {canBook && (
          <button className={styles.book} disabled={busy !== null} onClick={() => run('relayDispatch', changed ? relay.newPrice! : undefined)} type="button">
            {busy === 'relayDispatch' ? 'Booking…'
              : changed ? `Book at ${formatCurrency(relay.newPrice!)}`
                : booked ? 'Book again' : pickup ? 'Book pickup' : 'Book rider'}
          </button>
        )}
        {booked && (
          <button disabled={busy !== null} onClick={() => run('relayRefresh')} type="button">
            {busy === 'relayRefresh' ? '…' : 'Refresh'}
          </button>
        )}
        {booked && !pickup && canCancelRelay(status) && (
          <button disabled={busy !== null} onClick={() => run('relayCancel')} type="button">
            {busy === 'relayCancel' ? '…' : 'Cancel rider'}
          </button>
        )}
        {relay.trackingUrl && (
          <a href={relay.trackingUrl} rel="noopener noreferrer" target="_blank">{pickup ? 'Customer page' : 'Track'} ↗</a>
        )}
      </div>
    </div>
  );
}
