'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ShareIcon } from '@/components/ui/Icons';
import { cedis } from '@/lib/activity';
import { discountWords, type DiscountState } from '@/lib/discounts';
import type { DiscountRow } from '@/lib/discounts-db';
import { call } from '../../_ui/call';
import { EditIcon } from '../../_ui/icons';
import { cx, ui, until, when } from '../../_ui/kit';
import { toast } from '../../_ui/toast';
import { ShareSheet } from './Share';
import styles from './Discounts.module.css';

const GROUPS: Array<[state: DiscountState, title: string]> = [['running', 'Running now'], ['soon', 'Starts by itself'], ['off', 'Switched off'], ['ended', 'Over']];

/** "Ends Sunday…", or why it is over. */
function timing({ state, startsAt, endsAt, maxUses, uses }: DiscountRow, now: Date): string {
  if (state === 'soon') return `Starts ${when(startsAt!, now)}`;
  if (state === 'ended') return maxUses !== null && uses >= maxUses ? 'All used' : `Ended ${until(endsAt!, now)}`;
  return endsAt ? `Ends ${until(endsAt, now)}` : 'No end';
}

export function DiscountList({ discounts, figures, texts, share, now }: { discounts: DiscountRow[]; /** May see money. */ figures: boolean; texts: boolean; /** One that was just saved: offer to tell people. */ share: number | null; now: string }) {
  const router = useRouter();
  const at = new Date(now);
  const [sharing, setSharing] = useState<DiscountRow | null>(() => discounts.find(({ id, state }) => id === share && (state === 'running' || state === 'soon')) ?? null);
  // The switch answers the finger at once; the page follows.
  const [flipped, setFlipped] = useState<Record<number, boolean>>({});
  const [seen, setSeen] = useState(discounts);
  if (seen !== discounts) { setSeen(discounts); setFlipped({}); }

  const flip = async (discount: DiscountRow) => {
    const on = !(flipped[discount.id] ?? discount.isOn);
    setFlipped((all) => ({ ...all, [discount.id]: on }));
    try {
      await call('/api/admin/discounts', 'POST', { action: 'switch', id: discount.id, on });
      toast.ok(on ? `“${discount.name}” is on` : `“${discount.name}” is off`);
    } catch (error) {
      setFlipped((all) => ({ ...all, [discount.id]: discount.isOn }));
      toast.bad(error);
    }
    router.refresh();
  };

  return (
    <>
      {GROUPS.map(([state, title]) => {
        const rows = discounts.filter((discount) => discount.state === state);
        return rows.length > 0 && (
          <section aria-label={title} className={styles.group} key={state}>
            <div className={ui.sectionTitle}><h2>{title}</h2></div>
            <ul className={cx(ui.panel, ui.rows)}>
              {rows.map((discount) => {
                const on = flipped[discount.id] ?? discount.isOn;
                return (
                  <li className={ui.beside} key={discount.id}>
                    <Link className={ui.row} data-tour="discount-row" href={`/admin/discounts/${discount.id}`}>
                      <span className={ui.rowMain}>
                        <span className={cx(ui.rowTitle, ui.twoLines)}>{discount.name}</span>
                        <span className={cx(ui.rowText, ui.rowWrap)}>{discountWords(discount.rule)}</span>
                        <span className={ui.rowMeta}>
                          {discount.code && <span className={styles.code}>{discount.code}</span>}
                          <span>{timing(discount, at)}</span>
                          <span>{discount.maxUses !== null ? `Used ${discount.uses.toLocaleString('en-GH')} of ${discount.maxUses.toLocaleString('en-GH')}` : discount.uses === 0 ? 'Not used yet' : `Used ${discount.uses === 1 ? 'once' : `${discount.uses.toLocaleString('en-GH')} times`}`}{figures && discount.given > 0 && `, gave ${cedis(discount.given)}`}</span>
                          <span className={styles.edit}><EditIcon size={16} />Edit</span>
                        </span>
                      </span>
                    </Link>
                    <div className={cx(ui.actions, styles.actions)}>
                      {(state === 'running' || state === 'soon') && <button aria-label={`Tell people about ${discount.name}`} className={ui.icon} data-tour="discount-share" onClick={() => setSharing(discount)} type="button"><ShareIcon size={20} /></button>}
                      {state !== 'ended' && <button aria-checked={on} aria-label={`${discount.name} is on`} className={cx(ui.switchRow, styles.toggle)} data-tour="discount-switch" onClick={() => void flip(discount)} role="switch" type="button"><span className={ui.switch} /></button>}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {sharing && <ShareSheet discount={sharing} onClose={() => { setSharing(null); if (share) router.replace('/admin/discounts', { scroll: false }); }} texts={texts} />}
    </>
  );
}
