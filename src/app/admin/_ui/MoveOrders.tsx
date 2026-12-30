'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { cedis } from '@/lib/activity';
import { stepChoices, type Movable, type Tone } from '@/lib/order-steps';
import type { OrderStatus } from '@/types/product';
import { call } from './call';
import { cx, Status, ui } from './kit';
import { Sheet } from './Sheet';
import { toast } from './toast';
import styles from './MoveOrders.module.css';

/** The server takes this many at a time, so a long list never runs out of time. */
const PART = 10;
const IN_WORK = ['Pending', 'Processing', 'Shipped', 'Delivered'];

type Result = { id: number; number: string | null; ok: boolean; error?: string; smsSent?: boolean; smsFailed?: boolean };
type Plan = { orders: Movable[]; status: OrderStatus; label: string; /** Chosen too, but there already. */ there: number[] };

const some = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en-GH')} ${count === 1 ? one : many}`;
const nameOf = (order: Pick<Movable, 'number' | 'customer'>) => order.number ?? order.customer;
/** "RD-4, RD-7 and 3 more". */
const listed = (names: string[]) => (names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '));

/**
 * Puts orders in any step: one from its own list, or many together. It asks
 * first when a text goes out, money is missing or something is cancelled, and
 * offers Undo when nothing left the shop.
 */
export function useMove({ texts, onDone }: { texts: boolean; onDone?: (moved: number[], status: OrderStatus) => void }) {
  const router = useRouter();
  const [plan, setPlan] = useState<Plan | null>(null);
  /** Where they are being put right now, and how many are there. */
  const [going, setGoing] = useState<{ status: OrderStatus; at: number } | null>(null);

  const go = async ({ orders, status, label, there }: Plan, text = true) => {
    const results: Result[] = [];
    let said = '';
    setGoing({ status, at: 0 });
    try {
      if (orders.length === 1) {
        const [order] = orders as [Movable];
        const { message, smsSent, smsFailed } = await call<{ smsSent: boolean; smsFailed: boolean }>('/api/admin/orders', 'POST', { action: 'updateStatus', orderId: order.id, status, from: order.status, text });
        results.push({ id: order.id, number: order.number, ok: true, smsSent, smsFailed });
        said = message ?? '';
      } else {
        for (let start = 0; start < orders.length; start += PART) {
          const part = await call<{ results: Result[] }>('/api/admin/orders', 'POST', { action: 'updateMany', orderIds: orders.slice(start, start + PART).map((order) => order.id), status, text });
          results.push(...part.results);
          setGoing({ status, at: results.length });
        }
      }
    } catch (error) {
      toast.bad(error);
    }
    const moved = results.filter((result) => result.ok);
    const texted = moved.filter((result) => result.smsSent).length;
    const silent = moved.filter((result) => result.smsFailed).length;
    const stuck = results.filter((result) => !result.ok);
    if (moved.length) {
      const before = orders.filter((order) => moved.some((result) => result.id === order.id));
      const message = said || `${some(moved.length, 'order')}: ${label}.${texted ? ` ${some(texted, 'customer')} got a text.` : ''}${silent ? ` ${some(silent, 'text')} did not go out.` : ''}`;
      if (silent) toast.bad(message);
      else toast.ok(message, texted || status === 'Cancelled' ? undefined : { label: 'Undo', run: () => void undo(before) });
    }
    if (stuck.length) toast.bad(`${some(stuck.length, 'order')} did not move: ${listed(stuck.map((result) => `${result.number ?? 'one'}${stuck.length < 3 ? ` (${result.error})` : ''}`))}`);
    setGoing(null);
    setPlan(null);
    onDone?.([...moved.map((result) => result.id), ...there], status);
    router.refresh();
  };

  /** Each back to where it was. */
  const undo = async (orders: Movable[]) => {
    const steps = [...new Set(orders.map((order) => order.status))] as OrderStatus[];
    setGoing({ status: steps[0]!, at: 0 });
    try {
      for (const status of steps) {
        const back = orders.filter((order) => order.status === status);
        for (let start = 0; start < back.length; start += PART) await call('/api/admin/orders', 'POST', { action: 'updateMany', orderIds: back.slice(start, start + PART).map((order) => order.id), status, text: false });
      }
      toast.ok(orders.length === 1 ? `${nameOf(orders[0]!)} is back where it was` : `All ${orders.length} are back where they were`);
    } catch (error) { toast.bad(error); } finally {
      setGoing(null);
      onDone?.(orders.map((order) => order.id), steps[0]!);
      router.refresh();
    }
  };

  const move = (orders: Movable[], status: OrderStatus) => {
    if (going) return;
    const others = orders.filter((order) => order.status !== status);
    const label = stepChoices(others.length > 0 && others.every((order) => order.pickup)).find((choice) => choice.status === status)!.label;
    if (!others.length) return toast.ok(orders.length === 1 ? 'It is there already' : 'They are all there already');
    const next = { orders: others, status, label, there: orders.filter((order) => !others.includes(order)).map((order) => order.id) };
    const [one] = others as [Movable];
    const calm = others.length === 1 && status !== 'Cancelled' && !(status === 'Shipped' && (one.owes || (texts && one.textsOnSend))) && !(IN_WORK.includes(status) && (!one.number || one.status === 'Cancelled'));
    if (calm) void go(next); else setPlan(next);
  };

  return {
    move,
    busy: going !== null,
    to: going?.status ?? null,
    sheet: plan && <MoveSheet at={going?.at ?? null} onClose={() => { if (!going) setPlan(null); }} onGo={(text) => void go(plan, text)} plan={plan} texts={texts} />
  };
}

/** What is about to happen, in full, before it does. */
function MoveSheet({ plan: { orders, status, label }, texts, at, onGo, onClose }: { plan: Plan; texts: boolean; at: number | null; onGo: (text: boolean) => void; onClose: () => void }) {
  const [text, setText] = useState(true);
  const [one] = orders as [Movable];
  const many = orders.length > 1;
  const cancel = status === 'Cancelled';
  const reached = status === 'Shipped' ? orders.filter((order) => order.textsOnSend) : [];
  const owing = IN_WORK.includes(status) ? orders.filter((order) => order.owes) : [];
  const bare = IN_WORK.includes(status) ? orders.filter((order) => !order.number) : [];
  const undone = IN_WORK.includes(status) ? orders.filter((order) => order.status === 'Cancelled') : [];
  const paid = cancel ? orders.filter((order) => order.paid > 0) : [];
  const back = paid.reduce((sum, order) => sum + order.paid, 0);
  const title = cancel ? (many ? `Cancel ${orders.length} orders?` : `Cancel ${one.number ?? 'this order'}?`) : many ? `Move ${orders.length} orders to “${label}”?` : `Move ${nameOf(one)} to “${label}”?`;
  const yes = cancel ? (many ? `Cancel all ${orders.length}` : 'Cancel the order') : owing.length === orders.length && status !== 'Pending' ? 'Yes, without payment' : many ? `Move all ${orders.length}` : 'Move it';
  return (
    <Sheet
      footer={
        <div className={cx(ui.grid1, ui.sheetFoot2)}>
          <button className={cx(ui.btn, ui.quiet)} disabled={at !== null} onClick={onClose} type="button">{cancel ? 'Keep' : 'Go back'}</button>
          <button className={cx(ui.btn, cancel ? ui.danger : ui.main)} disabled={at !== null} onClick={() => onGo(text)} type="button">{at === null ? yes : many ? `${at} of ${orders.length}…` : 'One moment…'}</button>
        </div>
      }
      onClose={onClose}
      title={title}
    >
      <div className={ui.stack} style={{ color: 'var(--ink-2)' }}>
        {many && <p>{listed(orders.map(nameOf))}</p>}
        {owing.length > 0 && <p className={cx(ui.note, ui.noteWarn)} style={{ color: 'var(--ink)' }}>{many ? `${some(owing.length, 'order is', 'orders are')} not paid yet: ${listed(owing.map(nameOf))}.` : 'This order is not paid yet.'} Go on only if you know the money is coming.</p>}
        {undone.length > 0 && <p className={cx(ui.note, ui.noteWarn)} style={{ color: 'var(--ink)' }}>{many ? `${some(undone.length, 'of them was', 'of them were')} cancelled: ${listed(undone.map(nameOf))}. ${undone.length === 1 ? 'It comes' : 'They come'} back, and the pieces leave the stock again.` : 'This order was cancelled. It comes back, and its pieces leave the stock again.'}</p>}
        {bare.length > 0 && <p>{many ? `${some(bare.length, 'of them gets', 'of them get')} an order number now.` : 'It gets its order number now.'}</p>}
        {reached.length > 0 && texts && (
          <button aria-checked={text} className={ui.switchRow} onClick={() => setText(!text)} role="switch" type="button">
            <span className={ui.switchText}><b>{many ? `Text ${some(reached.length, 'customer')}` : `Text ${one.customer}`}</b><small>{text ? `Says it is ${label === 'Ready to collect' ? 'ready to collect' : 'on its way'}. About ${some(reached.length, 'text')}.` : 'Nobody is told. You can still send it later.'}</small></span>
            <span aria-hidden="true" className={ui.switch} />
          </button>
        )}
        {status === 'Shipped' && !texts && <p>Texts about sent orders are off in Settings, so nobody is told.</p>}
        {cancel && (
          <>
            {orders.some((order) => order.holds) && <p>The pieces go back in stock.</p>}
            {paid.length > 0 && <p>{many ? `${some(paid.length, 'order was', 'orders were')} paid (${cedis(back)}).` : 'It was paid.'} Send {many ? 'the money' : `the ${cedis(back)}`} back yourself, then mark {many ? 'each' : 'it'} as refunded.</p>}
            {orders.some((order) => order.rider) && <p>{many ? 'Their riders are' : 'The rider is'} cancelled too.</p>}
            <p>{many ? 'The customers are not told. Call them if they need' : 'The customer is not told. Call them if they need'} to know.</p>
          </>
        )}
      </div>
    </Sheet>
  );
}

const TONE: Record<Tone, string> = { todo: styles.todo!, moving: styles.moving!, good: styles.good!, bad: styles.bad!, off: styles.off! };

/** Where an order is, and the list to put it anywhere else. */
export function StatusPicker({ order, may, texts, onDone, className }: { order: Movable; may: { pack: boolean; remove: boolean }; texts: boolean; onDone?: () => void; className?: string }) {
  // Saved, and shown at once: the list itself comes back from the server a moment later.
  const [saved, setSaved] = useState<{ from: string; to: OrderStatus } | null>(null);
  if (saved && saved.from !== order.status) setSaved(null);
  const { move, busy, to, sheet } = useMove({ texts, onDone: (moved, status) => { if (moved.length) setSaved({ from: order.status, to: status }); onDone?.(); } });
  const choices = stepChoices(order.pickup);
  // A checkout without a number is not in "To pack", whatever it was saved as. And never an empty box for a step nobody knows.
  const known = choices.some((choice) => choice.status === order.status) ? order.status : 'Pending';
  const now = known === 'Pending' && !order.number ? 'Awaiting Payment' : known;
  const value = to ?? (saved?.from === order.status ? saved.to : now);
  const { label, tone } = choices.find((choice) => choice.status === value)!;
  if (!may.pack || (order.status === 'Cancelled' && !may.remove)) return <Status className={className} label={label} tone={tone} />;
  return (
    <>
      <select
        aria-label={`Step of ${nameOf(order)}`}
        className={cx(styles.picker, TONE[tone], className)}
        data-tour="order-status"
        disabled={busy}
        onChange={(event) => move([order], event.target.value as OrderStatus)}
        value={value}
      >
        {choices.filter((choice) => may.remove || choice.status !== 'Cancelled').map((choice) => <option key={choice.status} value={choice.status}>{choice.label}</option>)}
      </select>
      {sheet}
    </>
  );
}
