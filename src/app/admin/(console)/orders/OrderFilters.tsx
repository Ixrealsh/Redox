'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTransition } from 'react';
import { cx, ui } from '../../_ui/kit';

const DATES = [['', 'Any day'], ['today', 'Today'], ['yesterday', 'Yesterday'], ['last7', 'Last 7 days'], ['month', 'This month'], ['day', 'Pick a day…'], ['problem', 'With a problem']] as const;
const FROM = [['', 'From anywhere'], ['website', 'Website'], ['person', 'In person'], ['whatsapp', 'WhatsApp']] as const;
const PAID = [['', 'Any payment'], ['yes', 'Paid'], ['no', 'Not paid'], ['back', 'Refunded']] as const;
const SORT = [['', 'Newest first'], ['work', 'Work first'], ['oldest', 'Oldest first'], ['highest', 'Biggest first']] as const;
/** Orders to pack start with whoever paid first. */
const PACK_SORT = [['', 'Oldest first'], ['newest', 'Newest first'], ['highest', 'Biggest first']] as const;

/** Four small pickers that say what they do. The phone's own list opens for each. */
export function OrderFilters({ people }: { people: { id: string; name: string }[] }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const [busy, start] = useTransition();
  const at = (key: string) => params.get(key) ?? '';
  const set = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries({ ...changes, page: '' })) if (value) next.set(key, value); else next.delete(key);
    start(() => router.replace(`${path}?${next}`, { scroll: false }));
  };
  const pick = (key: string, label: string, options: ReadonlyArray<readonly [string, string]>, first = '') => (
    <select aria-label={label} className={cx(ui.chip, at(key) !== first && ui.chipOn)} key={key} onChange={(event) => set({ [key]: event.target.value })} value={at(key)}>
      {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
    </select>
  );

  return (
    <div className={cx(ui.rail, ui.filters)} style={{ opacity: busy ? 0.6 : 1 }}>
      <select aria-label="Which day" className={cx(ui.chip, at('date') && ui.chipOn)} onChange={(event) => set({ date: event.target.value, day: event.target.value === 'day' ? new Date().toISOString().slice(0, 10) : '' })} value={at('date')}>
        {DATES.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
      {at('date') === 'day' && <input aria-label="Day" className={ui.chip} max={new Date().toISOString().slice(0, 10)} onChange={(event) => event.target.value && set({ day: event.target.value })} type="date" value={at('day')} />}
      {pick('from', 'Where it came from', FROM)}
      {pick('paid', 'Payment', PAID)}
      {people.length > 1 && pick('who', 'Who recorded it', [['', 'By anyone'], ...people.map((person) => [person.id, person.name] as const)])}
      {pick('sort', 'Order of the list', at('tab') === 'pack' ? PACK_SORT : SORT)}
    </div>
  );
}
