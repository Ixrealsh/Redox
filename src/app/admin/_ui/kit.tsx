import Image from 'next/image';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ChevronRightIcon, SearchIcon } from '@/components/ui/Icons';
import type { Tone } from '@/lib/order-steps';
import { BackIcon } from './icons';
import ui from './ui.module.css';

/** Small parts every admin screen shares. They work on the server and in the browser. */

export { ui };
export const cx = (...names: Array<string | false | null | undefined>) => names.filter(Boolean).join(' ');

const TONE: Record<Tone, string> = { todo: ui.todo, moving: ui.moving, good: ui.good, bad: ui.bad, off: ui.off };

/** Plain words with one small dot of colour. */
export const Status = ({ label, tone, className }: { label: string; tone: Tone; className?: string }) => <span className={cx(ui.status, TONE[tone], className)}>{label}</span>;

export function Thumb({ src, size = 60 }: { src: string | null; size?: number }) {
  return (
    <span className={ui.thumb} style={size === 60 ? undefined : { width: Math.round(size * 0.8), height: size }}>
      {src && <Image alt="" fill sizes={`${size}px`} src={src} />}
    </span>
  );
}

export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]!.toUpperCase()).join('') || '?';
export const Face = ({ name }: { name: string }) => <span aria-hidden="true" className={ui.face}>{initials(name)}</span>;

export function PageTitle({ children, hint, action }: { children: ReactNode; hint?: ReactNode; action?: ReactNode }) {
  return (
    <header>
      <div className={ui.title}><h1>{children}</h1>{action}</div>
      {hint && <p className={ui.hint}>{hint}</p>}
    </header>
  );
}

/** The top of a screen you go into and come back from. */
export function PageTop({ title, back, action }: { title: ReactNode; back: { href: string; label: string }; action?: ReactNode }) {
  return (
    <header className={ui.top}>
      <Link aria-label={`Back to ${back.label}`} className={ui.back} href={back.href}><BackIcon size={21} /></Link>
      <h1>{title}</h1>
      {action}
    </header>
  );
}

/** One part of a page: a title, and its own things under it. */
export function Block({ title, hint, action, children, className, tour }: { title: string; hint?: ReactNode; action?: ReactNode; children?: ReactNode; className?: string; /** Its name in the page tour (lib/tours.ts). */ tour?: string }) {
  return (
    <section aria-label={title} className={cx(ui.block, className)} data-tour={tour}>
      <div className={ui.blockHead}>
        <div><h2>{title}</h2>{hint && <p className={ui.blockHint}>{hint}</p>}</div>
        {action}
      </div>
      {children && <div className={ui.blockBody}>{children}</div>}
    </section>
  );
}

/** "Label   value" lines. Empty ones are left out. */
export function Facts({ rows, className }: { rows: Array<[label: string, value: ReactNode]>; className?: string }) {
  const shown = rows.filter(([, value]) => value !== null && value !== undefined && value !== '' && value !== false);
  if (!shown.length) return null;
  return <dl className={cx(ui.facts, className)}>{shown.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export function Field({ label, id, help, wrong, children }: { label: string; id?: string; help?: ReactNode; wrong?: string | null; children: ReactNode }) {
  return (
    <div className={ui.field}>
      <label className={ui.label} htmlFor={id}>{label}</label>
      {children}
      {wrong ? <p className={ui.wrong} role="alert">{wrong}</p> : help && <p className={ui.help}>{help}</p>}
    </div>
  );
}

export const withParams = (path: string, params: Record<string, string | number | undefined | null>) => {
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value !== undefined && value !== null && value !== '').map(([key, value]) => [key, String(value)]));
  return query.size ? `${path}?${query}` : path;
};

export function Tabs({ tabs, on, href, label, tour }: { tabs: ReadonlyArray<{ key: string; label: string; count?: number }>; on: string; href: (key: string) => string; label: string; tour?: string }) {
  return (
    <nav aria-label={label} className={cx(ui.rail, ui.tabs)} data-tour={tour}>
      {tabs.map((tab) => (
        <Link aria-current={on === tab.key ? 'page' : undefined} className={cx(ui.tab, on === tab.key && ui.tabOn)} href={href(tab.key)} key={tab.key} scroll={false}>
          {tab.label}{tab.count !== undefined && <small>{tab.count.toLocaleString('en-GH')}</small>}
        </Link>
      ))}
    </nav>
  );
}

/** A plain form: the words are in the address, so a search can be shared or opened again. */
export function SearchForm({ action, value, placeholder, keep = {} }: { action: string; value: string; placeholder: string; keep?: Record<string, string | undefined> }) {
  return (
    <form action={action} className={cx(ui.search, ui.mt)} role="search">
      {Object.entries(keep).map(([name, entry]) => entry && <input key={name} name={name} type="hidden" value={entry} />)}
      <SearchIcon size={19} />
      <input aria-label={placeholder} autoComplete="off" className={ui.input} defaultValue={value} enterKeyHint="search" key={value} name="q" placeholder={placeholder} type="search" />
    </form>
  );
}

export function Pager({ page, pages, href }: { page: number; pages: number; href: (page: number) => string }) {
  if (pages <= 1) return null;
  const button = cx(ui.btn, ui.quiet, ui.small);
  return (
    <nav aria-label="Pages" className={ui.pager}>
      {page > 1 ? <Link className={button} href={href(page - 1)}>Newer</Link> : <span />}
      <span>Page {page} of {pages}</span>
      {page < pages ? <Link className={button} href={href(page + 1)}>Older</Link> : <span />}
    </nav>
  );
}

/** A row that leads somewhere. */
export function LinkRow({ href, title, detail, count, hot }: { href: string; title: ReactNode; detail?: ReactNode; count?: number; hot?: boolean }) {
  return (
    <Link className={ui.row} href={href}>
      <span className={ui.rowMain}><span className={ui.rowTitle}>{title}</span>{detail && <span className={cx(ui.rowText, ui.rowWrap)}>{detail}</span>}</span>
      {count !== undefined && <span className={cx(ui.count, hot && ui.countHot)}>{count}</span>}
      <ChevronRightIcon color="var(--ink-3)" size={15} />
    </Link>
  );
}

// ── Times and money ───────────────────────────────────────────────

const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Accra', day: 'numeric', month: 'short' });
const dayYear = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Accra', day: 'numeric', month: 'short', year: 'numeric' });
const time = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Accra', hour: 'numeric', minute: '2-digit', hour12: true });
const dayKey = (date: Date) => date.toISOString().slice(0, 10);

/** "Today, 3:42 PM", "Yesterday, 9:10 AM", "24 Dec, 1:05 PM". Ghana keeps UTC all year. */
export function when(value: string, now = new Date()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const label = dayKey(date) === dayKey(now) ? 'Today' : dayKey(date) === dayKey(new Date(now.getTime() - 86_400_000)) ? 'Yesterday' : (date.getUTCFullYear() === now.getUTCFullYear() ? day : dayYear).format(date);
  return `${label}, ${time.format(date).toLowerCase()}`;
}

export const onDay = (value: string) => dayYear.format(new Date(value));
/** The end of a day needs no clock: "6 Jan 2027". Any other moment does. */
export const until = (value: string, now?: Date) => (value.slice(11, 16) === '23:59' ? onDay(value) : when(value, now));
