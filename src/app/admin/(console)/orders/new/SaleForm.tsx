'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckIcon, MinusIcon, MobilePayIcon, PlusIcon, ReceiptIcon, SearchIcon, TrashIcon } from '@/components/ui/Icons';
import { cedis } from '@/lib/activity';
import { describeDelivery, GHANA_REGIONS } from '@/lib/delivery';
import { getVariantStockLabel, getVariantStockLimit, isProductVisible, isVariantInStock } from '@/lib/inventory';
import { applyRule, nudgeWords, type DiscountRule } from '@/lib/discounts';
import { resolveDiscount, sumOrderExtras } from '@/lib/order-schema';
import { orderHref } from '@/lib/order-steps';
import { formatGhanaPhone, isValidGhanaPhone } from '@/lib/phone';
import { colorImage, coverImage, productKind, sizeRank, swatchBackground } from '@/lib/product-display';
import { editedUnitPrice, soldAt } from '@/lib/order-edit';
import { isWholesaleApplied, quantityByProduct } from '@/lib/wholesale';
import type { Order, Product, Variant } from '@/types/product';
import { OrderDeliveryPicker, useOrderDelivery } from '../../../OrderDeliveryPicker';
import { call } from '../../../_ui/call';
import { PrintIcon } from '../../../_ui/icons';
import { cx, Facts, Field, PageTop, Thumb, ui } from '../../../_ui/kit';
import { printSlips } from '../../../_ui/print';
import { Sheet, useAsk } from '../../../_ui/Sheet';
import { toast } from '../../../_ui/toast';
import { offerTour } from '../../../_ui/Tour';
import styles from './Sale.module.css';

/**
 * Records a sale the team takes itself.
 *
 * Made for someone standing with a customer: tap a photo, tap a size, take the
 * money. The totals here are for the eye only: the server prices every line
 * from the catalogue again, and both sides share the same discount and bulk rules.
 */

const MAX_LINES = 50;
const MAX_QUANTITY = 99;
const MAX_EXTRAS = 20;
const EXTRA_IDEAS = ['Printing', 'Customisation', 'Embroidery'];
const NETWORKS = [['mtn', 'MTN'], ['vod', 'Telecel'], ['atl', 'AT Money']] as const;
const PAY = [
  { id: 'paid', label: 'Paid already', hint: 'You have the money', Icon: CheckIcon },
  { id: 'request', label: 'Ask for MoMo', hint: 'A request goes to their phone', Icon: MobilePayIcon },
  { id: 'later', label: 'Pays later', hint: 'Saved as not paid', Icon: ReceiptIcon }
] as const;
type Pay = (typeof PAY)[number]['id'];

interface Line { key: string; product?: Product; slug: string; name: string; color: string; size: string; unitPrice: number; quantity: number; limit: number; override: boolean }
interface Extra { id: string; label: string; amount: string }
interface Made { order: Order; duplicate?: boolean; smsSent: boolean; smsReason?: string; paymentMessage?: string }

const round = (value: number) => Math.round(value * 100) / 100;
const keyOf = (slug: string, color: string, size: string) => `${slug}::${color}::${size}`;
/** Survives a retry, so pressing twice on a slow connection never makes two orders. */
const newId = () => (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `man-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
const pieces = (count: number) => `${count} item${count === 1 ? '' : 's'}`;

/** A running discount the seller may give. */
export interface SaleOffer { id: number; name: string; code: string | null; rule: DiscountRule; needsPhone: boolean }

export function SaleForm({ products, order, texts, offers }: { products: Product[]; order?: Order; texts: boolean; offers: SaleOffer[] }) {
  const router = useRouter();
  const { ask, sheet } = useAsk();
  const [requestId, setRequestId] = useState(newId);
  /** Pieces this order already holds are his to keep, even when the shelf says zero. */
  const held = (key: string) => (order?.stockReserved && !order.stockReleased ? order.items.find((item) => keyOf(item.productSlug, item.color, item.size) === key)?.quantity ?? 0 : 0);

  const [lines, setLines] = useState<Line[]>(() => (order?.items ?? []).map((item) => {
    const product = products.find((candidate) => candidate.slug === item.productSlug);
    const variant = product?.variants.find((candidate) => candidate.color === item.color && candidate.size === item.size);
    const key = keyOf(item.productSlug, item.color, item.size);
    return { key, product, slug: item.productSlug, name: item.productName, color: item.color, size: item.size, unitPrice: product?.price ?? item.unitPrice, quantity: item.quantity, limit: variant ? getVariantStockLimit(variant) + held(key) : item.quantity, override: false };
  }));
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<{ product: Product; colour?: string } | null>(null);
  const [customer, setCustomer] = useState({
    name: order?.customerName === 'Walk-in customer' ? '' : order?.customerName ?? '', phone: order?.customerPhone ?? '', email: order?.customerEmail ?? '',
    address: order?.shippingAddress ?? '', city: order?.shippingCity ?? ''
  });
  const [extras, setExtras] = useState<Extra[]>(() => (order?.extras ?? []).map((extra) => ({ id: newId(), label: extra.label, amount: String(extra.amount) })));
  const [discountType, setDiscountType] = useState<'amount' | 'percent'>('amount');
  const [discount, setDiscount] = useState(order?.discount ? String(order.discount) : '');
  const [offerId, setOfferId] = useState<number | null>(null);
  const [note, setNote] = useState(order?.paymentNote ?? '');
  const [pay, setPay] = useState<Pay | null>(order ? (order.paymentStatus === 'paid' ? 'paid' : 'later') : null);
  const [method, setMethod] = useState<'CASH' | 'MOMO' | 'BANK'>('CASH');
  const [network, setNetwork] = useState<'mtn' | 'vod' | 'atl'>('mtn');
  const [agreedTo, setAgreedTo] = useState('');
  const [textThem, setTextThem] = useState(false);
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [made, setMade] = useState<Made | null>(null);
  const once = useRef(false);
  const delivery = useOrderDelivery(customer.name.trim(), customer.phone.trim());

  useEffect(() => { window.scrollTo({ top: 0 }); }, [step, made]);
  useEffect(() => { if (step === 2 && !order) offerTour('sale-pay'); }, [step, order]);

  // ── Items ───────────────────────────────────────────────────
  const found = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return products.filter((product) => {
      const text = `${product.name} ${product.category} ${product.colors.join(' ')} ${product.variants.map((variant) => variant.sku).join(' ')}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [products, search]);
  const inBasket = (slug: string) => lines.filter((line) => line.slug === slug).reduce((sum, line) => sum + line.quantity, 0);

  const setQuantity = (key: string, quantity: number, override = false) => setLines((current) => quantity < 1
    ? current.filter((line) => line.key !== key)
    : current.map((line) => (line.key === key ? { ...line, quantity, override: line.override || override } : line)));

  /** Selling what the shop says it does not have is allowed, but never by accident. */
  const orAsk = (needed: boolean, why: string, go: () => void) => (needed ? ask({ title: 'Sell it anyway?', body: <p>{why} If it is really in your hands, go on. The stock stays at zero.</p>, yes: 'Sell it', run: go }) : go());

  const add = (product: Product, variant: Variant) => {
    const key = keyOf(product.slug, variant.color, variant.size);
    const line = lines.find((entry) => entry.key === key);
    const quantity = (line?.quantity ?? 0) + 1;
    if (quantity > MAX_QUANTITY) return toast.bad(`At most ${MAX_QUANTITY} of one size.`);
    if (!line && lines.length >= MAX_LINES) return toast.bad(`At most ${MAX_LINES} different items in one order.`);
    const limit = getVariantStockLimit(variant) + held(key);
    const hidden = !isProductVisible(product);
    const over = hidden || quantity > limit || (!isVariantInStock(variant) && !line);
    const why = hidden ? 'This product is hidden from the shop.' : limit > 0 ? `Only ${limit} left of ${variant.color} ${variant.size}.` : `${variant.color} ${variant.size} is marked sold out.`;
    orAsk(over && !line?.override, why, () => (line
      ? setQuantity(key, quantity, over)
      : setLines((current) => [...current, { key, product, slug: product.slug, name: product.name.trim(), color: variant.color, size: variant.size, unitPrice: product.price, quantity: 1, limit, override: over }])));
  };
  const more = (line: Line) => {
    if (line.quantity >= MAX_QUANTITY) return toast.bad(`At most ${MAX_QUANTITY} of one size.`);
    const over = line.quantity + 1 > line.limit;
    orAsk(over && !line.override, line.limit > 0 ? `Only ${line.limit} left of ${line.color} ${line.size}.` : `${line.color} ${line.size} is marked sold out.`, () => setQuantity(line.key, line.quantity + 1, over));
  };

  // ── Money ───────────────────────────────────────────────────
  const counts = quantityByProduct(lines.map((line) => ({ productSlug: line.slug, quantity: line.quantity })));
  const sold = soldAt(order?.items ?? []);
  const priced = lines.map((line) => {
    const item = { price: line.unitPrice, wholesale: line.product?.wholesale };
    const pieces = counts.get(line.slug) ?? 0;
    const price = editedUnitPrice(item, pieces, sold.get(line.slug));
    return { ...line, price, about: isWholesaleApplied(item, pieces) ? ' bulk price' : price !== line.unitPrice ? ', the price it was sold at' : '' };
  });
  const subtotal = round(priced.reduce((sum, line) => sum + line.price * line.quantity, 0));
  const goodExtras = extras.map((extra) => ({ label: extra.label.trim(), amount: round(Number(extra.amount)) })).filter((extra) => extra.label && Number.isFinite(extra.amount) && extra.amount > 0);
  const halfExtras = extras.filter((extra) => extra.label.trim() || extra.amount.trim()).length - goodExtras.length;
  const fee = order ? order.deliveryFee ?? 0 : delivery.fee;
  const bill = round(subtotal + sumOrderExtras(goodExtras) + fee);
  const tried = order ? [] : offers.map((offer) => ({ ...offer, applied: applyRule(offer.rule, priced.map((line) => ({ slug: line.slug, kind: line.product ? productKind(line.product) : 'other', price: line.unitPrice, unitPrice: line.price, quantity: line.quantity })), fee) }));
  const given = tried.find((offer) => offer.id === offerId);
  /** One that would come off by itself in the shop: the seller is told, so nobody pays more in person. */
  const due = !given && !discount.trim() ? tried.filter((offer) => !offer.code && !offer.needsPhone && offer.applied.off > 0).sort((a, b) => b.applied.off - a.applied.off)[0] : undefined;
  const off = given ? given.applied.off : resolveDiscount(bill, discountType, Number(discount) || 0);
  const total = round(bill - off);
  const count = lines.reduce((sum, line) => sum + line.quantity, 0);

  // ── Changing an order: what is different, and what it does to the money ──
  const form = JSON.stringify([lines.map((line) => [line.key, line.quantity]), Object.values(customer).map((value) => value.trim()), extras.map((extra) => [extra.label.trim(), extra.amount.trim()]), discount.trim() && [discountType, Number(discount)], note.trim()]);
  const [asItWas] = useState(form);
  const changed = Boolean(order) && form !== asItWas;
  const received = order?.paymentStatus === 'paid' ? order.amountPaid ?? order.price : null;
  const difference = received === null ? 0 : round(total - received);

  // ── What is still missing ───────────────────────────────────
  const msisdn = formatGhanaPhone(customer.phone);
  const phoneOk = isValidGhanaPhone(msisdn);
  const delivers = !order && delivery.form.mode !== 'pickup';
  /** Someone who bought before: their name is offered, never typed in by itself. */
  const [known, setKnown] = useState<{ phone: string; name: string; email: string; orders: number } | null>(null);
  const lookUp = !order && phoneOk ? msisdn : '';
  useEffect(() => {
    if (!lookUp) return;
    let live = true;
    const timer = window.setTimeout(() => void call<{ customer: { name: string; email: string; orders: number } | null }>('/api/admin/customers', 'POST', { phone: lookUp })
      .then(({ customer: found }) => { if (live) setKnown(found && { ...found, phone: lookUp }); }, () => undefined), 300);
    return () => { live = false; window.clearTimeout(timer); };
  }, [lookUp]);
  const met = known && known.phone === lookUp ? known : null;
  const agreement = JSON.stringify([total, msisdn, network]);
  const problems = [
    !lines.length ? 'Tap a product to start' : halfExtras ? 'Finish the extra charge, or take it off' : given && !given.applied.off ? 'This basket does not get that discount yet' : discount.trim() && !(Number(discount) >= 0) ? 'Check the discount' : '',
    customer.phone.trim() && !phoneOk && customer.phone.trim() !== order?.customerPhone ? 'Check the phone number' : given?.needsPhone && !phoneOk ? 'That discount needs their phone number' : customer.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email.trim()) ? 'Check the email' : order ? '' : delivery.problem,
    order ? '' : !pay ? 'Choose how they pay' : pay !== 'request' ? '' : total <= 0 ? 'There is nothing to pay' : !phoneOk ? 'Type their MoMo number' : agreedTo !== agreement ? 'Tick that they agreed' : ''
  ];
  // An order can be saved from every step, so there all of it has to be right.
  const problem = problems[0] || ((step >= 1 || changed) && problems[1]) || (step === 2 && problems[2]) || '';
  const steps = ['Items', 'Customer', order ? 'Check' : 'Payment'];
  const go = (to: number) => { if (to <= step || !problem) setStep(to); };

  const save = async () => {
    if (problem || once.current) return;
    const extra = Math.max(0, difference);
    const send = async () => {
      once.current = true;
      setSaving(true);
      try {
        const result = await call<Made & { order: Order }>(order ? '/api/admin/orders' : '/api/admin/orders/create', 'POST', {
          ...(order ? { action: 'editOrder', orderId: order.id, ...(extra > 0 ? { confirmAdditionalPaid: true } : {}) } : {}),
          customerName: customer.name.trim(), customerPhone: customer.phone.trim(), customerEmail: customer.email.trim(), shippingAddress: customer.address.trim(), shippingCity: customer.city.trim(),
          ...(order ? {} : delivery.payload),
          items: lines.map((line) => ({ productSlug: line.slug, color: line.color, size: line.size, quantity: line.quantity })),
          paidNow: pay === 'paid', paymentMethod: pay === 'request' ? 'MOMO' : pay === 'paid' ? method : 'COD',
          ...(pay === 'request' ? { phonePayment: { provider: network, expectedTotal: total, customerConsented: true } } : {}),
          extras: goodExtras, ...(given ? { offerId: given.id, expectedDiscount: off } : { discountType, discountValue: discount.trim() ? Number(discount) : undefined }), allowOutOfStock: lines.some((line) => line.override),
          note: note.trim(), clientRequestId: requestId, sendSmsNow: textThem && texts && phoneOk
        });
        if (order) {
          toast.ok(difference < 0 ? `Saved. Give ${cedis(-difference)} back.` : 'Saved');
          router.push(orderHref({ id: order.id, number: order.orderNumber }));
          router.refresh();
        } else { toast.clear(); setMade(result); }
      } catch (error) {
        const { code, stillOn } = (error as { data?: { code?: string; deliveryFee?: number; stillOn?: boolean } }).data ?? {};
        if (code) delivery.handleServerError((error as any).data);
        // The delivery price moved: show the new one before anyone pays the old.
        if (code === 'delivery_price_changed' || code === 'relay_unavailable') { setAgreedTo(''); setStep(1); }
        if (code === 'discount_changed') { if (!stillOn) setOfferId(null); setAgreedTo(''); router.refresh(); }
        toast.bad(error);
      } finally {
        once.current = false;
        setSaving(false);
      }
    };
    if (extra > 0) return ask({ title: `Did you get the extra ${cedis(extra)}?`, body: <p>This order was already paid. Save it only when the rest of the money is in.</p>, yes: 'Yes, I have it', run: send });
    await send();
  };

  const again = () => {
    setRequestId(newId());
    setLines([]);
    setCustomer({ name: '', phone: '', email: '', address: '', city: '' });
    setExtras([]);
    setDiscount('');
    setOfferId(null);
    setNote('');
    setPay(null);
    setMethod('CASH');
    setAgreedTo('');
    setTextThem(false);
    setSearch('');
    delivery.reset();
    setStep(0);
    setMade(null);
  };

  if (made) {
    const paid = made.order.paymentStatus === 'paid';
    const waits = !paid && !made.order.orderNumber;
    return (
      <div className={cx(ui.page, styles.done)}>
        <span className={cx(styles.tick, waits && styles.wait)}>{waits ? <MobilePayIcon size={30} /> : <CheckIcon size={30} />}</span>
        <h1>{waits ? 'Request sent' : 'Sale saved'}</h1>
        <p><b>{made.order.orderNumber ?? 'No number yet'}</b> · {cedis(made.order.price)} · {paid ? 'Paid' : waits ? 'Waiting for MoMo' : 'Not paid yet'}</p>
        {waits && <p className={ui.help}>{made.paymentMessage ?? 'The customer approves it on their own phone.'} Open the order to watch for the payment.</p>}
        {made.duplicate && round(made.order.price) !== total && <p className={ui.problem}>Your first try had already gone through, so nothing was saved twice. What you changed after it is not in the order: open the order to change it.</p>}
        {made.smsSent && <p className={ui.help}>The customer got a text.</p>}
        {textThem && !made.smsSent && !waits && <p className={ui.problem}>{made.smsReason ?? 'The text did not go out.'}</p>}
        <div className={cx(ui.grid1, styles.doneButtons)}>
          {!waits && <button className={cx(ui.btn, ui.main)} onClick={() => void printSlips([made.order.id]).then(({ message }) => toast.ok(message), toast.bad)} type="button"><PrintIcon />Print slip</button>}
          <button className={cx(ui.btn, waits ? ui.main : ui.quiet)} onClick={again} type="button"><PlusIcon size={16} />Another sale</button>
          <Link className={cx(ui.btn, ui.quiet)} href={orderHref({ id: made.order.id, number: made.order.orderNumber })}>Open the order</Link>
        </div>
      </div>
    );
  }

  const basket = (
    <ul className={ui.rows}>
      {priced.map((line) => (
        <li className={styles.line} key={line.key}>
          <Thumb size={52} src={line.product ? colorImage(line.product, line.color) || coverImage(line.product) : null} />
          <span className={ui.rowMain}>
            <span className={ui.rowTitle}>{line.name.trim()}</span>
            <span className={ui.rowText}>{line.color} {line.size} · {cedis(line.price)}{line.about}</span>
            {line.override && <span className={ui.problem}>More than in stock</span>}
            {order && line.product && <button aria-label={`Change the size or colour of ${line.name}, ${line.color} ${line.size}`} className={cx(ui.link, styles.change)} onClick={() => setOpen({ product: line.product!, colour: line.color })} type="button">Change size or colour</button>}
          </span>
          <span className={styles.stepper}>
            <button aria-label={line.quantity === 1 ? `Take ${line.name} off` : 'One less'} onClick={() => setQuantity(line.key, line.quantity - 1)} type="button">{line.quantity === 1 ? <TrashIcon size={17} /> : <MinusIcon size={15} />}</button>
            <b>{line.quantity}</b>
            <button aria-label="One more" onClick={() => more(line)} type="button"><PlusIcon size={15} /></button>
          </span>
        </li>
      ))}
    </ul>
  );

  return (
    <div className={cx(ui.page, styles.sale)} data-tour-now={step === 2 && !order ? 'sale-pay' : 'sale'} data-unsaved={(order ? changed : lines.length) ? '' : undefined}>
      <PageTop back={order ? { href: orderHref({ id: order.id, number: order.orderNumber }), label: 'the order' } : { href: '/admin/orders', label: 'Orders' }} title={order ? `Edit ${order.orderNumber ?? 'order'}` : 'New sale'} />
      <ol className={styles.steps} data-tour="sale-steps">
        {steps.map((label, index) => (
          <li key={label}><button aria-current={step === index ? 'step' : undefined} disabled={saving || (index > step && Boolean(problem || problems.slice(0, index).some(Boolean)))} onClick={() => go(index)} type="button"><span>{index < step ? <CheckIcon size={13} /> : index + 1}</span>{label}</button></li>
        ))}
      </ol>

      {step === 0 && (
        <div className={cx(styles.shelfArea, order && styles.editing)}>
          <div>
            {order && <h2 className={styles.shelfTitle}>Add another product</h2>}
            <div className={ui.search}><SearchIcon size={19} /><input aria-label="Find a product" autoComplete="off" className={ui.input} onChange={(event) => setSearch(event.target.value)} placeholder="Find a product" type="search" value={search} /></div>
            <ul className={styles.shelf}>
              {found.map((product, index) => {
                const soldOut = !product.variants.some(isVariantInStock);
                const picked = inBasket(product.slug);
                return (
                  <li data-tour={index === 0 ? 'shelf' : undefined} key={product.id}>
                    <button aria-label={`${product.name}, ${cedis(product.price)}${soldOut ? ', sold out' : ''}`} className={cx(styles.card, picked > 0 && styles.cardOn)} onClick={() => setOpen({ product })} type="button">
                      <span className={styles.photo}>{coverImage(product) && <Image alt="" fill sizes="(min-width: 1024px) 180px, 45vw" src={coverImage(product)} />}{picked > 0 && <b>{picked}</b>}</span>
                      <span className={styles.name}>{product.name.trim()}</span>
                      <span className={styles.price}>{cedis(product.price)}{soldOut && <em> · Sold out</em>}{!isProductVisible(product) && <em> · Hidden</em>}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {!found.length && <p className={ui.empty}>{products.length ? `Nothing found for “${search}”.` : 'There are no products yet.'}</p>}
          </div>
          <aside className={styles.side}>
            {lines.length > 0 && <section aria-label="Basket" className={ui.block}><div className={ui.blockHead}><h2>{order ? 'In this order' : 'Basket'}</h2></div>{basket}</section>}
            {due && <p className={cx(ui.note, ui.noteGood, styles.met)} role="status"><span><b>{due.name}</b>: {cedis(due.applied.off)} off this basket.</span><button className={ui.link} onClick={() => setOfferId(due.id)} type="button">Give it</button></p>}
            {given && <p className={cx(ui.note, given.applied.off ? ui.noteGood : ui.noteWarn, styles.met)} role="status"><span><b>{given.name}</b>: {given.applied.off ? `${cedis(given.applied.off)} off` : given.applied.next ? nudgeWords(given.rule, given.applied.next) : 'not for these products'}</span><button className={ui.link} onClick={() => setOfferId(null)} type="button">Take it off</button></p>}
            {lines.length > 0 && (
              <details className={ui.block} open={Boolean(extras.length || discount || note)}>
                <summary className={styles.summary}>Printing, discount or note</summary>
                <div className={cx(ui.form, ui.mt)}>
                  <div className={ui.field}>
                    <p className={ui.label}>Extra charges</p>
                    {extras.map((extra) => (
                      <div className={styles.extra} key={extra.id}>
                        <input aria-label="What for" className={ui.input} maxLength={80} onChange={(event) => setExtras((current) => current.map((entry) => (entry.id === extra.id ? { ...entry, label: event.target.value } : entry)))} placeholder="What for?" value={extra.label} />
                        <input aria-label="How much, in cedis" className={ui.input} inputMode="decimal" onChange={(event) => setExtras((current) => current.map((entry) => (entry.id === extra.id ? { ...entry, amount: event.target.value.replace(/[^\d.]/g, '') } : entry)))} placeholder="GH₵" value={extra.amount} />
                        <button aria-label="Take off" className={ui.icon} onClick={() => setExtras((current) => current.filter((entry) => entry.id !== extra.id))} type="button"><TrashIcon size={18} /></button>
                      </div>
                    ))}
                    {extras.length < MAX_EXTRAS && <div className={ui.chips}>{[...EXTRA_IDEAS, 'Other'].map((idea) => <button className={ui.chip} key={idea} onClick={() => setExtras((current) => [...current, { id: newId(), label: idea === 'Other' ? '' : idea, amount: '' }])} type="button">+ {idea}</button>)}</div>}
                  </div>
                  <div className={ui.field}>
                    <label className={ui.label} htmlFor="discount">Discount</label>
                    {tried.length > 0 && <div className={ui.chips}>{tried.map((offer) => <button aria-pressed={offerId === offer.id} className={cx(ui.chip, offerId === offer.id && ui.chipOn)} key={offer.id} onClick={() => { setOfferId(offerId === offer.id ? null : offer.id); setDiscount(''); }} type="button">{offer.code ?? offer.name}</button>)}</div>}
                    <div className={styles.discount}>
                      <input className={ui.input} id="discount" inputMode="decimal" onChange={(event) => { setDiscount(event.target.value.replace(/[^\d.]/g, '')); setOfferId(null); }} placeholder={tried.length ? 'Or type your own' : '0'} value={discount} />
                      <div className={ui.segments}>{(['amount', 'percent'] as const).map((type) => <button aria-pressed={discountType === type} className={cx(ui.segment, discountType === type && ui.segmentOn)} key={type} onClick={() => setDiscountType(type)} type="button">{type === 'amount' ? 'GH₵' : '%'}</button>)}</div>
                    </div>
                  </div>
                  <Field id="note" label="Note for the team"><input className={ui.input} id="note" maxLength={400} onChange={(event) => setNote(event.target.value)} value={note} /></Field>
                </div>
              </details>
            )}
          </aside>
        </div>
      )}

      {step === 1 && (
        <div className={cx(ui.stack, styles.narrow)}>
          <section aria-label="Delivery" className={ui.block}>
            <div className={ui.blockHead}><h2>How do they get it?</h2></div>
            <div className={ui.blockBody}>{order ? <p>{order.deliveryMethod && order.deliveryMethod !== 'none' ? describeDelivery(order.deliveryMethod, fee, { urgent: order.relay?.urgent }).label : 'Collected in person'}{fee > 0 && `, ${cedis(fee)}`}. This stays the same.</p> : <OrderDeliveryPicker delivery={delivery} paidNow={pay === 'paid'} />}</div>
          </section>
          <section aria-label="Customer" className={ui.block}>
            <div className={ui.blockHead}><div><h2>Customer</h2>{!delivers && !order && <p className={ui.blockHint}>Standing in front of you? You can skip this.</p>}</div></div>
            <div className={cx(ui.pair, ui.blockBody)}>
              {/* The phone comes first: it often brings the name with it. */}
              <Field id="phone" label="Phone" wrong={customer.phone.trim().length > 8 && !phoneOk ? 'Not a Ghana number' : null}><input autoComplete="off" className={ui.input} id="phone" inputMode="tel" onChange={(event) => setCustomer({ ...customer, phone: event.target.value })} placeholder="024 123 4567" type="tel" value={customer.phone} /></Field>
              <Field id="name" label="Name"><input autoComplete="off" className={ui.input} id="name" maxLength={255} onChange={(event) => setCustomer({ ...customer, name: event.target.value })} value={customer.name} /></Field>
              {met && (
                <p className={cx(ui.note, ui.noteGood, styles.met)} role="status">
                  <span><b>{met.name || 'This number'}</b> bought {met.orders === 1 ? 'once' : `${met.orders} times`} before.</span>
                  {met.name && met.name !== customer.name.trim() && <button className={ui.link} onClick={() => setCustomer({ ...customer, name: met.name, email: customer.email.trim() || met.email })} type="button">Use this name</button>}
                </p>
              )}
              <Field id="email" label="Email (if they want)"><input autoCapitalize="none" autoComplete="off" className={ui.input} id="email" inputMode="email" onChange={(event) => setCustomer({ ...customer, email: event.target.value })} type="email" value={customer.email} /></Field>
              {order && (
                <>
                  <Field id="city" label="Region or area"><input className={ui.input} id="city" list="regions" onChange={(event) => setCustomer({ ...customer, city: event.target.value })} value={customer.city} /><datalist id="regions">{GHANA_REGIONS.map((region) => <option key={region} value={region} />)}</datalist></Field>
                  <Field id="address" label="Address or landmark"><input className={ui.input} id="address" onChange={(event) => setCustomer({ ...customer, address: event.target.value })} value={customer.address} /></Field>
                </>
              )}
            </div>
          </section>
        </div>
      )}

      {step === 2 && (
        <div className={cx(ui.stack, styles.narrow)}>
          <section aria-label="Bill" className={ui.block}>
            <Facts rows={[
              ...priced.map((line): [string, string] => [`${line.quantity} × ${line.name}, ${line.color} ${line.size}`, cedis(round(line.price * line.quantity))]),
              ...goodExtras.map((extra): [string, string] => [extra.label, cedis(extra.amount)]),
              ['Delivery', fee > 0 ? cedis(fee) : null], [given?.name ?? (order?.offer && off === order.discount ? order.offer.name : 'Discount'), off > 0 ? `−${cedis(off)}` : null]
            ]} />
            <Facts className={ui.factsLine} rows={[['It was', order && total !== order.price ? cedis(order.price) : null], ['Total', <b key="total" style={{ fontSize: 19 }}>{cedis(total)}</b>], ['For', [customer.name.trim() || 'Walk-in customer', customer.phone.trim()].filter(Boolean).join(', ')], ['Goes to', order ? [customer.address, customer.city].filter(Boolean).join(', ') : delivers ? [delivery.payload.shippingAddress, delivery.payload.shippingCity].filter(Boolean).join(', ') : 'Taken now'], ['Note', order ? note.trim() : null]]} />
          </section>
          {order && (
            <p className={cx(ui.note, difference !== 0 && ui.noteWarn)} role="status">
              <span>{received === null ? 'It is not paid yet. You mark that on the order itself.' : difference > 0 ? <>They paid {cedis(received)}. Take <b>{cedis(difference)}</b> more before you save.</> : difference < 0 ? <>They paid {cedis(received)}. Give <b>{cedis(-difference)}</b> back.</> : `Paid, ${cedis(received)}. That stays the same.`}</span>
            </p>
          )}
          {!order && (
            <section aria-label="Payment" className={ui.block} data-tour="pay">
              <div className={ui.blockHead}><h2>How do they pay?</h2></div>
              <div className={cx(ui.choices, ui.blockBody)} role="radiogroup">
                {PAY.map(({ id, label, hint, Icon }) => <button aria-checked={pay === id} className={cx(ui.choice, pay === id && ui.choiceOn)} key={id} onClick={() => { setPay(id); setAgreedTo(''); }} role="radio" style={{ alignItems: 'center' }} type="button"><Icon size={21} /><span><b>{label}</b><small>{hint}</small></span></button>)}
              </div>
              {pay === 'paid' && <div className={cx(ui.segments, ui.mt)}>{([['CASH', 'Cash'], ['MOMO', 'MoMo'], ['BANK', 'Bank']] as const).map(([key, label]) => <button aria-pressed={method === key} className={cx(ui.segment, method === key && ui.segmentOn)} key={key} onClick={() => setMethod(key)} type="button">{label}</button>)}</div>}
              {pay === 'request' && (
                <div className={cx(ui.form, ui.mt)}>
                  <Field id="momo" label="Their MoMo number"><input autoComplete="off" className={ui.input} id="momo" inputMode="tel" onChange={(event) => setCustomer({ ...customer, phone: event.target.value })} placeholder="024 123 4567" type="tel" value={customer.phone} /></Field>
                  <div className={ui.segments}>{NETWORKS.map(([key, label]) => <button aria-pressed={network === key} className={cx(ui.segment, network === key && ui.segmentOn)} key={key} onClick={() => setNetwork(key)} type="button">{label}</button>)}</div>
                  <button aria-checked={agreedTo === agreement} className={ui.switchRow} disabled={!phoneOk || total <= 0} onClick={() => setAgreedTo(agreedTo === agreement ? '' : agreement)} role="switch" type="button"><span className={ui.switchText}><b>They agreed to pay {cedis(total)}</b><small>They type their PIN on their own phone. Never ask for it.</small></span><span aria-hidden="true" className={ui.switch} /></button>
                </div>
              )}
              {pay && phoneOk && texts && <button aria-checked={textThem} className={cx(ui.switchRow, ui.mt)} onClick={() => setTextThem(!textThem)} role="switch" type="button"><span className={ui.switchText}><b>Text them a receipt</b><small>Costs one or two texts{pay === 'request' && ', sent once they pay'}.</small></span><span aria-hidden="true" className={ui.switch} /></button>}
            </section>
          )}
        </div>
      )}

      <footer className={styles.foot} data-tour="sale-foot">
        <div>
          <span className={styles.sum}><small>{!count ? 'Basket is empty' : order && total !== order.price ? `Was ${cedis(order.price)}` : pieces(count)}</small><b>{cedis(total)}</b></span>
          {step > 0 && !(changed && step === 1) && <button className={cx(ui.btn, ui.quiet)} disabled={saving} onClick={() => setStep(step - 1)} type="button">Back</button>}
          {changed && step < 2 && !problem && <button className={cx(ui.btn, ui.quiet)} disabled={saving} onClick={() => go(step + 1)} type="button">Next</button>}
          {changed || step === 2
            ? <button className={cx(ui.btn, ui.hot, styles.next)} disabled={Boolean(problem) || saving || Boolean(order && !changed)} onClick={() => void save()} type="button">{saving ? 'Saving…' : problem || (order ? (changed ? 'Save changes' : 'Nothing changed yet') : pay === 'request' ? 'Send the request' : 'Save the sale')}</button>
            : <button className={cx(ui.btn, ui.main, styles.next)} disabled={Boolean(problem) || saving} onClick={() => go(step + 1)} type="button">{problem || 'Next'}</button>}
        </div>
      </footer>

      {open && <Picker add={add} colour={open.colour} lines={lines} onClose={() => setOpen(null)} product={open.product} setQuantity={setQuantity} />}
      {sheet}
    </div>
  );
}

/** One product: pick a colour, then tap the sizes. */
function Picker({ product, colour: first, lines, add, setQuantity, onClose }: { product: Product; /** The colour to start with. */ colour?: string; lines: Line[]; add: (product: Product, variant: Variant) => void; setQuantity: (key: string, quantity: number) => void; onClose: () => void }) {
  const colours = [...new Set(product.variants.map((variant) => variant.color))];
  const [colour, setColour] = useState(first && colours.includes(first) ? first : colours[0] ?? '');
  const sizes = product.variants.filter((variant) => variant.color === colour).sort((a, b) => sizeRank(a.size) - sizeRank(b.size));
  const picked = lines.filter((line) => line.slug === product.slug).reduce((sum, line) => sum + line.quantity, 0);
  return (
    <Sheet footer={<button className={cx(ui.btn, ui.main)} onClick={onClose} type="button">{picked ? `Done, ${pieces(picked)}` : 'Close'}</button>} onClose={onClose} title={product.name.trim()}>
      <div className={ui.stack}>
        <div className={styles.pickHead}><Thumb size={96} src={colorImage(product, colour) || coverImage(product) || null} /><div><b>{cedis(product.price)}</b>{product.wholesale && <p className={ui.help}>{product.wholesale.minQuantity} or more: {cedis(product.wholesale.unitPrice)} each</p>}</div></div>
        <div className={ui.chips} role="radiogroup" aria-label="Colour">
          {colours.map((name) => <button aria-checked={colour === name} className={cx(ui.chip, colour === name && ui.chipOn)} key={name} onClick={() => setColour(name)} role="radio" type="button"><span className={ui.swatch} style={{ background: swatchBackground(name, product.colorHex?.[name]) }} />{name}</button>)}
        </div>
        <ul className={ui.rows}>
          {sizes.map((variant) => {
            const key = keyOf(product.slug, variant.color, variant.size);
            const quantity = lines.find((line) => line.key === key)?.quantity ?? 0;
            return (
              <li className={styles.size} key={variant.id || key}>
                <span><b>{variant.size}</b><small className={isVariantInStock(variant) ? undefined : ui.problem}>{getVariantStockLabel(variant)}</small></span>
                {quantity > 0 ? (
                  <span className={styles.stepper}><button aria-label={`One less ${variant.size}`} onClick={() => setQuantity(key, quantity - 1)} type="button"><MinusIcon size={15} /></button><b>{quantity}</b><button aria-label={`One more ${variant.size}`} onClick={() => add(product, variant)} type="button"><PlusIcon size={15} /></button></span>
                ) : <button className={cx(ui.btn, ui.quiet, ui.small)} onClick={() => add(product, variant)} type="button">Add</button>}
              </li>
            );
          })}
        </ul>
      </div>
    </Sheet>
  );
}
