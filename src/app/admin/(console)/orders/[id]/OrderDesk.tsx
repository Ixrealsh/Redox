'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CopyIcon, PhoneIcon, WhatsappIcon } from '@/components/ui/Icons';
import { cedis } from '@/lib/activity';
import type { OrderDeskData } from '@/lib/admin-order-desk';
import { AUTO_DELIVER_AFTER_HOURS, autoDeliveryDueAt } from '@/lib/auto-delivery';
import { describeDelivery, usesRelay } from '@/lib/delivery';
import { isPhonePayment } from '@/lib/in-person-payment';
import { isClearable, SINGLE_ORDER_CRITERIA } from '@/lib/order-cleanup-rules';
import { moneyOf, orderHref, paidWith } from '@/lib/order-steps';
import { formatGhanaPhone, isValidGhanaPhone } from '@/lib/phone';
import type { Order } from '@/types/product';
import { ActivityList } from '../../../_ui/ActivityList';
import { call } from '../../../_ui/call';
import { EditIcon, NoteIcon } from '../../../_ui/icons';
import { Block, cx, Facts, Field, LinkRow, Status, Thumb, ui, when } from '../../../_ui/kit';
import { StatusPicker, useMove } from '../../../_ui/MoveOrders';
import { OrderActions } from '../../../_ui/OrderActions';
import { Sheet, useAsk } from '../../../_ui/Sheet';
import { toast } from '../../../_ui/toast';
import { MomoRequest } from './MomoRequest';
import styles from './OrderDesk.module.css';
import { RiderBlock } from './RiderBlock';

type Contact = Pick<Order, 'customerName' | 'customerPhone' | 'customerEmail' | 'shippingAddress' | 'shippingCity'>;
const CHANNELS = [['cash', 'Cash'], ['mobile_money', 'MoMo'], ['bank_transfer', 'Bank']] as const;
/** In the list, the last few lines of the record are enough at first. */
const LAST_FEW = 5;

/**
 * One order, with everything about it side by side. The same on its own page and
 * inside the list, where the step and the next job are in the row above it.
 */
export function OrderDesk({ desk, inList = false, step = !inList, onChanged, onGone }: { desk: OrderDeskData; inList?: boolean; /** Its step is not in the row above, so it is shown here. */ step?: boolean; onChanged?: () => void; onGone?: () => void }) {
  const router = useRouter();
  const { ask, sheet } = useAsk();
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState<'paid' | 'contact' | 'phone' | 'note' | null>(null);
  const [whole, setWhole] = useState(!inList);
  const { found, history, may, texts, move, quick, fixed } = desk;
  const { order, by, earlier } = found;
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = window.setInterval(() => setNow(new Date()), 60_000); return () => window.clearInterval(timer); }, []);

  const changed = () => { onChanged?.(); router.refresh(); };
  const { move: moveTo, busy: moving, sheet: moves } = useMove({ texts: texts.sent, onDone: onChanged });
  const gone = (href: string) => { if (onGone) { onGone(); router.refresh(); } else router.push(href); };

  const money = moneyOf(order);
  const pickup = order.deliveryMethod === 'store-pickup';
  const relay = usesRelay(order.deliveryMethod) ? order.relay : undefined;
  const momo = isPhonePayment(order.paymentReference);
  const phone = formatGhanaPhone(order.customerPhone);
  const reachable = isValidGhanaPhone(phone);
  const closed = order.status === 'Cancelled' || order.status === 'Delivered';
  const due = autoDeliveryDueAt(order);
  const locked = Boolean(busy) || moving;

  const act = async (name: string, body: Record<string, unknown>, done?: string) => {
    if (busy) return false;
    setBusy(name);
    try {
      const result = await call<{ smsFailed?: boolean }>('/api/admin/orders', 'POST', { orderId: order.id, ...body });
      if (result.smsFailed) toast.bad(result.message ?? done); else toast.ok(done ?? result.message ?? 'Done');
      changed();
      return true;
    } catch (error) {
      toast.bad(error);
      return false;
    } finally {
      setBusy('');
    }
  };
  const askRemove = () => ask({
    title: 'Remove this order?',
    body: <p>It leaves the list and the sales figures. Its stock is not changed. You can bring it back from Activity for 30 days.</p>,
    yes: 'Remove it', no: 'Keep it', danger: true,
    run: async () => {
      try {
        const { message } = await call(`/api/admin/orders?orderId=${order.id}`, 'DELETE');
        toast.ok(message ?? 'Removed');
        gone('/admin/orders');
      } catch (error) { toast.bad(error); }
    }
  });
  const askClear = () => ask({ title: 'Clear this checkout?', body: <p>Paystack is asked once more first. If the money did arrive, the order is kept.</p>, yes: 'Clear it', danger: true, run: async () => { if (await act('clear', { action: 'clearUnconfirmed' })) gone('/admin/orders?tab=unpaid'); } });
  const askUnpaid = () => ask({ title: 'Mark it as not paid?', body: <p>Do this only if it was marked paid by mistake. The pieces go back in stock.</p>, yes: 'Mark as not paid', danger: true, run: () => act('unpaid', { action: 'markUnpaid' }) });
  const askRefund = () => ask({ title: 'Mark it as refunded?', body: <p>This only writes it down. Send the {cedis(order.amountPaid ?? order.price)} back to the customer yourself, with MoMo or on Paystack.</p>, yes: 'Mark as refunded', run: () => act('refund', { action: 'markRefunded' }) });

  const text = ({ onClick, children, risky = false, small = false }: { onClick: () => void; children: string; risky?: boolean; small?: boolean }) => <button className={cx(ui.btn, ui.quiet, risky && ui.risky, small && ui.small)} disabled={locked} onClick={onClick} type="button">{children}</button>;

  // ── The two texts a customer gets ──
  const writes = may.pack || may.sell;
  const confirmable = !order.smsSent && texts.confirmed && reachable && Boolean(order.orderNumber) && (order.paymentStatus === 'paid' || (order.source === 'admin' && !momo));
  const sendable = order.status === 'Shipped' && !order.shippedSmsSent && order.deliveryMethod !== 'relay-pickup' && texts.sent && reachable;
  const confirmedNote = order.smsSent ? 'Sent' : !reachable ? 'No Ghana phone number' : !texts.confirmed ? 'Off in Settings' : !order.orderNumber ? 'Goes out once it is paid' : 'Not sent';
  const sentNote = order.deliveryMethod === 'relay-pickup' ? 'The pickup point texts them' : order.shippedSmsSent ? 'Sent' : !reachable ? 'No Ghana phone number' : !texts.sent ? 'Off in Settings' : closed || order.status === 'Shipped' ? 'Not sent' : `Goes out when you mark it ${pickup ? 'ready' : 'sent'}`;

  /** What this order is waiting for, when the buttons alone don’t say it. */
  const waiting = order.status === 'Cancelled' ? 'This order was cancelled.'
    : !order.orderNumber ? (order.paymentStatus === 'unpaid' ? 'The customer started to pay. If the money arrives, this moves to “To pack” by itself.' : 'No money arrived, so there is nothing to pack.')
    : order.autoDeliveredAt ? `It marked itself delivered ${AUTO_DELIVER_AFTER_HOURS} hours after packing started.`
    : due && due > now ? `It marks itself ${pickup ? 'collected' : 'delivered'} ${when(due.toISOString(), now).replace('Today, ', 'today at ').replace(/^(\d)/, 'on $1')}.` : null;
  const owes = move.owes && ['Processing', 'Shipped', 'Delivered'].includes(order.status) && order.paymentStatus !== 'refunded';
  const checkable = !order.orderNumber && !closed && order.paymentMethod === 'PAYSTACK' && !momo;

  const contact = may.pack && order.source !== 'admin' && !closed && order.status !== 'Shipped' && !found.riderActive;
  const numbers = order.source === 'admin' && writes;

  return (
    <div className={styles.desk}>
      {step && (
        <section aria-label="Next step" className={cx(ui.block, styles.top)} data-tour="next">
          <StatusPicker className={styles.step} may={may} onDone={onChanged} order={move} texts={texts.sent} />
          {!inList && quick && <OrderActions may={{ pack: may.pack, print: writes }} onDone={onChanged} order={quick} texts={texts.sent} />}
        </section>
      )}
      {(may.edit || numbers || contact) && (
        <div className={styles.edits}>
          {may.edit && <Link className={cx(ui.btn, ui.quiet)} data-tour="edit-order" href={`/admin/orders/new?edit=${order.id}`}><EditIcon />Edit order</Link>}
          {numbers && <button className={cx(ui.btn, ui.quiet)} onClick={() => setOpen('phone')} type="button"><PhoneIcon size={19} />Edit phone / SMS</button>}
          {contact && <button className={cx(ui.btn, ui.quiet)} onClick={() => setOpen('contact')} type="button"><EditIcon />Edit customer</button>}
        </div>
      )}
      {owes && <p className={cx(ui.note, ui.noteBad)}>It is going out, but it is not paid.</p>}
      {(waiting || checkable) && (
        <div className={styles.waiting}>
          {waiting && <p>{waiting}</p>}
          {checkable && text({ onClick: () => void act('verify', { action: 'verifyPayment' }), children: busy === 'verify' ? 'Asking Paystack…' : 'Check payment', small: true })}
        </div>
      )}

      <div className={styles.columns}>
        <div className={styles.column}>
          <Block title={order.items.length === 1 ? 'What they bought' : `What they bought (${order.totalQuantity} items)`} hint={fixed}>
            <ul className={ui.rows}>
              {order.items.map((item, index) => (
                <li className={styles.item} key={index}>
                  <Thumb src={found.photos[`${item.productSlug}|${item.color}`] ?? null} />
                  <span className={ui.rowMain}>
                    <b>{item.productName.trim()}</b>
                    <span>{item.color} · Size {item.size}</span>
                    <span>{item.quantity > 1 ? <><b>{item.quantity} pieces</b> at {cedis(item.unitPrice)}</> : '1 piece'}</span>
                  </span>
                  <b>{cedis(item.lineTotal)}</b>
                </li>
              ))}
            </ul>
            <Facts
              className={ui.factsLine}
              rows={[
                ...order.extras.map((extra): [string, string] => [extra.label, cedis(extra.amount)]),
                ['Delivery', order.deliveryFee ? cedis(order.deliveryFee) : null],
                ['Payment fee', order.serviceCharge > 0 ? cedis(order.serviceCharge) : null],
                [order.offer ? `Discount: ${order.offer.name}` : 'Discount', order.discount > 0 ? `−${cedis(order.discount)}` : null],
                ['Total', <b key="total" style={{ fontSize: 17 }}>{cedis(order.price)}</b>]
              ]}
            />
          </Block>
          {relay && <RiderBlock act={act} ask={ask} busy={busy} mayBook={may.pack} order={order} />}
        </div>

        <div className={styles.column}>
          <Block title="Customer">
            <p className={styles.who}><b>{order.customerName || 'Walk-in customer'}</b>{reachable && <span>{order.customerPhone}</span>}</p>
            {reachable && (
              <div className={styles.reach}>
                <a aria-label={`Call ${order.customerPhone}`} className={cx(ui.btn, ui.quiet, ui.small)} href={`tel:+${phone}`}>Call</a>
                <a className={cx(ui.btn, ui.quiet, ui.small)} href={`https://wa.me/${phone}`} rel="noopener noreferrer" target="_blank"><WhatsappIcon color="#1fa855" size={18} />WhatsApp</a>
              </div>
            )}
            <Facts
              className={ui.factsLine}
              rows={[
                [pickup ? 'Collects from' : 'Deliver to', [order.shippingAddress, order.shippingCity].filter(Boolean).join(', ')],
                ['How', order.deliveryMethod && order.deliveryMethod !== 'none' ? describeDelivery(order.deliveryMethod, order.deliveryFee || 0, { urgent: order.relay?.urgent }).label : order.source === 'admin' ? 'Collected in person' : null],
                ['Phone', !reachable && order.customerPhone],
                ['Email', order.customerEmail],
                ['Bought before', earlier.count > 0 ? <Link className={ui.link} href={`/admin/orders?q=${encodeURIComponent(order.customerPhone)}`} key="before">{earlier.count} time{earlier.count === 1 ? '' : 's'}</Link> : null]
              ]}
            />
          </Block>

          <Block title="Texts to the customer">
            <ul className={ui.rows}>
              <Sms name="Order confirmed" note={confirmedNote} sent={order.smsSent === true}>{confirmable && writes && text({ onClick: () => void act('sms', { action: 'resendSms' }), children: busy === 'sms' ? 'Sending…' : 'Send', small: true })}</Sms>
              <Sms name={pickup ? 'Ready to collect' : 'On its way'} note={sentNote} sent={order.shippedSmsSent === true}>{sendable && may.pack && text({ onClick: () => void act('sms-sent', { action: 'updateStatus', status: 'Shipped' }), children: busy === 'sms-sent' ? 'Sending…' : 'Send', small: true })}</Sms>
            </ul>
          </Block>
        </div>

        <div className={styles.column}>
          <Block tour="payment" title="Payment" action={<Status {...money} />}>
            <Facts
              rows={[
                ['Paid', order.paymentStatus === 'paid' ? cedis(order.amountPaid ?? order.price) : null],
                ['Paid too much', order.paymentStatus === 'paid' && (order.amountPaid ?? 0) - order.price >= 0.01 ? <b key="over">{cedis(order.amountPaid! - order.price)}</b> : null],
                ['Paid with', order.paymentStatus === 'paid' || order.paymentMethod === 'COD' ? paidWith(order) : null],
                ['When', order.paidAt ? when(order.paidAt, now) : null],
                ['Confirmed by', order.paymentStatus === 'paid' ? (found.paidBy ?? (order.paymentVerifiedBy === 'admin' ? 'Not recorded' : 'Paystack')) : null],
                ['Reference', order.paymentReference ? <button key="ref" onClick={() => navigator.clipboard?.writeText(order.paymentReference!).then(() => toast.ok('Copied'), () => undefined)} title="Copy" type="button" style={{ textAlign: 'right', overflowWrap: 'anywhere' }}>{order.paymentReference} <CopyIcon size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /></button> : null],
                ['Paystack said', order.paymentStatus !== 'paid' && order.gatewayResponse && !momo ? order.gatewayResponse : null],
                ['Note', order.paymentNote]
              ]}
            />
            <div className={cx(ui.grid1, styles.jobs)}>
              {order.paymentStatus !== 'paid' && order.paymentStatus !== 'refunded' && order.status !== 'Cancelled' && may.money && !momo && <button className={cx(ui.btn, order.orderNumber ? ui.main : ui.quiet)} disabled={locked} onClick={() => setOpen('paid')} type="button">Mark as paid</button>}
              {order.source === 'admin' && !['paid', 'refunded'].includes(order.paymentStatus) && may.sell && order.status !== 'Cancelled' && <MomoRequest onChanged={changed} order={order} />}
              {order.paymentStatus === 'paid' && may.money && !momo && <div className={ui.buttons}>{text({ onClick: askRefund, children: 'Refunded', small: true })}{text({ onClick: askUnpaid, children: 'Not paid after all', small: true })}</div>}
            </div>
          </Block>

          <Block title="Order">
            <Facts rows={[
              ['Number', order.orderNumber ?? 'None yet'],
              ['Made by', by.name],
              ['When', when(order.createdAt, now)]
            ]} />
            <div className={cx(ui.buttons, styles.jobs)}>
              <button className={cx(ui.btn, ui.quiet, ui.small)} onClick={() => setOpen('note')} type="button"><NoteIcon size={18} />Leave a note</button>
              {may.remove && order.orderNumber && !closed && text({ onClick: () => moveTo([move], 'Cancelled'), children: 'Cancel order', risky: true, small: true })}
              {may.remove && !order.orderNumber && isClearable(order, SINGLE_ORDER_CRITERIA, now.getTime()) && text({ onClick: askClear, children: 'Clear this checkout', risky: true, small: true })}
              {may.remove && order.orderNumber && closed && !momo && text({ onClick: askRemove, children: 'Remove order', risky: true, small: true })}
            </div>
          </Block>
        </div>
      </div>

      <Block title="Who did what" tour="history">
        <ActivityList empty={by.kind === 'customer' ? 'Nobody on the team has touched this order yet.' : 'Nothing written down for this order.'} here rows={whole ? history : history.slice(0, LAST_FEW)} />
        {!whole && history.length > LAST_FEW && <button className={cx(ui.btn, ui.quiet, ui.small, ui.mt)} onClick={() => setWhole(true)} type="button">Show all {history.length}</button>}
      </Block>
      {!inList && may.pack && found.upNext && quick?.next?.action !== 'print' && <div className={ui.panel}><LinkRow count={found.upNext.waiting} detail={`${found.upNext.number} · ${found.upNext.customer}`} hot href={orderHref(found.upNext)} title="Next one to pack" /></div>}

      {open === 'paid' && <PaidSheet onClose={() => setOpen(null)} onSave={(body) => act('paid', { action: 'markPaid', ...body })} order={order} textable={texts.confirmed && reachable && !order.smsSent} />}
      {open === 'contact' && <ContactSheet onClose={() => setOpen(null)} onSave={(contact) => act('contact', { action: 'editContact', ...contact })} order={order} phoneLocked={momo} />}
      {open === 'phone' && <PhoneSheet onClose={() => setOpen(null)} onSave={(body) => act('phone', { action: 'updateSms', ...body })} order={order} phoneLocked={momo} texts={texts.confirmed && (!momo || order.paymentStatus === 'paid')} />}
      {open === 'note' && <NoteSheet onClose={() => setOpen(null)} onSave={(note) => act('note', { action: 'note', note })} />}
      {sheet}
      {moves}
    </div>
  );
}

function Sms({ name, note, sent, children }: { name: string; note: string; sent: boolean; children: ReactNode }) {
  return <li className={styles.sms}><span><b>{name}</b><Status className={styles.smsNote} label={note} tone={sent ? 'good' : note === 'Not sent' ? 'todo' : 'off'} /></span>{children}</li>;
}

function useSaving(onSave: () => Promise<boolean>, onClose: () => void) {
  const [saving, setSaving] = useState(false);
  return { saving, save: async () => { setSaving(true); if (await onSave()) onClose(); else setSaving(false); } };
}

function PaidSheet({ order, textable, onSave, onClose }: { order: Order; textable: boolean; onSave: (body: Record<string, unknown>) => Promise<boolean>; onClose: () => void }) {
  const [channel, setChannel] = useState<string>('mobile_money');
  const [amount, setAmount] = useState(String(order.price));
  const [note, setNote] = useState('');
  const [notify, setNotify] = useState(false);
  const { saving, save } = useSaving(() => onSave({ channel, amountPaid: Number(amount), note, notifyCustomer: notify }), onClose);
  return (
    <Sheet footer={<button className={cx(ui.btn, ui.main)} disabled={saving || !(Number(amount) > 0)} onClick={save} type="button">{saving ? 'Saving…' : 'It is paid'}</button>} onClose={onClose} title="Mark as paid">
      <div className={ui.form}>
        <p style={{ color: 'var(--ink-2)' }}>Only when you have the money.{!order.orderNumber && ' The order gets its number now.'}</p>
        <div className={ui.field}><p className={ui.label}>How did they pay?</p><div className={ui.segments}>{CHANNELS.map(([key, label]) => <button aria-pressed={channel === key} className={cx(ui.segment, channel === key && ui.segmentOn)} key={key} onClick={() => setChannel(key)} type="button">{label}</button>)}</div></div>
        <Field id="amount" label="How much? (GH₵)"><input className={ui.input} id="amount" inputMode="decimal" onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ''))} value={amount} /></Field>
        <Field id="paid-note" label="Note (if you need one)"><input className={ui.input} id="paid-note" maxLength={300} onChange={(event) => setNote(event.target.value)} placeholder="MoMo from 024…" value={note} /></Field>
        {textable && <button aria-checked={notify} className={ui.switchRow} onClick={() => setNotify(!notify)} role="switch" type="button"><span className={ui.switchText}><b>Text the customer</b><small>“Order confirmed”. Costs one or two texts.</small></span><span aria-hidden="true" className={ui.switch} /></button>}
      </div>
    </Sheet>
  );
}

function ContactSheet({ order, phoneLocked, onSave, onClose }: { order: Order; phoneLocked: boolean; onSave: (contact: Contact) => Promise<boolean>; onClose: () => void }) {
  const [contact, setContact] = useState<Contact>({ customerName: order.customerName, customerPhone: order.customerPhone, customerEmail: order.customerEmail, shippingAddress: order.shippingAddress, shippingCity: order.shippingCity });
  const { saving, save } = useSaving(() => onSave(contact), onClose);
  const line = (key: keyof Contact, label: string, extra: Record<string, unknown> = {}) => <Field id={key} label={label}><input className={ui.input} id={key} onChange={(event) => setContact((current) => ({ ...current, [key]: event.target.value }))} value={contact[key]} {...extra} /></Field>;
  return (
    <Sheet footer={<button className={cx(ui.btn, ui.main)} disabled={saving} onClick={save} type="button">{saving ? 'Saving…' : 'Save'}</button>} onClose={onClose} title="Customer">
      <div className={ui.form}>
        {line('customerName', 'Name', { maxLength: 255 })}
        {line('customerPhone', 'Phone', { inputMode: 'tel', type: 'tel', disabled: phoneLocked })}
        {line('customerEmail', 'Email', { inputMode: 'email', type: 'email' })}
        {line('shippingAddress', 'Address or landmark', { maxLength: 500 })}
        {line('shippingCity', 'Area', { maxLength: 255 })}
        <p className={ui.help}>The delivery price stays what the customer paid.</p>
      </div>
    </Sheet>
  );
}

/** For sales the team wrote down: put the number right, and send the text if it should go. */
function PhoneSheet({ order, phoneLocked, texts, onSave, onClose }: { order: Order; phoneLocked: boolean; texts: boolean; onSave: (body: { customerPhone: string; sendSms: boolean }) => Promise<boolean>; onClose: () => void }) {
  const [phone, setPhone] = useState(order.customerPhone);
  const [send, setSend] = useState(false);
  const good = isValidGhanaPhone(formatGhanaPhone(phone));
  const same = phone.trim() === order.customerPhone;
  const { saving, save } = useSaving(() => onSave({ customerPhone: phone.trim(), sendSms: send && texts }), onClose);
  return (
    <Sheet footer={<button className={cx(ui.btn, ui.main)} disabled={saving || !good || (same && !send)} onClick={save} type="button">{saving ? 'Saving…' : send && texts ? 'Save and send the text' : 'Save the number'}</button>} onClose={onClose} title="Phone and SMS">
      <div className={ui.form}>
        <Field help={phoneLocked ? 'The MoMo request went to this number, so it stays.' : 'A Ghana number, like 024 123 4567.'} id="sms-phone" label="Phone" wrong={phone.trim() && !good ? 'That is not a Ghana phone number.' : null}><input className={ui.input} disabled={phoneLocked} id="sms-phone" inputMode="tel" maxLength={20} onChange={(event) => setPhone(event.target.value)} type="tel" value={phone} /></Field>
        {texts
          ? <button aria-checked={send} className={ui.switchRow} onClick={() => setSend(!send)} role="switch" type="button"><span className={ui.switchText}><b>Send “Order confirmed” now</b><small>{order.smsSent && same ? 'They already got it once. ' : ''}Costs one or two texts.</small></span><span aria-hidden="true" className={ui.switch} /></button>
          : <p className={ui.help}>{phoneLocked && order.paymentStatus !== 'paid' ? 'The text can go out once it is paid.' : '“Order confirmed” texts are off in Settings.'}</p>}
      </div>
    </Sheet>
  );
}

function NoteSheet({ onSave, onClose }: { onSave: (note: string) => Promise<boolean>; onClose: () => void }) {
  const [note, setNote] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const { saving, save } = useSaving(() => onSave(note), onClose);
  return (
    <Sheet footer={<button className={cx(ui.btn, ui.main)} disabled={saving || !note.trim()} onClick={save} type="button">{saving ? 'Saving…' : 'Save note'}</button>} onClose={onClose} title="Note for the team">
      <Field help="Customers never see this." id="note" label="What should they know?"><textarea className={ui.input} id="note" maxLength={500} onChange={(event) => setNote(event.target.value)} ref={box} value={note} /></Field>
    </Sheet>
  );
}
