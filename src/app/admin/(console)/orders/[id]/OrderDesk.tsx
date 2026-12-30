'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { CopyIcon, WhatsappIcon } from '@/components/ui/Icons';
import { cedis, type ActivityRow } from '@/lib/activity';
import type { AdminOrder } from '@/lib/admin-orders-db';
import { AUTO_DELIVER_AFTER_HOURS, autoDeliveryDueAt } from '@/lib/auto-delivery';
import { describeDelivery, usesRelay } from '@/lib/delivery';
import { isPhonePayment } from '@/lib/in-person-payment';
import { isClearable, SINGLE_ORDER_CRITERIA } from '@/lib/order-cleanup-rules';
import { moneyOf, nextStep, paidWith, stepOf } from '@/lib/order-steps';
import { formatGhanaPhone, isValidGhanaPhone } from '@/lib/phone';
import { ORDER_STATUSES, type Order } from '@/types/product';
import { ActivityList } from '../../../_ui/ActivityList';
import { call } from '../../../_ui/call';
import { NoteIcon, PrintIcon } from '../../../_ui/icons';
import { Block, cx, Facts, Field, LinkRow, Status, Thumb, ui, when } from '../../../_ui/kit';
import { printSlips } from '../../../_ui/print';
import { Sheet, useAsk } from '../../../_ui/Sheet';
import { toast } from '../../../_ui/toast';
import { MomoRequest } from './MomoRequest';
import { RiderBlock } from './RiderBlock';

type May = { pack: boolean; money: boolean; remove: boolean; sell: boolean; edit: boolean };
type Contact = Pick<Order, 'customerName' | 'customerPhone' | 'customerEmail' | 'shippingAddress' | 'shippingCity'>;
const CHANNELS = [['cash', 'Cash'], ['mobile_money', 'MoMo'], ['bank_transfer', 'Bank']] as const;

/** One order, with everything about it and the one thing to do next on top. */
export function OrderDesk({ found, history, may, texts }: { found: AdminOrder; history: ActivityRow[]; may: May; texts: { confirmed: boolean; sent: boolean } }) {
  const router = useRouter();
  const { ask, sheet } = useAsk();
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState<'paid' | 'contact' | 'note' | 'status' | null>(null);
  const { order, by, earlier } = found;
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = window.setInterval(() => setNow(new Date()), 60_000); return () => window.clearInterval(timer); }, []);

  const step = stepOf(order);
  const money = moneyOf(order);
  const next = nextStep(order);
  const pickup = order.deliveryMethod === 'store-pickup';
  const relay = usesRelay(order.deliveryMethod) ? order.relay : undefined;
  const momo = isPhonePayment(order.paymentReference);
  const phone = formatGhanaPhone(order.customerPhone);
  const reachable = isValidGhanaPhone(phone);
  const closed = order.status === 'Cancelled' || order.status === 'Delivered';
  const due = autoDeliveryDueAt(order);

  const act = async (name: string, body: Record<string, unknown>, done?: string) => {
    if (busy) return false;
    setBusy(name);
    try {
      const result = await call<{ smsFailed?: boolean }>('/api/admin/orders', 'POST', { orderId: order.id, ...body });
      if (result.smsFailed) toast.bad(result.message ?? done); else toast.ok(done ?? result.message ?? 'Done');
      router.refresh();
      return true;
    } catch (error) {
      toast.bad(error);
      return false;
    } finally {
      setBusy('');
    }
  };
  /** Printing the slip starts the packing. */
  const printAndPack = async () => {
    if (busy) return;
    setBusy('next');
    try { toast.ok((await printSlips([order.id], true)).message); } catch (error) { toast.bad(error); } finally { setBusy(''); router.refresh(); }
  };
  const goOn = () => {
    if (!next) return;
    if (next.action === 'print') return void printAndPack();
    if (next.action === 'send' && order.paymentStatus !== 'paid' && order.paymentMethod !== 'COD') {
      return ask({ title: 'Send it without payment?', body: <p>This order is not paid yet. Only send it if you know the money is coming.</p>, yes: 'Send it anyway', run: () => act('next', { action: 'updateStatus', status: next.status, from: order.status }) });
    }
    void act('next', { action: 'updateStatus', status: next.status, from: order.status });
  };
  const nextHint = !next ? null
    : next.action === 'print' ? 'The order moves to Packing when you print.'
    : next.action === 'send' ? (order.shippedSmsSent ? null : order.deliveryMethod === 'relay-pickup' ? 'The pickup point texts the customer.' : texts.sent && reachable ? 'The customer gets a text.' : 'No text goes out.')
    : due && due > now ? `It marks itself ${pickup ? 'collected' : 'delivered'} ${when(due.toISOString(), now).replace('Today, ', 'today at ').replace(/^(\d)/, 'on $1')}.` : null;

  const askCancel = () => {
    const holds = order.stockReserved && !order.stockReleased;
    ask({
      title: `Cancel ${order.orderNumber ?? 'this order'}?`,
      body: <>{holds && <p>The pieces go back in stock.</p>}{order.paymentStatus === 'paid' && <p>It was paid: send the {cedis(order.amountPaid ?? order.price)} back yourself, then mark it as refunded.</p>}{found.riderActive && <p>The rider is cancelled too.</p>}<p>The customer is not told. Call them if they need to know.</p></>,
      yes: 'Cancel the order', no: 'Keep it', danger: true, run: () => act('cancel', { action: 'cancel' })
    });
  };
  const askRemove = () => ask({
    title: 'Remove this order?',
    body: <p>It leaves the list and the sales figures. Its stock is not changed. You can bring it back from Activity for 30 days.</p>,
    yes: 'Remove it', no: 'Keep it', danger: true,
    run: async () => {
      try {
        const { message } = await call(`/api/admin/orders?orderId=${order.id}`, 'DELETE');
        toast.ok(message ?? 'Removed');
        router.push('/admin/orders');
      } catch (error) { toast.bad(error); }
    }
  });
  const askClear = () => ask({ title: 'Clear this checkout?', body: <p>Paystack is asked once more first. If the money did arrive, the order is kept.</p>, yes: 'Clear it', danger: true, run: async () => { if (await act('clear', { action: 'clearUnconfirmed' })) router.push('/admin/orders?tab=unpaid'); } });
  const askUnpaid = () => ask({ title: 'Mark it as not paid?', body: <p>Do this only if it was marked paid by mistake. The pieces go back in stock.</p>, yes: 'Mark as not paid', danger: true, run: () => act('unpaid', { action: 'markUnpaid' }) });
  const askRefund = () => ask({ title: 'Mark it as refunded?', body: <p>This only writes it down. Send the {cedis(order.amountPaid ?? order.price)} back to the customer yourself, with MoMo or on Paystack.</p>, yes: 'Mark as refunded', run: () => act('refund', { action: 'markRefunded' }) });

  const text = ({ onClick, children, risky = false }: { onClick: () => void; children: string; risky?: boolean }) => <button className={cx(ui.btn, ui.quiet, risky && ui.risky)} disabled={Boolean(busy)} onClick={onClick} type="button">{children}</button>;
  const confirmable = !order.smsSent && texts.confirmed && reachable && Boolean(order.orderNumber) && (order.paymentStatus === 'paid' || (order.source === 'admin' && !momo));

  return (
    <>
      <div className={ui.two}>
        <div className={ui.stack}>
          <section aria-label="Next step" className={ui.block} data-tour="next">
            <div className={ui.buttons} style={{ gap: 14 }}><Status {...step} />{money.label !== step.label && <Status {...money} />}</div>
            {order.status === 'Cancelled' ? <p className={ui.mt}>This order was cancelled.</p>
              : next && may.pack ? (
                <div className={cx(ui.grid1, ui.mt)}>
                  <button className={cx(ui.btn, ui.main, ui.wide)} disabled={Boolean(busy)} onClick={goOn} type="button">{next.action === 'print' && <PrintIcon />}{busy === 'next' ? 'One moment…' : next.label}</button>
                  {nextHint && <p className={ui.help} style={{ textAlign: 'center' }}>{nextHint}</p>}
                </div>
              ) : order.status === 'Delivered' ? <p className={ui.mt} style={{ color: 'var(--ink-2)' }}>All done{order.autoDeliveredAt ? `. It marked itself delivered ${AUTO_DELIVER_AFTER_HOURS} hours after packing started` : ''}.</p>
              : !order.orderNumber ? <p className={ui.mt} style={{ color: 'var(--ink-2)' }}>{order.paymentStatus === 'unpaid' ? 'The customer started to pay. If the money arrives, this moves to “To pack” by itself.' : 'No money arrived, so there is nothing to pack.'}</p> : null}
            {!order.orderNumber && !closed && (
              <div className={cx(ui.grid1, ui.mt)}>
                {order.paymentMethod === 'PAYSTACK' && !momo && text({ onClick: () => void act('verify', { action: 'verifyPayment' }), children: busy === 'verify' ? 'Asking Paystack…' : 'Check payment' })}
              </div>
            )}
          </section>
          {may.pack && found.upNext && next?.action !== 'print' && (
            <div className={ui.panel}><LinkRow count={found.upNext.waiting} detail={`${found.upNext.number} · ${found.upNext.customer}`} hot href={`/admin/orders/${found.upNext.id}`} title="Next one to pack" /></div>
          )}

          <Block title={order.items.length === 1 ? 'What they bought' : `What they bought (${order.totalQuantity} items)`} action={may.edit && !momo && !closed && <Link className={cx(ui.btn, ui.quiet, ui.small)} href={`/admin/orders/new?edit=${order.id}`}>Edit</Link>}>
            <ul className={ui.rows}>
              {order.items.map((item, index) => (
                <li key={index} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '9px 0' }}>
                  <Thumb src={found.photos[`${item.productSlug}|${item.color}`] ?? null} />
                  <span className={ui.rowMain}>
                    <span style={{ display: 'block', fontWeight: 550 }}>{item.productName.trim()}</span>
                    <span className={ui.rowText}>{item.color} · Size {item.size}{item.quantity > 1 && <> · <b style={{ color: 'var(--ink)' }}>{item.quantity} pieces</b></>}</span>
                  </span>
                  <b style={{ fontWeight: 600 }}>{cedis(item.lineTotal)}</b>
                </li>
              ))}
            </ul>
            <Facts
              className={ui.factsLine}
              rows={[
                ...order.extras.map((extra): [string, string] => [extra.label, cedis(extra.amount)]),
                ['Delivery', order.deliveryFee ? cedis(order.deliveryFee) : null],
                ['Payment fee', order.serviceCharge > 0 ? cedis(order.serviceCharge) : null],
                ['Discount', order.discount > 0 ? `−${cedis(order.discount)}` : null],
                ['Total', <b key="total" style={{ fontSize: 17 }}>{cedis(order.price)}</b>]
              ]}
            />
          </Block>

          <Block title="Customer" action={may.pack && order.source !== 'admin' && !closed && order.status !== 'Shipped' && !found.riderActive && <button className={cx(ui.btn, ui.quiet, ui.small)} onClick={() => setOpen('contact')} type="button">Edit</button>}>
            <p style={{ fontWeight: 600 }}>{order.customerName || 'Walk-in customer'}</p>
            {reachable && (
              <div className={ui.buttons} style={{ marginTop: 10 }}>
                <a className={cx(ui.btn, ui.quiet, ui.small)} href={`tel:+${phone}`}>Call {order.customerPhone}</a>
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

          {relay && <RiderBlock act={act} ask={ask} busy={busy} mayBook={may.pack} order={order} />}
        </div>

        <div className={ui.stack}>
          <Block tour="payment" title="Payment" action={<Status {...money} />}>
            <Facts
              rows={[
                ['Paid', order.paymentStatus === 'paid' ? cedis(order.amountPaid ?? order.price) : null],
                ['Paid with', order.paymentStatus === 'paid' || order.paymentMethod === 'COD' ? paidWith(order) : null],
                ['When', order.paidAt ? when(order.paidAt, now) : null],
                ['Confirmed by', order.paymentStatus === 'paid' ? (found.paidBy ?? (order.paymentVerifiedBy === 'admin' ? 'Not recorded' : 'Paystack')) : null],
                ['Reference', order.paymentReference ? <button key="ref" onClick={() => navigator.clipboard?.writeText(order.paymentReference!).then(() => toast.ok('Copied'), () => undefined)} title="Copy" type="button" style={{ textAlign: 'right', overflowWrap: 'anywhere' }}>{order.paymentReference} <CopyIcon size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /></button> : null],
                ['Paystack said', order.paymentStatus !== 'paid' && order.gatewayResponse && !momo ? order.gatewayResponse : null],
                ['Note', order.paymentNote]
              ]}
            />
            <div className={cx(ui.grid1, ui.mt)}>
              {order.paymentStatus !== 'paid' && order.paymentStatus !== 'refunded' && order.status !== 'Cancelled' && may.money && !momo && <button className={cx(ui.btn, order.orderNumber ? ui.main : ui.quiet)} disabled={Boolean(busy)} onClick={() => setOpen('paid')} type="button">Mark as paid</button>}
              {order.source === 'admin' && !['paid', 'refunded'].includes(order.paymentStatus) && may.sell && order.status !== 'Cancelled' && <MomoRequest order={order} />}
              {order.paymentStatus === 'paid' && may.money && !momo && <div className={ui.buttons}>{text({ onClick: askRefund, children: 'Refunded' })}{text({ onClick: askUnpaid, children: 'Not paid after all' })}</div>}
            </div>
          </Block>

          <Block title="Order">
            <Facts rows={[
              ['Made by', by.name],
              ['When', when(order.createdAt, now)],
              ['Text to customer', order.orderNumber ? (order.smsSent ? 'Sent' : 'Not sent') : null]
            ]} />
            <div className={cx(ui.grid1, ui.mt)}>
              {confirmable && (may.pack || may.sell) && text({ onClick: () => void act('sms', { action: 'resendSms' }), children: busy === 'sms' ? 'Sending…' : 'Text the customer' })}
              <button className={cx(ui.btn, ui.quiet)} onClick={() => setOpen('note')} type="button"><NoteIcon />Leave a note for the team</button>
              {may.pack && order.orderNumber && text({ onClick: () => setOpen('status'), children: 'Move to another step' })}
              {may.remove && order.orderNumber && order.status !== 'Cancelled' && order.status !== 'Delivered' && text({ onClick: askCancel, children: 'Cancel order', risky: true })}
              {may.remove && !order.orderNumber && isClearable(order, SINGLE_ORDER_CRITERIA, now.getTime()) && text({ onClick: askClear, children: 'Clear this checkout', risky: true })}
              {may.remove && order.orderNumber && closed && !momo && text({ onClick: askRemove, children: 'Remove order', risky: true })}
            </div>
          </Block>

          <Block title="Who did what" tour="history"><ActivityList empty={by.kind === 'customer' ? 'Nobody on the team has touched this order yet.' : 'Nothing written down for this order.'} here rows={history} /></Block>
        </div>
      </div>

      {open === 'paid' && <PaidSheet onClose={() => setOpen(null)} onSave={(body) => act('paid', { action: 'markPaid', ...body })} order={order} textable={texts.confirmed && reachable && !order.smsSent} />}
      {open === 'contact' && <ContactSheet onClose={() => setOpen(null)} onSave={(contact) => act('contact', { action: 'editContact', ...contact })} order={order} phoneLocked={momo} />}
      {open === 'note' && <NoteSheet onClose={() => setOpen(null)} onSave={(note) => act('note', { action: 'note', note })} />}
      {open === 'status' && (
        <Sheet onClose={() => setOpen(null)} title="Move to another step">
          <div className={ui.choices}>
            {ORDER_STATUSES.filter((status) => !['Awaiting Payment', 'Payment Failed', 'Cancelled'].includes(status)).map((status) => {
              const { label } = stepOf({ ...order, status });
              return <button className={cx(ui.choice, order.status === status && ui.choiceOn)} disabled={Boolean(busy) || order.status === status} key={status} onClick={async () => { if (await act('status', { action: 'updateStatus', status })) setOpen(null); }} type="button"><span><b>{label}</b>{order.status === status ? <small>It is here now</small> : status === 'Shipped' && !order.shippedSmsSent && texts.sent && reachable && <small>The customer gets a text</small>}</span></button>;
            })}
          </div>
        </Sheet>
      )}
      {sheet}
    </>
  );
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
