'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { QuickOrder } from '@/lib/order-steps';
import { call } from './call';
import { PrintIcon } from './icons';
import { cx, ui } from './kit';
import { printSlips } from './print';
import { useAsk } from './Sheet';
import { toast } from './toast';

/** The everyday jobs of an order, from wherever it is listed. */
function useOrderActions(texts: boolean) {
  const router = useRouter();
  const { ask, sheet } = useAsk();
  const [busy, setBusy] = useState(false);

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await work(); } catch (error) { toast.bad(error); } finally { setBusy(false); router.refresh(); }
  };
  const move = async (order: QuickOrder, from: string, to: string) => call<{ smsFailed?: boolean }>('/api/admin/orders', 'POST', { action: 'updateStatus', orderId: order.id, status: to, from });
  /** A slip of the finger on a small button is put right with one more tap. */
  const undo = (order: QuickOrder, now: string) => ({ label: 'Undo', run: () => void run(async () => { await move(order, now, order.status); toast.ok(`${order.number} is back where it was`); }) });

  const print = (orders: QuickOrder[], onlyWaiting: boolean) => run(async () => {
    const { started, message } = await printSlips(orders.map((order) => order.id), onlyWaiting);
    toast.ok(message, orders.length === 1 && started.length ? undo(orders[0]!, 'Processing') : undefined);
  });
  const goOn = (order: QuickOrder) => {
    const { next } = order;
    if (!next) return;
    if (next.action === 'print') return void print([order], true);
    const texting = next.action === 'send' && order.textsOnSend && texts;
    const go = () => run(async () => {
      const { message, smsFailed } = await move(order, order.status, next.status);
      if (smsFailed) toast.bad(message); else toast.ok(message ?? 'Done', texting ? undefined : undo(order, next.status));
    });
    // A text can't be taken back and costs money, so that one asks first.
    if (next.action !== 'send' || (!order.owes && !texting)) return void go();
    ask({
      title: order.owes ? 'Send it without payment?' : `${next.short}: ${order.number}?`,
      body: <>{order.owes && <p>This order is not paid yet. Only send it if you know the money is coming.</p>}{texting && <p>{order.customer} gets a text about it.</p>}</>,
      yes: order.owes ? 'Send it anyway' : 'Yes', run: go
    });
  };
  return { ask, busy, goOn, print, sheet };
}

/** Under or beside one order in a list: the next step, and its slip. */
export function OrderActions({ order, may, texts, slipOnly = false }: { order: QuickOrder; may: { pack: boolean; print: boolean }; texts: boolean; slipOnly?: boolean }) {
  const { busy, goOn, print, sheet } = useOrderActions(texts);
  const next = may.pack && (!slipOnly || order.next?.action === 'print') ? order.next : null;
  return (
    <>
      {next && <button aria-label={`${next.short}, ${order.number}`} className={cx(ui.btn, ui.small, next.action === 'print' ? ui.main : ui.quiet)} data-tour="quick" disabled={busy} onClick={() => goOn(order)} type="button">{next.action === 'print' && <PrintIcon size={17} />}{busy ? 'One moment…' : next.short}</button>}
      {may.print && next?.action !== 'print' && order.status !== 'Cancelled' && <button aria-label={`Print the slip of ${order.number}`} className={cx(ui.btn, ui.quiet, ui.small, ui.square)} data-tour="reprint" disabled={busy} onClick={() => void print([order], false)} title="Print slip" type="button"><PrintIcon size={18} /></button>}
      {sheet}
    </>
  );
}

/** All the slips that wait, in one print. */
export function PrintAll({ orders, className }: { orders: QuickOrder[]; className?: string }) {
  const { ask, busy, print, sheet } = useOrderActions(false);
  const count = orders.length;
  if (count < 2) return null;
  return (
    <>
      <button className={cx(ui.btn, ui.main, ui.small, className)} data-tour="print-all" disabled={busy} onClick={() => ask({ title: `Print ${count} slips?`, body: <p>They come out together, the oldest order first, and all {count} move to Packing.</p>, yes: 'Print them', run: () => print(orders, true) })} type="button"><PrintIcon size={17} />{busy ? 'One moment…' : `Print all ${count}`}</button>
      {sheet}
    </>
  );
}

/** At the top of an order: its slip again, as often as needed. */
export function PrintButton({ order }: { order: QuickOrder }) {
  const { busy, print } = useOrderActions(false);
  return <button className={cx(ui.btn, ui.quiet, ui.small)} data-tour="print" disabled={busy} onClick={() => void print([order], false)} type="button"><PrintIcon size={18} />Print</button>;
}
