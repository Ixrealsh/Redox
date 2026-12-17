'use client';

import { useEffect, useRef, useState } from 'react';
import type { Order } from '@/types/product';
import { formatGhanaPhone, isValidGhanaPhone } from '@/lib/phone';
import { isPhonePayment } from '@/lib/in-person-payment';
import styles from './Admin.module.css';

export function PhonePayment({ order, onUpdated }: { order: Order; onUpdated: (order: Order) => void }) {
  const [provider, setProvider] = useState('mtn');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const inFlight = useRef(false);
  const updateRef = useRef(onUpdated);
  useEffect(() => { updateRef.current = onUpdated; }, [onUpdated]);
  const initiated = isPhonePayment(order.paymentReference);
  const unpaid = !['paid', 'refunded'].includes(order.paymentStatus);

  useEffect(() => {
    if (!initiated || !unpaid) return;
    let cancelled = false;
    let checking = false;
    const deadline = Date.now() + 4 * 60_000;
    const timer = setInterval(async () => {
      if (checking || Date.now() > deadline) return;
      checking = true;
      try {
        const response = await fetch('/api/admin/orders', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'verifyPayment', orderId: order.id })
        });
        const data = await response.json();
        if (!cancelled && response.ok) {
          if (data.order) updateRef.current(data.order);
          setMessage(data.message);
        }
      } catch { /* Keep the saved request; the webhook can still confirm payment. */ }
      finally { checking = false; }
    }, 15_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [initiated, unpaid, order.id]);

  if (order.source !== 'admin' || !unpaid) return null;
  if (!initiated && (order.paymentReference || order.status !== 'Pending' || order.price <= 0)) return null;
  const phone = formatGhanaPhone(order.customerPhone);
  const ready = isValidGhanaPhone(phone) && consent;

  async function requestPayment() {
    if (inFlight.current || !ready) return;
    inFlight.current = true;
    setBusy(true);
    setMessage('Sending payment request…');
    try {
      const response = await fetch('/api/admin/orders/payment', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: order.id, provider, expectedTotal: Number(order.price),
          expectedPhone: phone, expectedEmail: order.customerEmail, customerConsented: true })
      });
      const data = await response.json();
      if (data.order) onUpdated(data.order);
      setMessage(data.message || data.error || 'Refresh and check the payment status.');
      if (!response.ok && !data.order) {
        // A previous request may have committed even though its response was lost.
        const refreshed = await fetch('/api/admin/orders');
        const snapshot = await refreshed.json();
        const saved = snapshot.orders?.find((candidate: Order) => candidate.id === order.id);
        if (saved) onUpdated(saved);
      }
    } catch {
      setMessage('Connection lost. Refresh and check Paystack before taking another payment.');
    } finally { inFlight.current = false; setBusy(false); }
  }

  async function checkPayment() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const response = await fetch('/api/admin/orders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'verifyPayment', orderId: order.id })
      });
      const data = await response.json();
      if (response.ok && data.order) onUpdated(data.order);
      setMessage(data.message || data.error || 'Payment could not be checked.');
    } catch { setMessage('Connection lost. Check again shortly. No new payment was requested.'); }
    finally { inFlight.current = false; setBusy(false); }
  }

  return <div data-order-action style={{ display: 'grid', gap: 8, padding: '12px 0', maxWidth: 360 }}>
    {initiated ? <>
      <p>{order.gatewayResponse?.includes('extra authentication') ? order.gatewayResponse : order.paymentStatus === 'unpaid'
        ? 'We’ll check automatically for four minutes. Wait for payment confirmation before handing over the order.'
        : 'Payment was not completed. Check Paystack before collecting another payment.'}</p>
      <button className={styles.saveButton} type="button" disabled={busy} onClick={checkPayment}>{busy ? 'Checking…' : 'Check Paystack'}</button>
    </> : <>
      <strong>Request Mobile Money payment</strong>
      <span>GHS {Number(order.price).toFixed(2)} to +{phone}</span>
      <label>Customer network
        <select aria-label="Customer mobile money network" className={styles.input} value={provider} onChange={e => setProvider(e.target.value)} disabled={busy}>
          <option value="mtn">MTN</option><option value="atl">ATMoney</option><option value="vod">Telecel</option>
        </select>
      </label>
      {!isValidGhanaPhone(phone) && <p>Add a valid Ghanaian phone number using Edit order first.</p>}
      {!order.customerEmail && <small>The store’s admin email will receive the Paystack email receipt.</small>}
      <label><input type="checkbox" checked={consent} disabled={busy} onChange={e => setConsent(e.target.checked)} /> Customer agrees to this amount, phone number and network.</label>
      <button className={styles.saveButton} type="button" disabled={!ready || busy} onClick={requestPayment}>{busy ? 'Requesting…' : 'Send payment prompt'}</button>
      <small>The customer enters their PIN only on their own phone. Never ask for their PIN or OTP.</small>
    </>}
    {message && <p role="status" aria-live="polite">{message}</p>}
  </div>;
}
