'use client';

import { useMemo, useState } from 'react';
import type { Order } from '@/types/product';
import type { OrderPaymentSummary } from '@/lib/order-receipt';
import { formatCurrency } from '@/lib/format';
import { formatAdminDateTime } from '@/lib/admin-metrics';
import {
  CLEANUP_AGE_OPTIONS,
  CLEANUP_BATCH_LIMIT,
  isClearable,
  type CleanupCriteria,
  type UnconfirmedKind
} from '@/lib/order-cleanup-rules';
import styles from './Admin.module.css';

export interface CleanupResponse {
  message: string;
  orders: Order[];
  summary?: OrderPaymentSummary | null;
  cleanup: {
    cleared: number;
    clearedValue: number;
    rescued: { id: number; orderNumber?: string; customerName: string }[];
    kept: { id: number; label: string; reason: string }[];
    more: boolean;
  };
}

const KINDS: { kind: UnconfirmedKind; label: string; hint: string }[] = [
  { kind: 'failed', label: 'Payment failed', hint: 'Paystack declined the charge.' },
  { kind: 'abandoned', label: 'Abandoned checkouts', hint: 'The customer left before paying.' },
  { kind: 'unpaid', label: 'Never paid', hint: 'Started, but no payment came in.' }
];

/**
 * Clears checkouts that never became orders. The list is a preview: the
 * server asks Paystack about every one again before removing it, and confirms
 * any that turn out to be paid instead.
 */
export function CleanupOrdersModal({ orders, now, onClose, onDone }: {
  orders: Order[];
  now: number;
  onClose: () => void;
  onDone: (data: CleanupResponse) => void;
}) {
  const [kinds, setKinds] = useState<UnconfirmedKind[]>(['failed', 'abandoned']);
  const [olderThanHours, setOlderThanHours] = useState(24);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<CleanupResponse['cleanup'] | null>(null);

  const criteria: CleanupCriteria = useMemo(() => ({ kinds, olderThanHours }), [kinds, olderThanHours]);
  const matches = useMemo(
    () => orders.filter((order) => isClearable(order, criteria, now))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [orders, criteria, now]
  );
  const countFor = (kind: UnconfirmedKind) =>
    orders.filter((order) => isClearable(order, { kinds: [kind], olderThanHours }, now)).length;
  const value = matches.reduce((sum, order) => sum + (Number(order.price) || 0), 0);
  const thisRun = Math.min(matches.length, CLEANUP_BATCH_LIMIT);

  const toggle = (kind: UnconfirmedKind) =>
    setKinds((current) => current.includes(kind) ? current.filter((k) => k !== kind) : [...current, kind]);

  const run = async () => {
    if (matches.length === 0 || working) return;
    if (!window.confirm(
      `Clear ${thisRun} unconfirmed checkout${thisRun === 1 ? '' : 's'}?\n\n` +
        'Each one is checked with Paystack first. Any that turn out to be paid are confirmed and kept. ' +
        'Orders with an order number are never touched.'
    )) return;

    setWorking(true);
    setError('');
    try {
      const response = await fetch('/api/admin/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clearUnconfirmed', ...criteria })
      });
      const data = await response.json();
      if (!response.ok || !data.cleanup) throw new Error(data.error || 'The clean-up did not finish.');
      setResult(data.cleanup);
      onDone(data as CleanupResponse);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The clean-up did not finish.');
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className={styles.modalOverlay} onMouseDown={(event) => { if (event.target === event.currentTarget && !working) onClose(); }}>
      <div aria-labelledby="cleanup-title" aria-modal="true" className={`${styles.modalContent} ${styles.cleanupModal}`} role="dialog">
        <div className={styles.modalHeader}>
          <h2 className={styles.modalTitle} id="cleanup-title">Clean up unconfirmed orders</h2>
          <button aria-label="Close clean-up" className={styles.closeButton} disabled={working} onClick={onClose} type="button">×</button>
        </div>

        <div className={styles.cleanupBody}>
          <p className={styles.cleanupIntro}>
            Checkouts whose payment never came through have <strong>no order number</strong>. Clear them to keep your
            orders list clean. Paid, cash-on-delivery and numbered orders are never touched.
          </p>

          <fieldset className={styles.cleanupGroup} disabled={working}>
            <legend>What to clear</legend>
            {KINDS.map(({ kind, label, hint }) => (
              <label className={styles.cleanupChoice} key={kind}>
                <input checked={kinds.includes(kind)} onChange={() => toggle(kind)} type="checkbox" />
                <span>
                  <strong>{label} <em>({countFor(kind)})</em></strong>
                  <small>{hint}</small>
                </span>
              </label>
            ))}
          </fieldset>

          <fieldset className={styles.cleanupGroup} disabled={working}>
            <legend>Only if older than</legend>
            <div className={styles.cleanupAges}>
              {CLEANUP_AGE_OPTIONS.map((option) => (
                <button
                  aria-pressed={olderThanHours === option.hours}
                  className={olderThanHours === option.hours ? styles.cleanupAgeOn : ''}
                  key={option.hours}
                  onClick={() => setOlderThanHours(option.hours)}
                  type="button"
                >
                  {option.label}
                </button>
              ))}
            </div>
            <small>Newer checkouts are left alone: the customer may still be paying.</small>
          </fieldset>

          <div className={styles.cleanupPreview} aria-live="polite">
            <div className={styles.cleanupTotal}>
              <strong>{matches.length}</strong> checkout{matches.length === 1 ? '' : 's'} · {formatCurrency(value)} never received
            </div>
            {matches.length > 0 ? (
              <ul>
                {matches.slice(0, 8).map((order) => (
                  <li key={order.id}>
                    <span>{order.customerName || 'No name'}</span>
                    <span>{formatCurrency(order.price)}</span>
                    <span data-kind={order.paymentStatus}>{order.paymentStatus === 'unpaid' ? 'never paid' : order.paymentStatus}</span>
                    <span>{formatAdminDateTime(order.createdAt)}</span>
                  </li>
                ))}
                {matches.length > 8 && <li className={styles.cleanupMore}>and {matches.length - 8} more</li>}
              </ul>
            ) : (
              <p>Nothing matches. Your orders list is already clean for these choices.</p>
            )}
            {matches.length > CLEANUP_BATCH_LIMIT && (
              <p className={styles.cleanupNote}>Up to {CLEANUP_BATCH_LIMIT} are cleared at a time. Run it again for the rest.</p>
            )}
          </div>

          {result && (
            <div className={styles.cleanupResult} role="status">
              <strong>Cleared {result.cleared}</strong>
              {result.clearedValue > 0 && <> · {formatCurrency(result.clearedValue)}</>}
              {result.rescued.length > 0 && (
                <p>Paid after all, now confirmed: {result.rescued.map((o) => `${o.orderNumber || 'order'} (${o.customerName})`).join(', ')}.</p>
              )}
              {result.kept.length > 0 && (
                <details>
                  <summary>{result.kept.length} kept to be safe</summary>
                  <ul>{result.kept.map((k) => <li key={k.id}>{k.label}: {k.reason}</li>)}</ul>
                </details>
              )}
            </div>
          )}

          {error && <p className={styles.smsEditorError} role="alert">{error}</p>}

          <div className={styles.smsEditorActions}>
            <button className={styles.cancelButton} disabled={working} onClick={onClose} type="button">
              {result ? 'Done' : 'Cancel'}
            </button>
            <button className={styles.cleanupRun} disabled={working || matches.length === 0} onClick={run} type="button">
              {working ? 'Checking with Paystack…' : `Check & clear ${thisRun}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
