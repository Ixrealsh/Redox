'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { MobilePayIcon } from '@/components/ui/Icons';
import { cedis } from '@/lib/activity';
import { isPhonePayment } from '@/lib/in-person-payment';
import { formatGhanaPhone, isValidGhanaPhone } from '@/lib/phone';
import type { Order } from '@/types/product';
import { call } from '../../../_ui/call';
import { cx, ui } from '../../../_ui/kit';
import { Sheet } from '../../../_ui/Sheet';
import { toast } from '../../../_ui/toast';

const NETWORKS = [['mtn', 'MTN'], ['vod', 'Telecel'], ['atl', 'AT Money']] as const;

/** Asks the customer's own phone for the money, then watches for it. */
export function MomoRequest({ order, onChanged }: { order: Order; /** Shows the order as it is now. */ onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [network, setNetwork] = useState('mtn');
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  const once = useRef(false);
  const sent = isPhonePayment(order.paymentReference);
  const phone = formatGhanaPhone(order.customerPhone);

  const settled = useEffectEvent(onChanged);
  useEffect(() => {
    if (!sent) return;
    let looking = false;
    const until = Date.now() + 4 * 60_000;
    const timer = window.setInterval(async () => {
      if (looking || Date.now() > until || document.visibilityState !== 'visible') return;
      looking = true;
      try {
        const result = await call<{ changed: boolean }>('/api/admin/orders', 'POST', { action: 'verifyPayment', orderId: order.id });
        if (result.changed) settled();
      } catch { /* The request is saved, and Paystack also tells the shop by itself. */ } finally { looking = false; }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [sent, order.id]);

  const check = async () => {
    setBusy(true);
    try {
      const result = await call('/api/admin/orders', 'POST', { action: 'verifyPayment', orderId: order.id });
      setSaid(result.message ?? '');
      onChanged();
    } catch (error) { toast.bad(error); } finally { setBusy(false); }
  };
  const request = async () => {
    if (once.current) return;
    once.current = true;
    setBusy(true);
    try {
      const { message } = await call('/api/admin/orders/payment', 'POST', { orderId: order.id, provider: network, expectedTotal: Number(order.price), expectedPhone: phone, expectedEmail: order.customerEmail, customerConsented: true });
      toast.ok(message ?? 'Request sent');
      setOpen(false);
    } catch (error) { toast.bad(error); } finally {
      once.current = false;
      setBusy(false);
      onChanged();
    }
  };

  if (sent) {
    return (
      <>
        <p className={ui.note}>{order.gatewayResponse?.includes('extra authentication') ? order.gatewayResponse : order.paymentStatus === 'unpaid' ? 'A MoMo request is on the customer’s phone. Wait for “Paid” before you hand anything over.' : 'The request was not completed.'}</p>
        <button className={cx(ui.btn, ui.quiet)} disabled={busy} onClick={check} type="button">{busy ? 'Checking…' : 'Check payment'}</button>
        {said && <p className={ui.help} role="status">{said}</p>}
      </>
    );
  }
  if (order.paymentReference || order.status !== 'Pending' || order.price <= 0 || !isValidGhanaPhone(phone)) return null;
  return (
    <>
      <button className={cx(ui.btn, ui.quiet)} onClick={() => setOpen(true)} type="button"><MobilePayIcon />Ask for MoMo</button>
      {open && (
        <Sheet footer={<button className={cx(ui.btn, ui.main)} disabled={!agreed || busy} onClick={request} type="button">{busy ? 'Sending…' : `Ask for ${cedis(order.price)}`}</button>} onClose={() => { if (!busy) setOpen(false); }} title="Ask for MoMo">
          <div className={ui.form}>
            <p style={{ color: 'var(--ink-2)' }}>+{phone} gets a request for {cedis(order.price)}. They approve it with their PIN, on their own phone only.</p>
            <div className={ui.field}><p className={ui.label}>Their network</p><div className={ui.segments}>{NETWORKS.map(([key, label]) => <button aria-pressed={network === key} className={cx(ui.segment, network === key && ui.segmentOn)} key={key} onClick={() => setNetwork(key)} type="button">{label}</button>)}</div></div>
            <button aria-checked={agreed} className={ui.switchRow} onClick={() => setAgreed(!agreed)} role="switch" type="button"><span className={ui.switchText}><b>The customer agreed</b><small>To this amount, number and network.</small></span><span aria-hidden="true" className={ui.switch} /></button>
          </div>
        </Sheet>
      )}
    </>
  );
}
