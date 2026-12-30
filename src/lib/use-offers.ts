'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { OfferAnswer, ShopOffer } from '@/lib/discounts';
import { formatGhanaPhone, isValidGhanaPhone } from '@/lib/phone';
import { useCartStore, type CartItem } from '@/store/cart.store';

/** The shop's running discounts, asked for once and shared by every card on the page. */
interface ShopOffers { offers: ShopOffer[]; codes: boolean; loaded: boolean }

const NONE: ShopOffers = { offers: [], codes: false, loaded: false };
let shop = NONE;
let askedAt = 0;
const listeners = new Set<() => void>();

function load() {
  if (Date.now() - askedAt < 60_000) return;
  askedAt = Date.now();
  void fetch('/api/offers')
    .then(async (response) => (response.ok ? response.json() : Promise.reject(new Error('unavailable'))))
    .then((data) => { shop = { offers: Array.isArray(data?.offers) ? data.offers : [], codes: Boolean(data?.codes), loaded: true }; })
    .catch(() => { shop = { ...shop, loaded: true }; })
    .finally(() => listeners.forEach((listener) => listener()));
}

export function useShopOffers(): ShopOffers {
  const value = useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => shop, () => NONE);
  useEffect(load, []);
  return value;
}

const NOTHING: OfferAnswer = { offer: null, nudge: null, codeError: null };
/** What the bag knew last. The checkout starts from it, so the price never jumps on the way there. */
let lately: { basket: string; key: string; result: OfferAnswer } | null = null;

/**
 * What this basket gets, from the server's own prices. Checkout works it out
 * once more, and asks the customer again when it is not what they saw.
 */
export function useOffer(items: CartItem[], { phone = '', fee, active }: { phone?: string; /** null until the delivery is chosen. */ fee: number | null; active: boolean }) {
  const { offers, codes, loaded } = useShopOffers();
  const code = useCartStore((state) => state.code);
  // The server said something new at the payment: from then on it is asked every time.
  const [told, setTold] = useState(false);
  const known = isValidGhanaPhone(formatGhanaPhone(phone)) ? phone : undefined;
  const lines = items.map(({ productSlug, color, size, quantity }) => ({ productSlug, color, size, quantity }));
  const basket = JSON.stringify([lines, code]);
  const [answer, setAnswer] = useState(() => (lately?.basket === basket ? lately : null));
  const key = active && items.length && (told || offers.length || codes || code) ? JSON.stringify({ items: lines, phone: known, code: code || undefined, deliveryFee: fee }) : '';

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    let gone = false;
    const finish = (result: OfferAnswer) => { if (gone) return; lately = { basket, key, result }; setAnswer(lately); };
    const timer = window.setTimeout(() => {
      const late = window.setTimeout(() => controller.abort(), 8000);
      fetch('/api/offers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: key, signal: controller.signal })
        .then(async (response) => {
          const data = await response.json().catch(() => null);
          finish(response.ok && data ? data : { ...NOTHING, codeError: response.status === 429 ? data?.error ?? null : null });
        })
        // Without an answer nothing is promised. The payment step still gives what is due.
        .catch(() => finish(NOTHING))
        .finally(() => window.clearTimeout(late));
    }, 220);
    return () => { gone = true; window.clearTimeout(timer); controller.abort(); };
  }, [key, basket]);

  /** Puts what the payment step said on the screen, for exactly this basket. */
  const correct = (result: OfferAnswer) => {
    setTold(true);
    askedAt = 0;
    load();
    if (key) setAnswer({ basket, key, result });
  };

  return { ...(key ? answer?.result ?? NOTHING : NOTHING), ready: key ? answer?.key === key : loaded || !active, codes, correct };
}
