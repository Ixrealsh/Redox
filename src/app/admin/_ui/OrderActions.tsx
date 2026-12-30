'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { QuickOrder } from '@/lib/order-steps';
import { PrintIcon } from './icons';
import { cx, ui } from './kit';
import { useMove } from './MoveOrders';
import { printSlips } from './print';
import { useAsk } from './Sheet';
import { toast } from './toast';

/** The everyday jobs of an order, from wherever it is listed. */
export function useOrderActions(texts: boolean, onDone?: () => void, onMoved?: (moved: number[]) => void) {
  const router = useRouter();
  const { ask, sheet: question } = useAsk();
  const { move, busy: moving, sheet: moves } = useMove({ texts, onDone: (moved) => { onDone?.(); onMoved?.(moved); } });
  const [busy, setBusy] = useState(false);

  const print = async (orders: QuickOrder[], onlyWaiting: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const { started, message } = await printSlips(orders.map((order) => order.id), onlyWaiting);
      const [first] = orders;
      // A slip of the finger is put right with one more tap.
      toast.ok(message, orders.length === 1 && started.length ? { label: 'Undo', run: () => move([{ ...first!, status: 'Processing' }], 'Pending') } : undefined);
    } catch (error) { toast.bad(error); } finally {
      setBusy(false);
      onDone?.();
      router.refresh();
    }
  };
  const goOn = (order: QuickOrder) => {
    if (order.next?.action === 'print') void print([order], true);
    else if (order.next) move([order], order.next.status);
  };
  return { ask, busy: busy || moving, goOn, move, print, sheet: <>{question}{moves}</> };
}

/** Under or beside one order in a list: the next step, and its slip. */
export function OrderActions({ order, may, texts, slipOnly = false, onDone }: { order: QuickOrder; may: { pack: boolean; print: boolean }; texts: boolean; slipOnly?: boolean; onDone?: () => void }) {
  const { busy, goOn, print, sheet } = useOrderActions(texts, onDone);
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
