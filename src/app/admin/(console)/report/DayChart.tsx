'use client';

import { useState } from 'react';
import { cedis } from '@/lib/activity';
import { cx } from '../../_ui/kit';
import styles from './Report.module.css';

const short = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
const long = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);
/** 1,840 → 2,000: a round top line above the highest day. */
function roundUp(value: number): number {
  const unit = 10 ** Math.floor(Math.log10(Math.max(value, 1)));
  return ([1, 1.5, 2, 3, 4, 5, 7.5, 10].find((step) => step * unit >= value) ?? 10) * unit;
}

/** Money in, day by day. Days with no sales are drawn as the nothing they were. */
export function DayChart({ days, count, today }: { days: { day: string; money: number }[]; count: number; today: string }) {
  const [at, setAt] = useState<number | null>(null);
  const money = new Map(days.map((entry) => [entry.day, entry.money]));
  const bars = Array.from({ length: count }, (_, index) => {
    const day = new Date(dateOf(today).getTime() - (count - 1 - index) * 86_400_000).toISOString().slice(0, 10);
    return { day, money: money.get(day) ?? 0 };
  });
  const top = roundUp(Math.max(...bars.map((bar) => bar.money)));
  const best = bars.reduce((a, b) => (b.money > a.money ? b : a));
  const shown = at === null ? best : bars[at]!;

  return (
    <figure>
      <figcaption className={styles.caption}>
        <h2 id="days">Money in, day by day</h2>
        <p aria-live="polite"><b>{cedis(Math.round(shown.money))}</b> {at === null ? `Best day, ${short.format(dateOf(shown.day))}` : long.format(dateOf(shown.day))}</p>
      </figcaption>
      <div className={styles.plot} onPointerLeave={() => setAt(null)}>
        <span className={styles.top}>{cedis(top)}</span>
        <div className={styles.bars} style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}>
          {bars.map((bar, index) => (
            <button aria-label={`${long.format(dateOf(bar.day))}: ${cedis(Math.round(bar.money))}`} className={cx(styles.slot, at !== null && at !== index && styles.dim)} key={bar.day} onBlur={() => setAt(null)} onClick={() => setAt(index)} onFocus={() => setAt(index)} onPointerEnter={() => setAt(index)} type="button">
              <i style={{ height: `${(bar.money / top) * 100}%` }} />
            </button>
          ))}
        </div>
      </div>
      <div className={styles.axis}><span>{short.format(dateOf(bars[0]!.day))}</span><span>Today</span></div>
      <details className={styles.table}>
        <summary>See it as a list</summary>
        <table><tbody>{[...bars].reverse().map((bar) => <tr key={bar.day}><th scope="row">{long.format(dateOf(bar.day))}</th><td>{cedis(Math.round(bar.money))}</td></tr>)}</tbody></table>
      </details>
    </figure>
  );
}
