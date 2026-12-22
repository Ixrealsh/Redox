'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRightIcon, CheckIcon, ChevronDownIcon, ChevronLeftIcon, MobilePayIcon, ReceiptIcon, SearchIcon, TagIcon, XIcon } from '@/components/ui/Icons';
import flow from './OrderSteps.module.css';
import Image from 'next/image';
import type { Order, Product, Variant, WholesaleRule } from '@/types/product';
import { formatCurrency } from '@/lib/format';
import {
  getVariantStockLabel,
  getVariantStockLimit,
  isProductVisible,
  isVariantInStock
} from '@/lib/inventory';
import { resolveDiscount, sumOrderExtras } from '@/lib/order-schema';
import { effectiveUnitPrice, quantityByProduct } from '@/lib/wholesale';
import { formatGhanaPhone, isValidGhanaPhone } from '@/lib/phone';
import { describeDelivery, GHANA_REGIONS } from '@/lib/delivery';
import { OrderDeliveryPicker, useOrderDelivery } from './OrderDeliveryPicker';
import styles from './Admin.module.css';
import { PhonePayment } from './PhonePayment';
import { isPhonePayment } from '@/lib/in-person-payment';
import { orderLabel } from '@/lib/order-reference';

/**
 * Records an order taken in person.
 *
 * Built for someone standing with a customer: search, tap a colour, tap a size,
 * type a name and a number, done. Everything else has a sensible default.
 *
 * The totals shown here are for the merchant's eyes only — the server prices
 * every line from the catalogue and works the discount out itself. Both sides
 * share `resolveDiscount` so the figure on screen is the figure that is charged.
 */

/** Rendering every product on each keystroke is wasted work on a phone. */
const MAX_RESULTS = 40;
const MAX_LINES = 50;
const MAX_LINE_QUANTITY = 99;

/** One tap instead of typing the same word every time. */
const EXTRA_PRESETS = ['Printing', 'Customisation', 'Embroidery'];

const MAX_EXTRAS = 20;

const paymentOptions = [
  { id: 'paid', label: 'Paid already', description: 'Record money received', Icon: CheckIcon },
  { id: 'request', label: 'Ask for MoMo', description: 'Send a phone prompt', Icon: MobilePayIcon },
  { id: 'later', label: 'Pay later', description: 'Save as unpaid', Icon: ReceiptIcon }
] as const;
type PaymentChoice = typeof paymentOptions[number]['id'];

const deliveryNames = {
  pickup: 'Collect in person', relay: 'Relay Dispatch', standard: 'Accra delivery',
  'outside-accra': 'Outside Accra', '': 'Choose delivery'
};

export interface CreatedOrderResult {
  order: Order;
  smsSent: boolean;
  smsReason?: string;
  duplicate: boolean;
  paymentMessage?: string;
}

interface DraftLine {
  key: string;
  productSlug: string;
  productName: string;
  image: string;
  color: string;
  size: string;
  colorHex?: string;
  /** The normal catalogue price. */
  unitPrice: number;
  /** The product's bulk rule, so this screen prices exactly as the server will. */
  wholesale?: WholesaleRule | null;
  quantity: number;
  /** How many the catalogue believes are left. */
  stockLimit: number;
  /** Added past that limit, at the merchant's explicit confirmation. */
  override: boolean;
}

/** A non-product charge being typed in. Amount stays a string until submit. */
interface DraftExtra {
  id: string;
  label: string;
  amount: string;
}

interface CreateOrderModalProps {
  products: Product[];
  initialOrder?: Order;
  onClose: () => void;
  onCreated: (result: CreatedOrderResult) => void;
  onUpdated?: (order: Order) => void;
  onSmsUpdated: (order: Order) => void;
  onPrint: (order: Order) => void;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * A key that survives a retry. `crypto.randomUUID` needs a secure context, which
 * an admin panel served over plain HTTP on a local network would not have — the
 * fallback keeps idempotency working there too.
 */
function newRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `man-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function lineKey(slug: string, color: string, size: string): string {
  return `${slug}::${color}::${size}`;
}

/** Colours that actually have variants, so a picked combination always exists. */
function colorsOf(product: Product): string[] {
  return Array.from(new Set(product.variants.map((variant) => variant.color)));
}

export function CreateOrderModal({ products, initialOrder, onClose, onCreated, onUpdated, onSmsUpdated, onPrint }: CreateOrderModalProps) {
  const [clientRequestId, setClientRequestId] = useState(newRequestId);

  const [search, setSearch] = useState('');
  const [openSlug, setOpenSlug] = useState<string | null>(null);
  const [openColor, setOpenColor] = useState<string | null>(null);
  const [lines, setLines] = useState<DraftLine[]>(() => (initialOrder?.items || []).map((item) => {
    const product = products.find((candidate) => candidate.slug === item.productSlug);
    const variant = product?.variants.find((candidate) => candidate.color === item.color && candidate.size === item.size);
    return {
      key: lineKey(item.productSlug, item.color, item.size),
      productSlug: item.productSlug,
      productName: item.productName,
      image: product?.image || '',
      color: item.color,
      size: item.size,
      unitPrice: product?.price ?? item.unitPrice,
      wholesale: product?.wholesale ?? null,
      quantity: item.quantity,
      stockLimit: variant ? getVariantStockLimit(variant) + (initialOrder?.stockReserved && !initialOrder.stockReleased ? item.quantity : 0) : item.quantity,
      override: false
    };
  }));

  const [customerName, setCustomerName] = useState(initialOrder?.customerName === 'Walk-in customer' ? '' : initialOrder?.customerName || '');
  const [customerPhone, setCustomerPhone] = useState(initialOrder?.customerPhone || '');
  const [sendSmsNow, setSendSmsNow] = useState(false);
  const [customerEmail, setCustomerEmail] = useState(initialOrder?.customerEmail || '');
  const [shippingAddress, setShippingAddress] = useState(initialOrder?.shippingAddress || '');
  const [shippingCity, setShippingCity] = useState(initialOrder?.shippingCity || '');
  const delivery = useOrderDelivery(customerName.trim(), customerPhone.trim());
  const deliveryFee = initialOrder ? initialOrder.deliveryFee || 0 : delivery.fee;

  const [step, setStep] = useState(0);
  const [visited, setVisited] = useState(initialOrder ? 2 : 0);
  const [payment, setPayment] = useState<PaymentChoice>(initialOrder?.paymentStatus === 'paid' ? 'paid' : 'later');
  const paidNow = payment === 'paid';
  const requestMomo = payment === 'request';
  const [momoProvider, setMomoProvider] = useState<'mtn' | 'atl' | 'vod'>('mtn');
  const [confirmedPayment, setConfirmedPayment] = useState('');
  const submitting = useRef(false);
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'MOMO' | 'BANK'>('CASH');
  const [note, setNote] = useState(initialOrder?.paymentNote || '');

  const [extras, setExtras] = useState<DraftExtra[]>(() => (initialOrder?.extras || []).map((extra) => ({
    id: newRequestId(), label: extra.label, amount: String(extra.amount)
  })));

  const [discountType, setDiscountType] = useState<'amount' | 'percent'>('amount');
  const [discountValue, setDiscountValue] = useState(initialOrder?.discount ? String(initialOrder.discount) : '');

  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<CreatedOrderResult | null>(null);
  const [isResending, setIsResending] = useState(false);
  const [resendMessage, setResendMessage] = useState('');

  const searchRef = useRef<HTMLInputElement>(null);
  const modalBodyRef = useRef<HTMLDivElement>(null);
  const paymentRef = useRef<HTMLElement>(null);
  const variantRef = useRef<HTMLDivElement>(null);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const showingReceipt = Boolean(created);

  useEffect(() => {
    const dialog = dialogRef.current!;
    const previous = document.body.style.overflow;
    dialog.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      dialog.close();
      document.body.style.overflow = previous;
    };
  }, []);

  useEffect(() => {
    modalBodyRef.current?.scrollTo({ top: 0 });
    // Avoid opening the soft keyboard over the catalogue on touch screens.
    if (!showingReceipt && step === 0 && window.matchMedia('(pointer: fine)').matches) {
      searchRef.current?.focus();
    } else {
      headingRef.current?.focus({ preventScroll: true });
    }
  }, [step, showingReceipt]);

  useEffect(() => {
    variantRef.current?.scrollIntoView({ block: 'nearest' });
  }, [openSlug, openColor]);

  useEffect(() => {
    if (payment !== 'later') paymentRef.current?.scrollIntoView({ block: 'nearest' });
  }, [payment]);

  // ── Picker ────────────────────────────────────────────────────
  const results = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matches = query
      ? products.filter((product) =>
          [product.name, product.slug, product.id, product.collectionName, product.category]
            .filter(Boolean)
            .some((field) => String(field).toLowerCase().includes(query)) ||
          product.variants.some((variant) => String(variant.sku || '').toLowerCase().includes(query))
        )
      : products;

    return matches.slice(0, MAX_RESULTS);
  }, [products, search]);

  const openProduct = openSlug ? products.find((product) => product.slug === openSlug) : undefined;

  const openVariants: Variant[] = useMemo(() => {
    if (!openProduct || !openColor) return [];
    return openProduct.variants.filter((variant) => variant.color === openColor);
  }, [openProduct, openColor]);

  const toggleProduct = (product: Product) => {
    if (openSlug === product.slug) {
      setOpenSlug(null);
      setOpenColor(null);
      return;
    }
    const colors = colorsOf(product);
    setOpenSlug(product.slug);
    setOpenColor(colors[0] ?? null);
  };

  const addVariant = (product: Product, variant: Variant) => {
    const stockLimit = getVariantStockLimit(variant);
    const hidden = !isProductVisible(product);
    const inStock = isVariantInStock(variant);
    const key = lineKey(product.slug, variant.color, variant.size);
    const existing = lines.find((line) => line.key === key);
    const nextQuantity = (existing?.quantity ?? 0) + 1;

    if (nextQuantity > MAX_LINE_QUANTITY) {
      setError(`A size can have at most ${MAX_LINE_QUANTITY} pieces in one order.`);
      return;
    }
    if (!existing && lines.length >= MAX_LINES) {
      setError(`An order can have at most ${MAX_LINES} different items.`);
      return;
    }

    // One prompt covers all three: the product is hidden from the site, we have
    // none recorded, or that is more than is recorded. Each time the merchant is
    // overruling the catalogue about something they can physically see.
    const effectiveLimit = stockLimit + (initialOrder?.stockReserved && !initialOrder.stockReleased
      ? initialOrder.items.find((item) => lineKey(item.productSlug, item.color, item.size) === key)?.quantity || 0
      : 0);
    const needsOverride = hidden || nextQuantity > effectiveLimit || (!inStock && !existing);

    if (needsOverride && !existing?.override) {
      const detail = hidden
        ? `${product.name} is HIDDEN from the website, so customers cannot see or buy it.`
        : inStock
        ? `Only ${stockLimit} of ${product.name} — ${variant.color} / ${variant.size} left in stock.`
        : `${product.name} — ${variant.color} / ${variant.size} is marked sold out.`;

      if (!window.confirm(`${detail}\n\nSell it anyway? Stock will not go below zero.`)) {
        return;
      }
    }

    setError('');

    if (existing) {
      setLines((previous) =>
        previous.map((line) =>
          line.key === key
            ? { ...line, quantity: line.quantity + 1, override: line.override || needsOverride }
            : line
        )
      );
      return;
    }

    setLines((previous) => [
      ...previous,
      {
        key,
        productSlug: product.slug,
        productName: product.name,
        image: product.colorImages?.[variant.color]?.[0] || product.image,
        color: variant.color,
        size: variant.size,
        colorHex: product.colorHex?.[variant.color],
        unitPrice: product.price,
        wholesale: product.wholesale ?? null,
        quantity: 1,
        stockLimit: effectiveLimit,
        override: needsOverride
      }
    ]);

  };

  const changeQuantity = (key: string, delta: number) => {
    const line = lines.find((candidate) => candidate.key === key);
    if (!line) return;

    const next = line.quantity + delta;

    if (next > MAX_LINE_QUANTITY) {
      setError(`A size can have at most ${MAX_LINE_QUANTITY} pieces in one order.`);
      return;
    }

    setError('');
    if (next < 1) {
      removeLine(key);
      return;
    }

    // The prompt has to happen out here. A state updater must be pure — React is
    // free to run it more than once, which would put the dialog up twice.
    let override = line.override;

    if (delta > 0 && next > line.stockLimit && !override) {
      const message =
        line.stockLimit > 0
          ? `Only ${line.stockLimit} of ${line.productName} — ${line.color} / ${line.size} left in stock.`
          : `${line.productName} — ${line.color} / ${line.size} is marked sold out.`;

      if (!window.confirm(`${message}\n\nSell it anyway? Stock will not go below zero.`)) return;
      override = true;
    }

    setLines((previous) =>
      previous.map((candidate) =>
        candidate.key === key ? { ...candidate, quantity: next, override } : candidate
      )
    );
  };

  const removeLine = (key: string) => {
    setError('');
    setLines((previous) => previous.filter((line) => line.key !== key));
  };

  // ── Extra charges ─────────────────────────────────────────────
  const addExtra = (label = '') => {
    if (extras.length >= MAX_EXTRAS) return;
    setExtras((previous) => [...previous, { id: newRequestId(), label, amount: '' }]);
  };

  const updateExtra = (id: string, patch: Partial<Omit<DraftExtra, 'id'>>) => {
    setExtras((previous) =>
      previous.map((extra) => (extra.id === id ? { ...extra, ...patch } : extra))
    );
  };

  const removeExtra = (id: string) => {
    setExtras((previous) => previous.filter((extra) => extra.id !== id));
  };

  /** Only complete rows are money. A half-typed line must not move the total. */
  const validExtras = extras
    .map((extra) => ({ label: extra.label.trim(), amount: Number(extra.amount) }))
    .filter((extra) => extra.label.length > 0 && Number.isFinite(extra.amount) && extra.amount > 0)
    .map((extra) => ({ label: extra.label, amount: round2(extra.amount) }));

  const incompleteExtras = extras.filter((extra) => extra.label.trim() || extra.amount.trim()).length - validExtras.length;

  // ── Money ─────────────────────────────────────────────────────
  // Bulk pricing applies to in-person orders too, and the server will apply it
  // whether or not this screen does — so it has to be shown here, or the
  // merchant would quote a price that is not the one charged.
  const bulkQuantities = quantityByProduct(lines);

  const pricedLines = lines.map((line) => {
    const unit = effectiveUnitPrice(
      { price: line.unitPrice, wholesale: line.wholesale },
      bulkQuantities.get(line.productSlug) || 0
    );
    return { ...line, effectiveUnitPrice: unit, bulkApplied: unit < line.unitPrice };
  });

  const subtotal = round2(
    pricedLines.reduce((sum, line) => sum + line.effectiveUnitPrice * line.quantity, 0)
  );
  const bulkSaving = round2(
    pricedLines.reduce((sum, line) => sum + (line.unitPrice - line.effectiveUnitPrice) * line.quantity, 0)
  );
  const extrasTotal = sumOrderExtras(validExtras);
  // The discount comes off the whole bill, services included.
  const billBeforeDiscount = round2(subtotal + extrasTotal + deliveryFee);
  const discount = resolveDiscount(billBeforeDiscount, discountType, Number(discountValue) || 0);
  const total = round2(billBeforeDiscount - discount);
  const totalQuantity = lines.reduce((sum, line) => sum + line.quantity, 0);
  const hasOverride = lines.some((line) => line.override);

  // ── Phone ─────────────────────────────────────────────────────
  const msisdn = formatGhanaPhone(customerPhone);
  const phoneValid = isValidGhanaPhone(msisdn);
  const phoneTouched = customerPhone.trim().length > 0;
  const paymentDetails = JSON.stringify([total, msisdn, momoProvider]);
  const paymentConsented = confirmedPayment === paymentDetails;

  const steps = ['Items', 'Customer', initialOrder ? 'Review' : 'Payment'];
  const deliveryRequired = !initialOrder && delivery.form.mode !== 'pickup';
  const itemProblem = !lines.length ? 'Choose a product and size to continue.'
    : incompleteExtras ? 'Complete or remove the unfinished extra charge.'
    : discountValue.trim() && (!Number.isFinite(Number(discountValue)) || Number(discountValue) < 0)
      ? 'Enter a valid discount or leave it blank.' : '';
  const customerProblem = phoneTouched && !phoneValid ? 'Check the Ghanaian phone number.'
    : customerEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail.trim())
      ? 'Check the email address or leave it blank.'
    : initialOrder ? '' : delivery.problem;
  const paymentProblem = !requestMomo ? ''
    : total <= 0 ? 'A MoMo request needs a positive total.'
    : !phoneValid ? 'Enter the customer’s MoMo number.'
    : !paymentConsented ? 'Confirm the details with the customer to continue.' : '';
  const problem = itemProblem || (step >= 1 && customerProblem) || (step === 2 && paymentProblem) || '';
  const canSubmit = step === 2 && !problem && !isCreating;
  const itemCount = `${totalQuantity} item${totalQuantity === 1 ? '' : 's'}`;
  const deliveryLabel = initialOrder
    ? describeDelivery(initialOrder.deliveryMethod || 'none', deliveryFee, { urgent: initialOrder.relay?.urgent }).label
    : deliveryNames[delivery.form.mode];
  const destination = initialOrder ? [shippingAddress, shippingCity] : [delivery.payload.shippingAddress, delivery.payload.shippingCity];
  const nextLabel = step === 0 ? 'Customer' : steps[2];
  const submitLabel = initialOrder ? 'Save changes' : requestMomo ? 'Create & request MoMo' : paidNow ? 'Save paid order' : 'Save unpaid order';

  function goTo(target: number) {
    if (submitting.current || (target > step && problem)) return;
    setError('');
    setConfirmedPayment('');
    setVisited(Math.max(visited, target));
    setStep(target);
  }

  function changePhone(value: string) {
    setCustomerPhone(value);
    setConfirmedPayment('');
    if (!isValidGhanaPhone(formatGhanaPhone(value))) setSendSmsNow(false);
  }

  // ── Submit ────────────────────────────────────────────────────
  const handleCreate = async () => {
    if (!canSubmit || submitting.current) return;

    const additionalDue = initialOrder?.paymentStatus === 'paid'
      ? round2(total - (initialOrder.amountPaid ?? initialOrder.price))
      : 0;
    if (additionalDue > 0 && !window.confirm(
      `This edit adds ${formatCurrency(additionalDue)} to a paid order. Confirm you have received the additional payment before saving.`
    )) return;

    submitting.current = true;
    setIsCreating(true);
    setError('');

    try {
      const response = await fetch(initialOrder ? '/api/admin/orders' : '/api/admin/orders/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(initialOrder ? { action: 'editOrder', orderId: initialOrder.id } : {}),
          ...(additionalDue > 0 ? { confirmAdditionalPaid: true } : {}),
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          sendSmsNow,
          customerEmail: customerEmail.trim(),
          shippingAddress: shippingAddress.trim(),
          shippingCity: shippingCity.trim(),
          ...(!initialOrder ? delivery.payload : {}),
          items: lines.map((line) => ({
            productSlug: line.productSlug,
            color: line.color,
            size: line.size,
            quantity: line.quantity
          })),
          paidNow,
          paymentMethod: requestMomo ? 'MOMO' : paidNow ? paymentMethod : 'COD',
          ...(requestMomo ? { phonePayment: { provider: momoProvider, expectedTotal: total, customerConsented: true } } : {}),
          extras: validExtras,
          discountType,
          discountValue: discountValue.trim() ? Number(discountValue) : undefined,
          allowOutOfStock: hasOverride,
          note: note.trim(),
          clientRequestId
        })
      });

      const data = await response.json().catch(() => null);

      if (!response.ok || !data?.success) {
        if (!initialOrder && data) {
          delivery.handleServerError(data);
          if (data.code === 'delivery_price_changed' || data.code === 'relay_unavailable') {
            setConfirmedPayment('');
            setStep(1);
          }
        }
        throw new Error(data?.error || 'That order could not be created. Please try again.');
      }

      const result: CreatedOrderResult = {
        order: data.order,
        smsSent: Boolean(data.smsSent),
        smsReason: data.smsReason,
        duplicate: Boolean(data.duplicate),
        paymentMessage: data.paymentMessage
      };

      if (initialOrder) {
        onUpdated?.(result.order);
        onClose();
      } else {
        setCreated(result);
        onCreated(result);
      }
    } catch (err: any) {
      setError(err?.message || 'That order could not be created. Please try again.');
      modalBodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      submitting.current = false;
      setIsCreating(false);
    }
  };

  const handleResendSms = async () => {
    if (!created) return;

    setIsResending(true);
    setResendMessage('');

    try {
      const response = await fetch('/api/admin/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'resendSms', orderId: created.order.id })
      });

      const data = await response.json().catch(() => null);

      if (!response.ok) throw new Error(data?.error || 'The text could not be sent.');

      setResendMessage(data.message);
      if (data.smsSent) {
        const updated = { ...created, order: data.order || { ...created.order, smsSent: true }, smsSent: true, smsReason: undefined };
        setCreated(updated);
        onSmsUpdated(updated.order);
      }
    } catch (err: any) {
      setResendMessage(err?.message || 'The text could not be sent.');
    } finally {
      setIsResending(false);
    }
  };

  /** Clears the form for the next customer, with a fresh idempotency key. */
  const startAnother = () => {
    setClientRequestId(newRequestId());
    setLines([]);
    setCustomerName('');
    setCustomerPhone('');
    setSendSmsNow(false);
    setCustomerEmail('');
    setShippingAddress('');
    setShippingCity('');
    delivery.reset();
    setExtras([]);
    setDiscountValue('');
    setDiscountType('amount');
    setNote('');
    setStep(0);
    setVisited(0);
    setPayment('later');
    setMomoProvider('mtn');
    setConfirmedPayment('');
    setPaymentMethod('CASH');
    setSearch('');
    setOpenSlug(null);
    setOpenColor(null);
    setError('');
    setResendMessage('');
    setCreated(null);
  };

  function requestClose() {
    if (submitting.current) return;
    if (!created && (lines.length > 0 || extras.length > 0 || customerName || customerPhone || customerEmail || note || discountValue || deliveryRequired)) {
      if (!window.confirm('Discard this order? Nothing has been saved yet.')) return;
    }
    onClose();
  }

  // The receipt stays in the same dialog so focus returns to the launcher on close.
  const order = created?.order;
  const phoneOrder = isPhonePayment(order?.paymentReference);
  const awaitingPhonePayment = phoneOrder && order?.paymentStatus === 'unpaid';
  const phonePaid = phoneOrder && order?.paymentStatus === 'paid';
  const receiptTitle = awaitingPhonePayment ? 'Waiting for MoMo' : phonePaid ? 'Payment received'
    : phoneOrder ? 'Check payment' : 'Order saved';

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="order-heading"
      className={flow.dialog}
      onCancel={(event) => { event.preventDefault(); requestClose(); }}
    >
      <header className={flow.header}>
        <h2 id="order-heading" ref={headingRef} tabIndex={-1}>
          {created ? receiptTitle : initialOrder ? `Edit order ${orderLabel(initialOrder)}` : 'New order'}
        </h2>
        <button className={flow.close} aria-label="Close order" disabled={isCreating} onClick={requestClose} type="button">
          <XIcon size={20} />
        </button>
      </header>

      {created && order ? (
        <div className={flow.receipt} aria-live="polite">
          <div className={flow.stamp} data-paid={order.paymentStatus === 'paid'}>
            {order.paymentStatus === 'paid' ? <CheckIcon size={28} /> : phoneOrder ? <MobilePayIcon size={28} /> : <ReceiptIcon size={28} />}
          </div>
          <h3>{order.orderNumber ? `#${order.orderNumber}` : 'No order number yet'}</h3>
          {!order.orderNumber && <p>It gets its number once the payment is confirmed.</p>}
          <strong>{formatCurrency(order.price)} · {order.paymentStatus === 'paid' ? 'Paid' : 'Unpaid'} · {order.status}</strong>
          <p>{[order.customerName, order.customerPhone, `${order.totalQuantity} item${order.totalQuantity === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</p>
          {created.duplicate && <p>This order was already saved. No duplicate was created.</p>}
          {phoneOrder && !phonePaid && (
            <>
              {created.paymentMessage && <p role="status">{created.paymentMessage}</p>}
              <PhonePayment order={order} onUpdated={(updated) => {
                setCreated({ ...created, order: updated, smsSent: updated.smsSent, paymentMessage: undefined });
                onSmsUpdated(updated);
              }} />
            </>
          )}
          {order.customerPhone && (
            <p className={flow.smsStatus}>
              {resendMessage || (created.smsSent ? 'Confirmation sent by SMS.'
                : awaitingPhonePayment ? (order.smsDeferred ? '' : 'We’ll text the customer once payment is confirmed.')
                : order.smsDeferred ? 'You can send a confirmation from Orders.'
                : 'Confirmation SMS was not sent.')}
            </p>
          )}
          <div className={styles.successActions}>
            <button className={styles.cancelButton} onClick={() => onPrint(order)} type="button">
              Print slip
            </button>
            <button className={styles.cancelButton} disabled={isResending} onClick={startAnother} type="button">
              + New order
            </button>
            {!created.smsSent && !order.smsDeferred && (!isPhonePayment(order.paymentReference) || order.paymentStatus === 'paid') && (
              <button
                className={styles.cancelButton}
                disabled={isResending}
                onClick={handleResendSms}
                type="button"
              >
                {isResending ? 'Sending…' : 'Resend SMS'}
              </button>
            )}
            <button className={styles.saveButton} onClick={onClose} type="button">
              Done
            </button>
          </div>
        </div>
      ) : (
        <>
          <nav className={flow.steps} aria-label="Order steps">
            {steps.map((label, index) => (
              <button key={label} type="button" aria-current={step === index ? 'step' : undefined}
                disabled={isCreating || index > visited || (index > step && Boolean(problem))}
                onClick={() => goTo(index)}>
                <span>{index < step ? <CheckIcon size={14} /> : index + 1}</span>
                {label}
              </button>
            ))}
          </nav>

          <div className={`${styles.orderModalBody} ${flow.body}`} ref={modalBodyRef} inert={isCreating}>
            {error && <p className={flow.error} role="alert">{error}</p>}
            {step === 0 && <>
              <section>
                <h3>Choose items</h3>
                <div className={flow.search}>
                  <SearchIcon size={19} />
                  <input
                    aria-label="Search products"
                    className={styles.input}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && results[0]) {
                        event.preventDefault();
                        if (openSlug !== results[0].slug) toggleProduct(results[0]);
                      }
                    }}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Search name, SKU, collection…"
                    ref={searchRef}
                    type="search"
                    value={search}
                  />
                </div>
                <div className={styles.pickerList}>
                  {results.length === 0 ? (
                    <p className={styles.pickerEmpty}>
                      {products.length === 0
                        ? 'No products in the catalogue yet.'
                        : `Nothing matches “${search}”.`}
                    </p>
                  ) : (
                    results.map((product) => {
                      const isOpen = openSlug === product.slug;
                      const colors = colorsOf(product);
                      const hidden = !isProductVisible(product);
                      const available = product.variants.filter(isVariantInStock).length;

                      return (
                        <div key={product.slug}>
                          <button
                            className={`${styles.pickerRow} ${isOpen ? styles.pickerRowActive : ''}`}
                            aria-expanded={isOpen}
                            onClick={() => toggleProduct(product)}
                            type="button"
                          >
                            <span className={styles.pickerThumb}>
                              {product.image && (
                                <Image
                                  alt=""
                                  fill
                                  sizes="42px"
                                  src={product.image}
                                  style={{ objectFit: 'cover' }}
                                />
                              )}
                            </span>
                            <span className={styles.pickerInfo}>
                              <span className={styles.pickerName}>{product.name}</span>
                              <span className={styles.pickerMeta}>
                                {hidden && <span style={{ color: '#a78bfa' }}>HIDDEN · </span>}
                                {colors.length} colour{colors.length === 1 ? '' : 's'} ·{' '}
                                {available > 0 ? `${available} variant${available === 1 ? '' : 's'} in stock` : 'SOLD OUT'}
                              </span>
                            </span>
                            <span className={styles.pickerPrice}>{formatCurrency(product.price)}</span>
                            <ChevronDownIcon size={16} />
                          </button>

                          {isOpen && (
                            <div className={styles.variantPanel} ref={variantRef}>
                              {colors.length === 0 ? (
                                <p className={styles.pickerEmpty} style={{ padding: 'var(--space-3)' }}>
                                  This product has no colour/size variants yet.
                                </p>
                              ) : (
                                <>
                                  <div className={styles.chipRow}>
                                    {colors.map((color) => (
                                      <button
                                        className={`${styles.chip} ${
                                          openColor === color ? styles.chipActive : ''
                                        }`}
                                        key={color}
                                        aria-pressed={openColor === color}
                                        onClick={() => setOpenColor(color)}
                                        type="button"
                                      >
                                        <span
                                          className={styles.chipSwatch}
                                          style={{ background: product.colorHex?.[color] || '#666' }}
                                        />
                                        {color}
                                      </button>
                                    ))}
                                  </div>

                                  <div className={styles.chipRow}>
                                    {openVariants.length === 0 ? (
                                      <span className={styles.pickerMeta}>Pick a colour above.</span>
                                    ) : (
                                      openVariants.map((variant) => {
                                        const soldOut = !isVariantInStock(variant);
                                        const key = lineKey(product.slug, variant.color, variant.size);
                                        const selectedQuantity = lines.find(
                                          (line) => line.key === key
                                        )?.quantity ?? 0;

                                        return (
                                          <div className={styles.sizePickerItem} key={variant.id || key}>
                                            <button
                                              aria-label={`Add size ${variant.size}, ${selectedQuantity} selected, ${getVariantStockLabel(variant)}`}
                                              className={`${styles.chip} ${styles.sizeChip} ${
                                                soldOut ? styles.chipSoldOut : ''
                                              }`}
                                              onClick={() => addVariant(product, variant)}
                                              title={getVariantStockLabel(variant)}
                                              type="button"
                                            >
                                              <span className={styles.sizeChipTop}>
                                                <span>+ {variant.size}</span>
                                                <span className={`${styles.sizeChipQuantity} ${selectedQuantity > 0 ? styles.sizeChipQuantityActive : ''}`}>
                                                  Qty {selectedQuantity}
                                                </span>
                                              </span>
                                              <span className={styles.chipHint}>
                                                {getVariantStockLabel(variant)}
                                              </span>
                                            </button>
                                            <button
                                              aria-label={`Remove one size ${variant.size}, ${selectedQuantity} selected`}
                                              className={styles.sizePickerMinus}
                                              disabled={selectedQuantity === 0}
                                              onClick={() => changeQuantity(key, -1)}
                                              title={`Remove one ${variant.size}`}
                                              type="button"
                                            >
                                              −
                                            </button>
                                          </div>
                                        );
                                      })
                                    )}
                                  </div>
                                  <p className={styles.pickerHelp}>Tap + to add a size, or − to remove one. Quantities update below.</p>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              {lines.length > 0 && <section>
                <h3>Basket · {itemCount}</h3>
                <div className={styles.basket}>
                  {pricedLines.map((line) => (
                    <div className={styles.basketRow} key={line.key}>
                      <div className={styles.basketInfo}>
                        <p className={styles.basketName}>{line.productName}</p>
                        <p className={styles.basketVariant}>
                          {line.color} / {line.size} @ {formatCurrency(line.effectiveUnitPrice)}
                          {line.bulkApplied && <span className={styles.bulkTag}>WHOLESALE</span>}
                          {line.override && <span className={styles.overrideTag}>OVER STOCK</span>}
                        </p>
                      </div>

                      <div className={styles.qtyStepper}>
                        <button
                          aria-label="Decrease quantity"
                          className={styles.qtyButton}
                          onClick={() => changeQuantity(line.key, -1)}
                          type="button"
                        >
                          −
                        </button>
                        <span className={styles.qtyValue}>{line.quantity}</span>
                        <button
                          aria-label="Increase quantity"
                          className={styles.qtyButton}
                          onClick={() => changeQuantity(line.key, 1)}
                          type="button"
                        >
                          +
                        </button>
                      </div>

                      <span className={styles.basketLineTotal}>
                        {formatCurrency(round2(line.effectiveUnitPrice * line.quantity))}
                      </span>

                      <button
                        aria-label={`Remove ${line.productName}`}
                        className={styles.basketRemove}
                        onClick={() => removeLine(line.key)}
                        type="button"
                      >
                        &times;
                      </button>
                    </div>
                  ))}
                </div>
              </section>}

              <details className={flow.options} open={Boolean(extras.length || discountValue || note)}>
                <summary><TagIcon size={18} /> Extras, discount &amp; note <ChevronDownIcon size={16} /></summary>
                <div className={styles.moreBody}>
                  <p className={styles.orderBlockTitle}>Extra charges{extrasTotal > 0 ? ` · ${formatCurrency(extrasTotal)}` : ''}</p>
                  <div className={styles.basket}>
                    {extras.map((extra) => (
                        <div className={styles.extraRow} key={extra.id}>
                          <input
                            aria-label="What the charge is for"
                            className={styles.input}
                            onChange={(event) => updateExtra(extra.id, { label: event.target.value })}
                            placeholder="e.g. Front print"
                            style={{ flex: 1, minWidth: 0 }}
                            type="text"
                            value={extra.label}
                          />
                          <input
                            aria-label="Amount"
                            className={styles.input}
                            inputMode="decimal"
                            min="0"
                            onChange={(event) => updateExtra(extra.id, { amount: event.target.value })}
                            placeholder="0.00"
                            step="0.01"
                            style={{ width: '104px', flex: '0 0 auto' }}
                            type="number"
                            value={extra.amount}
                          />
                          <button
                            aria-label={`Remove ${extra.label || 'charge'}`}
                            className={styles.basketRemove}
                            onClick={() => removeExtra(extra.id)}
                            type="button"
                          >
                            &times;
                          </button>
                        </div>
                    ))}
                  </div>

                  <div className={styles.chipRow} style={{ marginTop: '8px' }}>
                    {EXTRA_PRESETS.map((preset) => (
                      <button
                        className={styles.chip}
                        key={preset}
                        onClick={() => addExtra(preset)}
                        type="button"
                      >
                        + {preset}
                      </button>
                    ))}
                    <button className={styles.chip} onClick={() => addExtra()} type="button">
                      + Something else
                    </button>
                  </div>

                  <div className={styles.field} style={{ marginTop: 'var(--space-4)' }}>
                    <label className={styles.fieldLabel} htmlFor="order-discount">Discount</label>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <input
                        className={styles.input}
                        inputMode="decimal"
                        min="0"
                        onChange={(event) => setDiscountValue(event.target.value)}
                        id="order-discount"
                        placeholder="0"
                        step="0.01"
                        style={{ flex: 1, minWidth: 0 }}
                        type="number"
                        value={discountValue}
                      />
                      <button
                        className={`${styles.segment} ${
                          discountType === 'amount' ? styles.segmentActive : ''
                        }`}
                        onClick={() => setDiscountType('amount')}
                        style={{ flex: '0 0 auto', minWidth: '64px' }}
                        type="button"
                      >
                        GH₵
                      </button>
                      <button
                        className={`${styles.segment} ${
                          discountType === 'percent' ? styles.segmentActive : ''
                        }`}
                        onClick={() => setDiscountType('percent')}
                        style={{ flex: '0 0 auto', minWidth: '64px' }}
                        type="button"
                      >
                        %
                      </button>
                    </div>
                  </div>

                  <div className={styles.field} style={{ marginTop: 'var(--space-4)' }}>
                    <label className={styles.fieldLabel} htmlFor="order-note">Order note</label>
                    <input
                      className={styles.input}
                      onChange={(event) => setNote(event.target.value)}
                      placeholder="e.g. Collected at the shop, paid in cash"
                      type="text"
                      id="order-note" maxLength={400} value={note}
                    />
                  </div>
                </div>
              </details>
            </>}

            {step === 1 && <>
              <section>
                <h3>How will they get it?</h3>
                {initialOrder ? (
                  <p className={flow.help}>{deliveryLabel} · {formatCurrency(deliveryFee)}. The delivery method and fee stay the same.</p>
                ) : <OrderDeliveryPicker delivery={delivery} paidNow={paidNow} />}
              </section>
              <section>
                <h3>Customer details</h3>
                {!deliveryRequired && !initialOrder && <p className={flow.help}>For a walk-in sale, you can skip these fields.</p>}
                <div className={styles.formGrid}>
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>Name{!deliveryRequired && ' (optional)'}</span>
                    <input className={styles.input} autoComplete="off" maxLength={255} placeholder="Full name"
                      onChange={event => setCustomerName(event.target.value)} value={customerName} />
                  </label>
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>Phone{!deliveryRequired && ' (optional)'}</span>
                    <input className={styles.input} type="tel" autoComplete="off" placeholder="024 XXX XXXX"
                      aria-invalid={phoneTouched && !phoneValid} value={customerPhone} onChange={event => changePhone(event.target.value)} />
                  </label>
                  {initialOrder && (
                    <>
                      <div className={styles.field}>
                        <label className={styles.fieldLabel}>Region / delivery place</label>
                        <select
                          className={styles.select}
                          onChange={(event) => setShippingCity(event.target.value)}
                          value={shippingCity}
                        >
                          <option value="">Select a region</option>
                          {shippingCity && !(GHANA_REGIONS as readonly string[]).includes(shippingCity) && <option value={shippingCity}>{shippingCity}</option>}
                          {GHANA_REGIONS.map((region) => (
                            <option key={region} value={region}>
                              {region} Region
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className={`${styles.field} ${styles.formGridFull}`}>
                        <label className={styles.fieldLabel}>Delivery or collection address</label>
                        <input
                          className={styles.input}
                          onChange={(event) => setShippingAddress(event.target.value)}
                          placeholder="House No., Street, Area or collection location"
                          type="text"
                          value={shippingAddress}
                        />
                      </div>
                    </>
                  )}
                </div>
                <details className={flow.optionalEmail} open={Boolean(customerEmail.trim())}>
                  <summary>Email (optional) <ChevronDownIcon size={15} /></summary>
                  <input className={styles.input} aria-label="Customer email" autoComplete="off"
                    value={customerEmail} type="email" maxLength={255} placeholder="customer@example.com"
                    onChange={event => setCustomerEmail(event.target.value)} />
                </details>
              </section>
            </>}

            {step === 2 && <>
              <section className={flow.review}>
                <div>
                  <button type="button" onClick={() => goTo(0)}>Edit items</button>
                  <h3>{itemCount}</h3>
                  {pricedLines.map(line => (
                    <p key={line.key}>{line.quantity} × {line.productName} · {line.color} / {line.size}
                      {line.override && ' · Stock override'}</p>
                  ))}
                  {note.trim() && <p>Note · {note.trim()}</p>}
                </div>
                <div>
                  <button type="button" onClick={() => goTo(1)}>Edit customer</button>
                  <h3>{deliveryLabel}</h3>
                  <p>{[customerName.trim() || 'Walk-in customer', customerPhone.trim(), customerEmail.trim()].filter(Boolean).join(' · ')}</p>
                  {destination.some(Boolean) && <p>{destination.filter(Boolean).join(', ')}</p>}
                </div>
                <div className={flow.amounts}>
                  <p><span>Items{bulkSaving > 0 && ' · wholesale'}</span><span>{formatCurrency(subtotal)}</span></p>
                  {validExtras.map((extra, index) => <p key={index}><span>{extra.label}</span><span>{formatCurrency(extra.amount)}</span></p>)}
                  <p><span>Delivery</span><span>{deliveryFee ? formatCurrency(deliveryFee) : 'Free'}</span></p>
                  {discount > 0 && <p><span>Discount</span><span>−{formatCurrency(discount)}</span></p>}
                </div>
              </section>

              {initialOrder ? (
                <p className={flow.help}>Payment stays {initialOrder.paymentStatus}. Manage payments in Orders.</p>
              ) : (
                <section ref={paymentRef}>
                  <h3>Payment</h3>
                  <div className={flow.choices} role="group" aria-label="Payment options">
                    {paymentOptions.map(({ id, label, description, Icon }) => (
                      <button key={id} type="button" aria-pressed={payment === id} onClick={() => {
                        setPayment(id);
                        setConfirmedPayment('');
                      }}>
                        <Icon size={21} />
                        <span>{label}<small>{description}</small></span>
                      </button>
                    ))}
                  </div>
                  {paidNow && (
                    <div className={flow.methods} role="group" aria-label="Payment already received">
                      {([['CASH', 'Cash'], ['MOMO', 'MoMo received'], ['BANK', 'Bank transfer']] as const).map(([value, label]) => (
                        <button key={value} type="button" aria-pressed={paymentMethod === value}
                          onClick={() => setPaymentMethod(value)}>{label}</button>
                      ))}
                    </div>
                  )}
                  {requestMomo && (
                    <div className={flow.request}>
                      <div className={styles.formGrid}>
                        <label className={styles.field}>
                          <span className={styles.fieldLabel}>Customer phone</span>
                          <input className={styles.input} type="tel" placeholder="024 XXX XXXX"
                            value={customerPhone} onChange={event => changePhone(event.target.value)} />
                        </label>
                        <label className={styles.field}>
                          <span className={styles.fieldLabel}>Customer network</span>
                          <select className={styles.input} value={momoProvider} onChange={event => {
                            setMomoProvider(event.target.value as typeof momoProvider);
                            setConfirmedPayment('');
                          }}>
                            <option value="mtn">MTN</option><option value="atl">ATMoney</option><option value="vod">Telecel</option>
                          </select>
                        </label>
                      </div>
                      <label className={flow.check}>
                        <input type="checkbox" checked={paymentConsented} disabled={!phoneValid || total <= 0}
                          onChange={event => setConfirmedPayment(event.target.checked ? paymentDetails : '')} />
                        <span>Customer agrees to pay <strong>{formatCurrency(total)}</strong>{phoneValid && <> on <strong>+{msisdn}</strong></>} using the selected network.</span>
                      </label>
                      <p className={flow.help}>The customer approves on their phone. Never ask for a PIN.
                        {!customerEmail.trim() && ' The email receipt goes to the store.'}</p>
                    </div>
                  )}
                  {phoneValid && (
                    <label className={flow.check}>
                      <input checked={sendSmsNow} onChange={event => setSendSmsNow(event.target.checked)} type="checkbox" />
                      {requestMomo ? 'Text a confirmation after payment' : 'Text the customer a confirmation now'}
                    </label>
                  )}
                </section>
              )}
            </>}
          </div>
          <footer className={flow.footer}>
            <div className={flow.total} aria-live="polite">
              <span>{itemCount} · {deliveryRequired && delivery.problem ? 'Subtotal' : 'Total'}</span>
              <strong>{formatCurrency(total)}</strong>
            </div>
            {problem && <p role="status">{problem}</p>}
            <div className={flow.actions}>
              <button type="button" className={styles.cancelButton} disabled={isCreating}
                onClick={() => step ? goTo(step - 1) : requestClose()}>
                {step ? <><ChevronLeftIcon size={15} /> Back</> : 'Cancel'}
              </button>
              {step < 2 ? (
                <button key="next" type="button" className={styles.saveButton} disabled={Boolean(problem)}
                  onClick={() => goTo(step + 1)}>
                  Next · {nextLabel} <ArrowRightIcon size={17} />
                </button>
              ) : (
                <button key="save" type="button" className={styles.saveButton} disabled={!canSubmit} onClick={handleCreate}>
                  {isCreating ? (requestMomo ? 'Requesting MoMo…' : 'Saving…') : submitLabel}
                </button>
              )}
            </div>
          </footer>
        </>
      )}
    </dialog>
  );
}
