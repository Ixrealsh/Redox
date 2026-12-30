'use client';

import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { XIcon } from '@/components/ui/Icons';
import { NO_TOURS, TOURS, tourFor, type TourKey, type TourStop } from '@/lib/tours';
import { call } from './call';
import { cx, ui } from './kit';
import { toast } from './toast';
import styles from './Tour.module.css';

type Ask = { tour?: TourKey; byHand: boolean };
const EVENT = 'redox:tour';
const EDGE = 16;
/** How often it looks again when a page is still loading its parts: every quarter of a second, up to four seconds. */
const LOOKS = 16;

/** "Show me how": this page's tour, as often as someone wants it. */
export const showTour = () => window.dispatchEvent(new CustomEvent<Ask>(EVENT, { detail: { byHand: true } }));
/** A part of a page that opened later may have its own tour. It starts only if this person never had it. */
export const offerTour = (tour: TourKey) => window.dispatchEvent(new CustomEvent<Ask>(EVENT, { detail: { tour, byHand: false } }));

/** The part a stop is about, if it is on this screen. The phone and the computer have their own of some. */
const partOf = (stop: TourStop): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>(`[data-tour~="${stop.at}"]`)].find((part) => (part.checkVisibility?.() ?? true) && part.getBoundingClientRect().width > 0) ?? null;

/** Bars that stay on the screen are already in view; only the page itself is scrolled. */
function staysPut(part: HTMLElement): boolean {
  for (let element: HTMLElement | null = part; element; element = element.parentElement) if (['fixed', 'sticky'].includes(getComputedStyle(element).position)) return true;
  return false;
}

type Spot = { ring: { left: number; top: number; width: number; height: number }; card: { left: number; top: number; width: number } };

/** Where the light falls and where the card fits beside it. */
function measure(part: HTMLElement, card: HTMLElement): Spot {
  const [wide, high] = [window.innerWidth, window.innerHeight];
  const box = part.getBoundingClientRect();
  const left = Math.max(4, box.left - 6);
  const top = Math.max(4, box.top - 6);
  const ring = { left, top, width: Math.min(wide - 4, box.right + 6) - left, height: Math.max(24, Math.min(high - 4, box.bottom + 6) - top) };
  const width = Math.min(340, wide - EDGE * 2);
  const tall = card.offsetHeight;
  const under = ring.top + ring.height + 14;
  const beside = ring.left + ring.width + 14;
  const inside = (value: number, most: number) => Math.max(EDGE, Math.min(value, most));
  if (under + tall + EDGE <= high) return { ring, card: { left: inside(ring.left, wide - width - EDGE), top: under, width } };
  if (ring.top - 14 - tall >= EDGE) return { ring, card: { left: inside(ring.left, wide - width - EDGE), top: ring.top - 14 - tall, width } };
  // Taller than the space above and below it: next to it, or over its lower end.
  if (beside + width + EDGE <= wide) return { ring, card: { left: beside, top: inside(ring.top + 40, high - tall - EDGE), width } };
  return { ring, card: { left: inside(ring.left, wide - width - EDGE), top: high - tall - EDGE, width } };
}

/**
 * Shows someone around the page they are on: the light falls on one part at a
 * time, with one sentence about it. The harder pages do it by themselves the
 * first time a person opens them.
 */
export function Tour({ had }: { had: string[] }) {
  const path = usePathname();
  const [seen, setSeen] = useState(() => new Set(had));
  const [on, setOn] = useState<{ tour: TourKey; stops: TourStop[] } | null>(null);
  const latest = useRef(seen);
  const again = useRef(0);
  useEffect(() => { latest.current = seen; }, [seen]);

  const start = useCallback(({ tour, byHand }: { tour: TourKey | null; byHand: boolean }) => {
    window.clearTimeout(again.current);
    if (!tour || (!byHand && (latest.current.has(tour) || latest.current.has(NO_TOURS) || !TOURS[tour].auto))) return;
    const look = (left: number) => {
      // Someone already busy in a sheet or typing is left alone; the page offers it again next time.
      if (document.querySelector('dialog[open]') || (!byHand && (document.activeElement?.matches('input, textarea, select') || document.visibilityState !== 'visible'))) return;
      const stops = TOURS[tour].stops.filter(partOf);
      if (stops.length) setOn({ tour, stops });
      else if (left) again.current = window.setTimeout(() => look(left - 1), 250);
      else if (byHand) toast.ok('Nothing to show here yet');
    };
    look(LOOKS);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => start({ tour: tourFor(path), byHand: false }), 900);
    return () => { window.clearTimeout(timer); window.clearTimeout(again.current); };
  }, [path, start]);

  useEffect(() => {
    const onAsk = (event: Event) => {
      const { tour, byHand } = (event as CustomEvent<Ask>).detail;
      // A page can say which of its tours fits what is open right now.
      const here = document.querySelector<HTMLElement>('[data-tour-now]')?.dataset.tourNow as TourKey | undefined;
      if (byHand) return start({ tour: here ?? tourFor(window.location.pathname), byHand });
      window.setTimeout(() => start({ tour: tour ?? null, byHand }), 500);
    };
    window.addEventListener(EVENT, onAsk);
    return () => window.removeEventListener(EVENT, onAsk);
  }, [start]);

  const remember = useCallback((tour: string) => {
    setSeen((current) => new Set(current).add(tour));
    void call('/api/admin/me', 'PATCH', { action: 'tour', tour }).catch(() => undefined);
  }, []);
  const close = useCallback((finished: boolean) => {
    if (!on) return;
    setOn(null);
    const first = !seen.has(on.tour);
    if (first) remember(on.tour);
    if (first && !finished) toast.ok('“Show me how” brings it back', { label: 'Stop all tours', run: () => { remember(NO_TOURS); toast.ok('No more tours by themselves'); } });
  }, [on, remember, seen]);

  return on && <Guide close={close} key={on.tour} stops={on.stops} />;
}

function Guide({ stops, close }: { stops: TourStop[]; close: (finished: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState(0);
  const [spot, setSpot] = useState<Spot | null>(null);
  const stop = stops[at]!;
  const last = at === stops.length - 1;

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useLayoutEffect(() => {
    const part = partOf(stop);
    // It went away while the tour was open (a refresh, a sheet): go on without it.
    if (!part) { const gone = window.setTimeout(() => (last ? close(true) : setAt((current) => current + 1)), 0); return () => window.clearTimeout(gone); }
    if (!staysPut(part)) part.scrollIntoView({ block: part.offsetHeight > window.innerHeight * 0.4 ? 'start' : 'center', behavior: 'instant' });
    const place = () => { if (card.current && part.isConnected) setSpot(measure(part, card.current)); };
    place();
    // Bars that slide and photos that load move things for a moment after a step.
    const timers = [80, 260, 600, 1200].map((ms) => window.setTimeout(place, ms));
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    next.current?.focus({ preventScroll: true });
    return () => {
      timers.forEach(window.clearTimeout);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [close, last, stop]);

  const step = (by: 1 | -1) => (by === 1 && last ? close(true) : setAt((current) => Math.max(0, current + by)));

  return (
    <dialog
      aria-describedby="tour-text"
      aria-labelledby="tour-title"
      className={styles.tour}
      onCancel={(event) => { event.preventDefault(); close(false); }}
      onKeyDown={(event) => { if (event.key === 'ArrowRight') step(1); else if (event.key === 'ArrowLeft') step(-1); }}
      ref={dialog}
    >
      <span aria-hidden="true" className={styles.ring} style={spot?.ring} />
      <div className={styles.card} ref={card} style={spot ? spot.card : { visibility: 'hidden' }}>
        <div className={styles.head}>
          <span>{at + 1} of {stops.length}</span>
          <button aria-label="Close the tour" className={ui.icon} onClick={() => close(false)} type="button"><XIcon size={18} /></button>
        </div>
        <div aria-live="polite">
          <h2 id="tour-title">{stop.title}</h2>
          <p id="tour-text">{stop.text}</p>
        </div>
        <div className={styles.foot}>
          {at > 0 ? <button className={cx(ui.btn, ui.quiet, ui.small)} onClick={() => step(-1)} type="button">Back</button> : <span />}
          <button className={cx(ui.btn, ui.main, ui.small)} onClick={() => step(1)} ref={next} type="button">{last ? 'Got it' : 'Next'}</button>
        </div>
      </div>
    </dialog>
  );
}
