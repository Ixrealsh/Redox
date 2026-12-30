'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDownIcon, XIcon } from '@/components/ui/Icons';
import { cedis } from '@/lib/activity';
import type { OrderDeskData } from '@/lib/admin-order-desk';
import type { OrderLine } from '@/lib/admin-orders-db';
import { stepChoices } from '@/lib/order-steps';
import type { OrderStatus } from '@/types/product';
import { call } from '../../_ui/call';
import { EditIcon, PrintIcon } from '../../_ui/icons';
import { cx, Status, Thumb, ui, when } from '../../_ui/kit';
import { StatusPicker } from '../../_ui/MoveOrders';
import { OrderActions, useOrderActions } from '../../_ui/OrderActions';
import { OrderDesk } from './[id]/OrderDesk';
import styles from './OrderList.module.css';

/** `edit`: any sale, or only those this person recorded. */
interface May { pack: boolean; print: boolean; remove: boolean; edit?: { all: boolean; by: string } | null }
interface Look { may: May; texts: boolean; me: string; now: string }

/**
 * Orders that open right where they are. Tick some, and the bar below moves
 * or prints them together. `short`: the small list on Home, without either.
 */
export function OrderList({ rows, open: first = null, short = false, ...look }: Look & { rows: OrderLine[]; /** One that is open from the start. */ open?: number | null; short?: boolean }) {
  const [open, setOpen] = useState<number[]>(first === null ? [] : [first]);
  const [ticked, setTicked] = useState<number[]>([]);
  const all = useRef<HTMLInputElement>(null);
  const choose = !short && look.may.pack;
  // Only what is on the screen can be chosen: a row that left the list is let go.
  const chosen = choose ? rows.filter((row) => ticked.includes(row.id)) : [];
  const toggle = (list: number[], id: number) => (list.includes(id) ? list.filter((entry) => entry !== id) : [...list, id]);
  useEffect(() => { if (all.current) all.current.indeterminate = chosen.length > 0 && chosen.length < rows.length; }, [chosen.length, rows.length]);

  return (
    <>
      <div className={cx(ui.panel, !short && ui.mt)}>
        {choose && (
          <label className={styles.all} data-tour="choose">
            <input checked={chosen.length === rows.length} onChange={() => setTicked(chosen.length === rows.length ? [] : rows.map((row) => row.id))} ref={all} type="checkbox" />
            {chosen.length ? `${chosen.length} of ${rows.length} chosen` : 'Choose all on this page'}
          </label>
        )}
        <ul className={cx(styles.list, short && styles.short)}>
          {rows.map((row) => (
            <Row
              {...look}
              key={row.id}
              onOpen={() => setOpen((list) => toggle(list, row.id))}
              onTick={choose ? () => setTicked((list) => toggle(list, row.id)) : undefined}
              open={open.includes(row.id)}
              row={row}
              short={short}
              ticked={chosen.includes(row)}
            />
          ))}
        </ul>
      </div>
      {choose && <Together may={look.may} onDone={(moved) => setTicked((list) => list.filter((id) => !moved.includes(id)))} onNone={() => setTicked([])} rows={chosen} texts={look.texts} />}
    </>
  );
}

function Row({ row, open, ticked, onOpen, onTick, short, may, texts, me, now }: Look & { row: OrderLine; open: boolean; ticked: boolean; onOpen: () => void; onTick?: () => void; short: boolean }) {
  const [again, setAgain] = useState(0);
  const reload = useCallback(() => setAgain((count) => count + 1), []);
  const at = new Date(now);
  const small = { fontSize: 13.5, color: 'var(--ink-3)' };
  // "Paid" is the normal case and needs no words; anything else about the money does.
  const money = row.money.label !== 'Paid' && row.money.label !== row.step.label && row.step.label !== 'Not paid yet' && row.step.label !== 'Payment failed';
  const body = `order-${row.id}`;
  const edits = !short && row.editable && may.edit && (may.edit.all || may.edit.by === row.by.id);
  return (
    <li className={cx(styles.item, open && styles.itemOpen, ticked && styles.itemTicked)}>
      <div className={styles.head} onClick={(event) => { if (!(event.target as Element).closest('button, a, input, select, label, dialog')) onOpen(); }}>
        {onTick && <label className={styles.tick}><input aria-label={`Choose ${row.number ?? row.customer}`} checked={ticked} onChange={onTick} type="checkbox" /></label>}
        <button aria-controls={open ? body : undefined} aria-expanded={open} className={styles.open} data-tour="order-row" onClick={onOpen} type="button">
          <ChevronDownIcon className={styles.arrow} size={15} />
          {!short && <Thumb src={row.photo} />}
          <span className={ui.rowMain}>
            <span className={ui.rowTitle}>{row.customer}{row.number && <span style={{ fontWeight: 450, color: 'var(--ink-2)' }}> · {row.number}</span>}</span>
            <span className={ui.rowText}>{row.what}{row.more > 0 && ` and ${row.more} more`}</span>
            {!short && <span className={cx(ui.rowMeta, styles.narrow)}><b>{cedis(row.total)}</b>{money && <Status {...row.money} />}</span>}
            {!short && <span className={ui.rowText} style={small}>{when(row.at, at)} · {row.by.kind === 'customer' ? 'Website' : row.by.kind === 'unknown' ? 'In person' : `By ${row.by.name}`}</span>}
            {row.packer && <span className={ui.rowText} style={small}>{row.packer === me ? 'You are packing this' : `${row.packer} is packing this`}</span>}
            {row.problem && <span className={ui.problem}>{row.problem}</span>}
            {row.textMissing && !short && <span className={cx(styles.unsent, row.textMissing === 'sent' && styles.unsentBad)}>{row.textMissing === 'sent' ? 'The customer was not texted' : 'SMS not sent'}</span>}
          </span>
          {!short && <span className={styles.wide}>{money && <Status {...row.money} />}</span>}
          {!short && <b className={cx(styles.wide, styles.total)}>{cedis(row.total)}</b>}
        </button>
        <div className={styles.tools}>
          {!short && <StatusPicker className={styles.step} may={may} onDone={reload} order={row.move} texts={texts} />}
          {row.quick && <OrderActions may={may} onDone={reload} order={row.quick} texts={texts} />}
          {edits && <Link aria-label={`Edit order ${row.number ?? row.customer}`} className={cx(ui.btn, ui.quiet, ui.small, ui.square)} href={`/admin/orders/new?edit=${row.id}`} title="Edit order"><EditIcon size={18} /></Link>}
        </div>
      </div>
      {open && <Details again={again} id={row.id} step={short} labelledby={body} onChanged={reload} onClose={onOpen} stamp={JSON.stringify([row.move, row.money, row.total, row.problem, row.textMissing, row.what])} />}
    </li>
  );
}

/** Everything about one order, asked for when it opens and again whenever its row changes. */
function Details({ id, labelledby, stamp, again, step, onChanged, onClose }: { id: number; labelledby: string; stamp: string; again: number; step: boolean; onChanged: () => void; onClose: () => void }) {
  const [desk, setDesk] = useState<OrderDeskData | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let on = true;
    call<OrderDeskData>(`/api/admin/orders?id=${id}`, 'GET').then(
      (data) => { if (on) { setDesk(data); setFailed(null); } },
      (error: Error) => { if (on) setFailed(error.message); }
    );
    return () => { on = false; };
  }, [id, stamp, again, tries]);
  return (
    <div className={styles.body} id={labelledby}>
      {desk ? <OrderDesk desk={desk} inList onChanged={onChanged} onGone={onClose} step={step} />
        : failed ? <div className={styles.failed} role="alert"><p>{failed}</p><button className={cx(ui.btn, ui.quiet, ui.small)} onClick={() => { setFailed(null); setTries(tries + 1); }} type="button">Try again</button></div>
        : <div aria-label="Opening the order" className={styles.loading} role="status"><i /><i /><i /></div>}
      <div className={styles.foot}>
        <button className={cx(ui.btn, ui.quiet)} onClick={onClose} type="button">Close</button>
        <Link className={ui.textLink} href={`/admin/orders/${id}`}>Open on its own page</Link>
      </div>
    </div>
  );
}

/** The bar for the ticked orders. It stays in sight until they are done or let go. */
function Together({ rows, may, texts, onDone, onNone }: { rows: OrderLine[]; may: May; texts: boolean; onDone: (moved: number[]) => void; onNone: () => void }) {
  const { move, print, busy, sheet } = useOrderActions(texts, undefined, onDone);
  const orders = rows.map((row) => row.move);
  const slips = rows.flatMap((row) => (row.quick && row.quick.status !== 'Cancelled' ? [row.quick] : []));
  const waiting = slips.filter((order) => order.next?.action === 'print').length;
  return (
    <>
      {rows.length > 0 && (
        <section aria-label="Chosen orders" className={cx(ui.saveBar, styles.together)} data-bar="" data-unsaved="">
          <div>
            <p role="status">{rows.length} chosen</p>
            <button aria-label="Choose none" className={cx(ui.icon, styles.none)} disabled={busy} onClick={onNone} type="button"><XIcon size={19} /></button>
            <button className={cx(ui.btn, ui.main, ui.small)} disabled={busy} onClick={() => move(orders, 'Shipped')} type="button">Mark sent</button>
            <select aria-label="Move the chosen orders to" className={cx(ui.chip, styles.moveTo)} disabled={busy} onChange={(event) => move(orders, event.target.value as OrderStatus)} value="">
              <option disabled hidden value="">Move to…</option>
              {stepChoices().filter((choice) => may.remove || choice.status !== 'Cancelled').map((choice) => <option key={choice.status} value={choice.status}>{choice.label}</option>)}
            </select>
            {slips.length > 0 && <button aria-label={`Print ${slips.length} slip${slips.length === 1 ? '' : 's'}`} className={cx(ui.btn, ui.quiet, ui.small, ui.square)} disabled={busy} onClick={() => void print(slips, false)} title={waiting ? 'Print the slips. The ones that wait move to Packing.' : 'Print the slips'} type="button"><PrintIcon size={18} /></button>}
          </div>
        </section>
      )}
      {sheet}
    </>
  );
}
