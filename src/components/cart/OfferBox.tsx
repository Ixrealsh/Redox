'use client';

import { useState } from 'react';
import { formatCurrency } from '@/lib/format';
import { cleanCode, type OfferAnswer } from '@/lib/discounts';
import { useCartStore } from '@/store/cart.store';
import styles from './CartDrawer.module.css';

/** The discount on this order, what is still missing for one, and the place to type a code. */
export function OfferBox({ offer, nudge, codeError, codes }: OfferAnswer & { /** There is a code somebody could have. */ codes: boolean }) {
  const code = useCartStore((state) => state.code);
  const setCode = useCartStore((state) => state.setCode);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const applied = Boolean(code && offer?.code === code);

  return (
    <>
      {/* What comes off by itself is in the totals already. A code, and free delivery to come, are said here. */}
      {offer && (offer.later || applied) && (
        <div className={styles.bulkApplied} role="status">
          ✓ {offer.name}{offer.off > 0 ? <>: you save {formatCurrency(offer.off)}</> : ': it comes off when you choose your delivery'}
          {applied && <button className={styles.offerRemove} onClick={() => setCode('')} type="button">Remove code</button>}
        </div>
      )}
      {nudge && <div className={styles.bulkNudge}>{nudge}</div>}
      {(codes || code) && !applied && (open || code ? (
        <form className={styles.codeForm} onSubmit={(event) => { event.preventDefault(); if (cleanCode(typed)) setCode(cleanCode(typed)); }}>
          <input
            aria-invalid={Boolean(codeError)}
            aria-label="Discount code"
            autoCapitalize="characters"
            autoComplete="off"
            className={styles.input}
            onChange={(event) => { setTyped(event.target.value); if (code) setCode(''); }}
            placeholder="Discount code"
            spellCheck={false}
            value={typed || code}
          />
          <button disabled={!cleanCode(typed)} type="submit">Use</button>
          {codeError && <p role="alert">{codeError}</p>}
        </form>
      ) : (
        <button className={styles.linkButton} onClick={() => setOpen(true)} type="button">Have a discount code?</button>
      ))}
    </>
  );
}
