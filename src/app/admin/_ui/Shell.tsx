'use client';

import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronRightIcon, MenuIcon, PlusIcon, SearchIcon, StorefrontIcon, XIcon } from '@/components/ui/Icons';
import type { SearchHits } from '@/app/api/admin/search/route';
import { describeNewlyPaid, isPaymentCheckDue, ORDER_POLL_MS, PAYMENT_CHECK_STORAGE_KEY, RESYNC_ON_RETURN_MS } from '@/lib/order-auto-sync';
import { orderHref } from '@/lib/order-steps';
import { can, roleLabel, type Staff } from '@/lib/staff-permissions';
import { tourFor } from '@/lib/tours';
import { CHANGED } from './call';
import { useDialog, useRoomAboveKeyboard } from './dialog';
import { HelpIcon, MoonIcon, SignOutIcon, SunIcon } from './icons';
import { findJobs, noteUse, packs, printsSlips, usualJobs, type Job } from './jobs';
import { cx, Face, Thumb, ui } from './kit';
import { OrderActions } from './OrderActions';
import { GROUPS, isHere, mayOpen, type Place } from './places';
import { Sheet } from './Sheet';
import { toast, Toasts } from './toast';
import { showTour, Tour } from './Tour';
import styles from './Shell.module.css';

export type Theme = 'light' | 'dark';

/** Changes the look at once and remembers it on this device for a year. */
function useTheme(first: Theme): [Theme, () => void] {
  const [theme, setTheme] = useState(first);
  return [theme, () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.querySelectorAll('[data-admin]').forEach((element) => element.setAttribute('data-theme', next));
    document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.setAttribute('content', next === 'dark' ? '#18181a' : '#ffffff'));
    document.cookie = `redox_admin_theme=${next}; path=/admin; max-age=31536000; samesite=lax`;
  }];
}

/** The bar steps aside while you read down or type, and comes back as you scroll up. */
function useBarAway(): boolean {
  const [away, setAway] = useState(false);
  useEffect(() => {
    let last = window.scrollY;
    const typing = () => document.activeElement?.matches('input:not([type=checkbox]):not([type=radio]), textarea') ?? false;
    const onScroll = () => {
      const now = window.scrollY;
      if (Math.abs(now - last) < 12) return;
      const end = now + window.innerHeight >= document.documentElement.scrollHeight - 60;
      setAway(typing() || (now > last && now > 120 && !end));
      last = now;
    };
    const onFocus = () => setAway(typing());
    const onBlur = () => window.setTimeout(() => { if (!typing()) setAway(false); }, 80);
    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onBlur);
    return () => {
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onBlur);
    };
  }, []);
  return away;
}

/**
 * Keeps the open screen true without anyone pressing refresh: a few numbers
 * every 30 seconds, and the page itself only when one of them changed.
 */
function useLive(staff: Staff): Record<string, number> {
  const router = useRouter();
  const [counts, setCounts] = useState<Record<string, number>>({});
  const seesOrders = can(staff, 'orders_view');

  useEffect(() => {
    let stamp: string | null = null;
    let since = new Date().toISOString();
    let last = 0;
    let busy = false;

    const look = async () => {
      if (busy || document.visibilityState !== 'visible') return;
      busy = true;
      last = Date.now();
      try {
        if (seesOrders) {
          let checked: number | null = null;
          try { checked = Number(window.localStorage.getItem(PAYMENT_CHECK_STORAGE_KEY)) || null; } catch { /* Storage can be blocked. */ }
          if (isPaymentCheckDue(checked, Date.now())) {
            try { window.localStorage.setItem(PAYMENT_CHECK_STORAGE_KEY, String(Date.now())); } catch { /* As above. */ }
            // Asks Paystack about unpaid checkouts, retries missed texts, books missed riders.
            await fetch('/api/cron/reconcile-payments', { method: 'POST', cache: 'no-store' }).catch(() => null);
          }
        }
        const response = await fetch(`/api/admin/pulse?since=${encodeURIComponent(since)}`, { cache: 'no-store' });
        if (response.status === 401) return window.location.assign('/admin/sign-in');
        if (!response.ok) return;
        const data = await response.json();
        since = data.now;
        setCounts(data.counts);
        if (data.paid.length) toast.ok(describeNewlyPaid(data.paid), { label: 'Open', run: () => router.push(data.paid.length === 1 ? orderHref({ id: data.paid[0].id, number: data.paid[0].orderNumber }) : '/admin/orders?tab=pack') });
        // Someone typing or choosing in a sheet keeps their place; the next look catches up.
        const free = !document.querySelector('dialog[open]') && !document.querySelector('[data-unsaved]');
        if (stamp !== null && stamp !== data.stamp && free) router.refresh();
        if (free || stamp === null) stamp = data.stamp;
      } catch {
        // No connection. The next look tries again.
      } finally {
        busy = false;
      }
    };
    const onReturn = () => { if (Date.now() - last >= RESYNC_ON_RETURN_MS) void look(); };
    void look();
    const timer = window.setInterval(look, ORDER_POLL_MS);
    // Someone just did something here: the numbers follow at once, not half a minute later.
    let soon = 0;
    const onChange = () => { window.clearTimeout(soon); soon = window.setTimeout(look, 700); };
    window.addEventListener(CHANGED, onChange);
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('online', onReturn);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(soon);
      window.removeEventListener(CHANGED, onChange);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('online', onReturn);
    };
  }, [router, seesOrders]);

  return counts;
}

const waiting = (place: Place, counts: Record<string, number>) => (place.counts ?? []).reduce((sum, key) => sum + (counts[key] ?? 0), 0);

export function Shell({ staff, theme: first, children }: { staff: Staff; theme: Theme; children: ReactNode }) {
  const path = usePathname();
  const [menu, setMenu] = useState(false);
  const [finding, setFinding] = useState(false);
  const [theme, flip] = useTheme(first);
  const away = useBarAway();
  useRoomAboveKeyboard();
  const counts = useLive(staff);
  const groups = useMemo(() => GROUPS.map((group) => ({ ...group, places: group.places.filter((place) => mayOpen(staff, place)) })).filter((group) => group.places.length), [staff]);
  const places = groups.flatMap((group) => group.places);

  const sells = can(staff, 'orders_sell');
  const adds = !sells && can(staff, 'products_add');
  // Home, the two busiest places, the main button in the middle, and everything else behind More.
  const daily = places.filter((place) => ['/admin', '/admin/orders', '/admin/products', '/admin/chats'].includes(place.href)).slice(0, sells || adds ? 3 : 4);
  const slots = [...daily.slice(0, 2), ...(sells || adds ? [null] : []), ...daily.slice(2)];
  const hidden = places.filter((place) => !daily.includes(place));
  const behind = hidden.reduce((sum, place) => sum + (place.calm ? 0 : waiting(place, counts)), 0);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      setFinding(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // What someone opens most is what the search box offers them first.
  useEffect(() => { noteUse(path); }, [path]);
  const hasTour = tourFor(path) !== null;

  const signOut = async () => {
    await fetch('/api/admin/logout', { method: 'POST' }).catch(() => null);
    window.location.assign('/admin/sign-in');
  };
  const closeMenu = useCallback(() => setMenu(false), []);

  const nav = (
    <nav aria-label="Admin" data-tour="places">
      {groups.map((group) => (
        <div className={styles.group} key={group.title}>
          <p>{group.title}</p>
          {group.places.map((place) => {
            const on = isHere(path, place.href);
            const count = waiting(place, counts);
            return (
              <Link aria-current={on ? 'page' : undefined} className={cx(styles.place, on && styles.placeOn)} href={place.href} key={place.href} onClick={closeMenu}>
                <place.icon size={20} weight={on ? 'fill' : 'regular'} /><span>{place.label}</span>
                {count > 0 && <small>{count > 99 ? '99+' : count}</small>}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
  const foot = (
    <div className={cx(styles.group, styles.foot)}>
      {hasTour && <button className={styles.place} data-tour="help" onClick={() => { closeMenu(); window.setTimeout(showTour, 60); }} type="button"><HelpIcon /><span>Show me how</span></button>}
      <a className={styles.place} href="/" rel="noopener" target="_blank"><StorefrontIcon size={20} /><span>See the shop</span></a>
      <button className={styles.place} onClick={flip} type="button">{theme === 'dark' ? <SunIcon /> : <MoonIcon />}<span>{theme === 'dark' ? 'Light look' : 'Dark look'}</span></button>
      <button className={styles.place} onClick={signOut} type="button"><SignOutIcon /><span>Sign out</span></button>
    </div>
  );
  const brand = <Link className={styles.brand} href="/admin"><Image alt="" height={30} src="/icon1?brand=2" unoptimized width={30} /><b>REDOX</b><span>Admin</span></Link>;

  return (
    <div className={styles.shell}>
      <aside className={styles.side}>
        {brand}
        <button aria-haspopup="dialog" className={styles.find} data-tour="find" onClick={() => setFinding(true)} type="button"><SearchIcon size={18} /><span>Find anything</span><kbd>Ctrl K</kbd></button>
        {nav}
        {foot}
      </aside>
      <header className={styles.bar}>
        {brand}
        <div className={styles.barSide}>
          {hasTour && <button aria-label="Show me how" className={ui.icon} data-tour="help" onClick={showTour} type="button"><HelpIcon size={22} /></button>}
          <button aria-haspopup="dialog" aria-label="Find anything" className={ui.icon} data-tour="find" onClick={() => setFinding(true)} type="button"><SearchIcon size={22} /></button>
          <Link aria-label="Your account" className={styles.me} href="/admin/settings"><Face name={staff.name} /></Link>
        </div>
      </header>

      <div className={styles.main}>{children}</div>

      {/* Taking a sale has its own bar at the bottom. */}
      {path !== '/admin/orders/new' && <nav aria-label="Daily places" className={cx(styles.dock, away && styles.away)} data-tour="places">
        {slots.map((place) => {
          if (!place) {
            const target = sells ? { href: '/admin/orders/new', label: 'New sale' } : { href: '/admin/products/new', label: 'Add' };
            return <Link className={cx(styles.slot, styles.slotMain)} href={target.href} key="main"><PlusIcon size={20} />{target.label}</Link>;
          }
          const on = isHere(path, place.href) && path !== '/admin/products/new';
          const count = waiting(place, counts);
          return (
            <Link aria-current={on ? 'page' : undefined} className={cx(styles.slot, on && styles.slotOn)} href={place.href} key={place.href}>
              <place.icon size={22} weight={on ? 'fill' : 'regular'} />{place.label}
              {count > 0 && <span className={styles.dot}>{count > 99 ? '99+' : count}</span>}
            </Link>
          );
        })}
        <button aria-haspopup="dialog" className={cx(styles.slot, hidden.some((place) => isHere(path, place.href)) && styles.slotOn)} onClick={() => setMenu(true)} type="button"><MenuIcon size={22} />More{behind > 0 && <span className={styles.dot}>{behind > 99 ? '99+' : behind}</span>}</button>
      </nav>}

      {menu && (
        <Sheet onClose={closeMenu} title={<>{staff.name}{staff.name !== roleLabel(staff) && <> <span className={ui.tag}>{roleLabel(staff)}</span></>}</>}>
          <div style={{ marginInline: -12 }}>{nav}<div style={{ height: 14 }} />{foot}</div>
        </Sheet>
      )}
      {finding && <Finder onClose={() => setFinding(false)} staff={staff} />}
      <Tour had={staff.tours} />
      <Toasts />
    </div>
  );
}

/** "print 1200" is about order 1200. */
const withoutVerb = (text: string) => text.replace(/^(?:print|slip|receipt|open|find|order)\s+(?=\S)/i, '');

/** One box that finds any order, product or job. Whole screen on phones, a window on computers. */
function Finder({ staff, onClose }: { staff: Staff; onClose: () => void }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const turn = useRef(0);
  const [text, setText] = useState('');
  const [hits, setHits] = useState<SearchHits | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const [usual] = useState(() => usualJobs(staff));

  useDialog(dialog);

  const query = withoutVerb(text.trim());
  useEffect(() => {
    const mine = ++turn.current;
    if (query.length < 2) return;
    const timer = window.setTimeout(async () => {
      setState('busy');
      try {
        const response = await fetch(`/api/admin/search?q=${encodeURIComponent(query)}`, { cache: 'no-store' });
        const data = await response.json();
        // Only the newest search may answer.
        if (mine !== turn.current) return;
        if (!response.ok) throw new Error();
        setHits(data);
        setState('idle');
      } catch {
        if (mine === turn.current) setState('failed');
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  const shown = query.length < 2 ? null : hits;
  const jobs = findJobs(staff, text);
  const first = jobs[0] ?? shown?.orders[0] ?? shown?.products[0];
  const jobList = (title: string, list: Job[]) => (
    <section>
      <h3>{title}</h3>
      {list.map((job) => <Link className={cx(styles.hit, styles.job)} href={job.href} key={job.label} onClick={() => { if (job.href.includes('?')) noteUse(job.href); }}><span className={ui.rowMain}>{job.label}</span><ChevronRightIcon color="var(--ink-3)" size={15} /></Link>)}
    </section>
  );
  return (
    <dialog aria-label="Find anything" className={styles.searchBox} onCancel={(event) => { event.preventDefault(); onClose(); }} onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }} ref={dialog}>
      <form className={styles.searchHead} onSubmit={(event) => { event.preventDefault(); if (first && (jobs.length || state === 'idle')) { onClose(); router.push(first.href); } }} role="search">
        <SearchIcon size={20} />
        <input aria-label="Find anything" autoComplete="off" autoFocus enterKeyHint="go" onChange={(event) => setText(event.target.value.slice(0, 100))} placeholder="Order, name, phone, product or job" type="search" value={text} />
        <button aria-label="Close search" className={ui.icon} onClick={onClose} type="button"><XIcon size={20} /></button>
      </form>
      <div aria-live="polite" className={cx(styles.searchList, state === 'busy' && shown && styles.busy)} onClick={(event) => { if ((event.target as Element).closest('a, button')) onClose(); }}>
        {query.length < 2 && jobList('Quick jobs', usual)}
        {query.length >= 2 && jobs.length > 0 && jobList('Jobs', jobs)}
        {query.length < 2 ? null : state === 'failed' ? <p>The search did not work. Check your internet and try again.</p>
          : !shown ? <p>Searching…</p>
          : !first ? <p>Nothing found for “{query}”. Check the spelling, or try fewer words.</p>
          : (['orders', 'products'] as const).map((key) => shown[key].length > 0 && (
            <section key={key}>
              <h3>{key === 'orders' ? 'Orders' : 'Products'}</h3>
              {shown[key].map((hit) => (
                <div className={ui.beside} key={hit.id}>
                  <Link className={cx(ui.row, styles.hit)} href={hit.href}>
                    <Thumb size={48} src={hit.photo} />
                    <span className={ui.rowMain}><span className={ui.rowTitle}>{hit.title}</span><span className={ui.rowText}>{hit.detail}</span></span>
                  </Link>
                  {hit.quick && <div className={ui.actions}><OrderActions may={{ pack: packs(staff), print: printsSlips(staff) }} order={hit.quick} slipOnly texts={false} /></div>}
                </div>
              ))}
            </section>
          ))}
      </div>
    </dialog>
  );
}
