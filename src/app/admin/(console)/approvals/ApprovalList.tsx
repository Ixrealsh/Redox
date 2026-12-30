'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { CheckIcon } from '@/components/ui/Icons';
import { cedis } from '@/lib/activity';
import type { Approvals, WaitingPrice, WaitingProduct } from '@/lib/approvals';
import { orderHref } from '@/lib/order-steps';
import { swatchBackground } from '@/lib/product-display';
import { ActivityList } from '../../_ui/ActivityList';
import { call } from '../../_ui/call';
import { cx, LinkRow, Thumb, ui, when } from '../../_ui/kit';
import { useAsk } from '../../_ui/Sheet';
import { toast } from '../../_ui/toast';
import { DeclineSheet } from '../products/DeclineSheet';
import styles from './Approvals.module.css';

/** Everything that waits, each with its own yes and no. What is decided leaves the list at once. */
export function ApprovalList({ products, prices, chats, answers, sentBack, lately, now }: Approvals & { now: string }) {
  const router = useRouter();
  const { ask, sheet } = useAsk();
  const [busy, setBusy] = useState<string | null>(null);
  const [declining, setDeclining] = useState<WaitingProduct | null>(null);
  /** Decided here, and gone from the screen before the server has answered with a new list. */
  const [done, setDone] = useState<string[]>([]);
  const at = new Date(now);
  const left = <T,>(list: T[], key: (item: T) => string) => list.filter((item) => !done.includes(key(item)));
  const waiting = { products: left(products, (item) => item.id), prices: left(prices, (item) => `price-${item.orderId}`), answers: left(answers, (item) => `note-${item.id}`) };
  const total = waiting.products.length + waiting.prices.length + waiting.answers.length + chats.length;

  const decide = async (key: string, work: () => Promise<{ message?: string }>, said: string, more?: { label: string; run: () => void }) => {
    if (busy) return false;
    setBusy(key);
    try {
      await work();
      setDone((list) => [...list, key]);
      toast.ok(said, more);
      return true;
    } catch (error) {
      toast.bad(error);
      return false;
    } finally {
      setBusy(null);
      // Also after a no: someone else may have decided it a moment ago.
      router.refresh();
    }
  };
  const product = (id: string, body: Record<string, unknown>) => call(`/api/admin/products/${encodeURIComponent(id)}`, 'POST', body);
  const approve = (item: WaitingProduct) => decide(item.id, () => product(item.id, { action: 'approve' }), `${item.name} is in the shop now`, { label: 'See it', run: () => router.push(`/admin/products/${encodeURIComponent(item.id)}`) });
  const approveAll = async () => {
    setBusy('all');
    let count = 0;
    try {
      for (const item of waiting.products) {
        await product(item.id, { action: 'approve' });
        count += 1;
        setDone((list) => [...list, item.id]);
      }
      toast.ok(`All ${count} are in the shop now`);
    } catch (error) {
      toast.bad(count ? `${count} are in the shop. The next one did not work: ${(error as Error).message}` : error);
    } finally {
      setBusy(null);
      router.refresh();
    }
  };
  const book = (order: WaitingPrice) => ask({
    title: `Book it at ${cedis(order.price)}?`,
    body: <><p>The customer paid {cedis(order.paid)} for delivery and is not charged again.{order.price > order.paid && ` The shop pays the other ${cedis(order.price - order.paid)}.`}</p>{order.point && <p>The pickup point’s details may have changed too. Tell the customer.</p>}</>,
    yes: 'Book it',
    run: () => decide(`price-${order.orderId}`, () => call('/api/admin/orders', 'POST', { orderId: order.orderId, action: 'relayDispatch', acceptPrice: order.price }), `${order.number}: ${order.point ? 'pickup' : 'rider'} booked`)
  });

  return (
    <>
      {total === 0 && (
        <div className={cx(ui.panel, ui.empty, ui.mt, styles.clear)}>
          <CheckIcon size={26} />
          <p><b>Nothing waits for you</b></p>
          <p>New products from your team, and anything else that needs your OK, show up here.</p>
        </div>
      )}

      {waiting.products.length > 0 && (
        <section aria-labelledby="new-products" className={ui.mt2}>
          <div className={styles.head}>
            <h2 id="new-products">New products <span className={ui.count}>{waiting.products.length}</span></h2>
            {waiting.products.length > 1 && <button className={cx(ui.btn, ui.quiet, ui.small)} disabled={Boolean(busy)} onClick={() => ask({ title: `Approve all ${waiting.products.length}?`, body: <p>Customers can see and buy all of them right away.</p>, yes: 'Approve them all', run: approveAll })} type="button">{busy === 'all' ? 'One moment…' : `Approve all ${waiting.products.length}`}</button>}
          </div>
          <ul className={styles.cards}>
            {waiting.products.map((item, index) => <ProductCard at={at} busy={busy !== null} first={index === 0} item={item} key={item.id} mine={busy === item.id} onApprove={() => void approve(item)} onDecline={() => setDeclining(item)} />)}
          </ul>
        </section>
      )}

      {waiting.prices.length > 0 && (
        <section aria-labelledby="new-prices" className={ui.mt2}>
          <div className={styles.head}><h2 id="new-prices">Delivery prices that changed <span className={ui.count}>{waiting.prices.length}</span></h2></div>
          <ul className={cx(ui.panel, ui.rows)}>
            {waiting.prices.map((order) => (
              <li className={styles.line} key={order.orderId}>
                <div>
                  <p><b>{order.customer}</b> · {order.number}{order.area && ` · ${order.area}`}</p>
                  <p className={styles.soft}>Relay now charges <b>{cedis(order.price)}</b>. The customer paid {cedis(order.paid)}.</p>
                </div>
                <div className={styles.answers}>
                  <button className={cx(ui.btn, ui.main, ui.small)} disabled={Boolean(busy)} onClick={() => book(order)} type="button">{busy === `price-${order.orderId}` ? 'Booking…' : `Book at ${cedis(order.price)}`}</button>
                  <Link className={cx(ui.btn, ui.quiet, ui.small)} href={orderHref({ id: order.orderId, number: order.number })}>Open order</Link>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {chats.length > 0 && (
        <section aria-labelledby="bot-orders" className={ui.mt2}>
          <div className={styles.head}><h2 id="bot-orders">WhatsApp orders <span className={ui.count}>{chats.length}</span></h2></div>
          <div className={cx(ui.panel, ui.rows)}>{chats.map((item) => <LinkRow detail={`${item.who} · ${when(item.at, at)} · ${item.paid ? 'They say they paid. Check the money.' : 'Waits for your go-ahead'}`} href="/admin/chats" key={item.id} title={item.title} />)}</div>
        </section>
      )}

      {waiting.answers.length > 0 && (
        <section aria-labelledby="bot-answers" className={ui.mt2}>
          <div className={styles.head}><h2 id="bot-answers">Answers the bot learned <span className={ui.count}>{waiting.answers.length}</span></h2></div>
          <ul className={cx(ui.panel, ui.rows)}>
            {waiting.answers.map((note) => (
              <li className={styles.line} key={note.id}>
                <div><p><b>{note.topic}</b></p><p className={styles.soft}>{note.content}</p></div>
                <div className={styles.answers}>
                  <button className={cx(ui.btn, ui.main, ui.small)} disabled={Boolean(busy)} onClick={() => void decide(`note-${note.id}`, () => call('/api/admin/bot', 'POST', { action: 'note.save', ...note }), 'The bot uses this answer now')} type="button">It is right</button>
                  <button className={cx(ui.btn, ui.quiet, ui.small, ui.risky)} disabled={Boolean(busy)} onClick={() => void decide(`note-${note.id}`, () => call('/api/admin/bot', 'POST', { action: 'note.delete', id: note.id }), 'Thrown away')} type="button">Throw away</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {sentBack.length > 0 && (
        <section aria-labelledby="sent-back" className={ui.mt2}>
          <div className={styles.head}><h2 id="sent-back">Sent back, not fixed yet</h2></div>
          <ul className={cx(ui.panel, ui.rows)}>
            {sentBack.map((item) => (
              <li key={item.id}><Link className={ui.row} href={`/admin/products/${encodeURIComponent(item.id)}`}><Thumb src={item.photo} /><span className={ui.rowMain}><span className={ui.rowTitle}>{item.name}</span><span className={cx(ui.rowText, ui.rowWrap)}>Waits for {item.by}{item.reason && `: “${item.reason}”`}</span></span></Link></li>
            ))}
          </ul>
        </section>
      )}

      {lately.length > 0 && (
        <section aria-labelledby="decided" className={ui.mt2}>
          <div className={styles.head}><h2 id="decided">Decided lately</h2></div>
          <div className={ui.block}><ActivityList rows={lately} /></div>
        </section>
      )}

      {declining && <DeclineSheet name={declining.by} onClose={() => setDeclining(null)} onSend={async (reason) => { if (await decide(declining.id, () => product(declining.id, { action: 'decline', reason }), `Sent back to ${declining.by}`)) setDeclining(null); }} />}
      {sheet}
    </>
  );
}

function ProductCard({ item, at, busy, mine, first, onApprove, onDecline }: { item: WaitingProduct; at: Date; busy: boolean; mine: boolean; first: boolean; onApprove: () => void; onDecline: () => void }) {
  return (
    <li className={cx(ui.block, styles.card)} data-tour={first ? 'approval' : undefined}>
      <div className={styles.photos}>{item.photos.map((src, index) => <span key={src}><Image alt={index === 0 ? item.name : ''} fill sizes="(min-width: 640px) 150px, 38vw" src={src} /></span>)}</div>
      <div className={styles.words}>
        <div className={styles.name}><h3>{item.name}</h3><b>{cedis(item.price)}</b></div>
        <p className={styles.soft}>{item.kind} · Added by {item.by} · {when(item.at, at)}</p>
        {item.wholesale && <p className={styles.soft}>{cedis(item.wholesale.price)} each from {item.wholesale.from} pieces</p>}
        {item.about && <p className={styles.about}>{item.about}</p>}
        <ul className={styles.colours}>
          {item.colours.map((colour) => (
            <li key={colour.name}>
              <span className={ui.swatch} style={{ background: swatchBackground(colour.name, colour.hex) }} />
              <span><b>{colour.name}</b> {colour.sizes.map(({ size, stock }) => (stock === null ? size : `${size} (${stock})`)).join(', ')}</span>
            </li>
          ))}
        </ul>
        {item.asked?.reason && <p className={cx(ui.note, ui.noteWarn)}>It was sent back before: “{item.asked.reason}” Check that it is fixed.</p>}
      </div>
      <div className={styles.answers} data-tour={first ? 'approval-answer' : undefined}>
        <button aria-label={`Approve ${item.name}`} className={cx(ui.btn, ui.main)} disabled={busy} onClick={onApprove} type="button">{mine ? 'One moment…' : 'Approve and show it'}</button>
        <button aria-label={`Send ${item.name} back`} className={cx(ui.btn, ui.quiet)} disabled={busy} onClick={onDecline} type="button">Send back</button>
        <Link aria-label={`Open ${item.name}`} className={cx(ui.btn, ui.quiet)} href={`/admin/products/${encodeURIComponent(item.id)}`}>Open</Link>
      </div>
    </li>
  );
}
