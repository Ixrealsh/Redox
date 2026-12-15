'use client';

import { useCallback, useEffect, useState } from 'react';
import { CheckIcon } from '@/components/ui/Icons';
import { formatCurrency } from '@/lib/format';
import type { RelayLandmarkOption } from '@/lib/relay-shared';
import styles from './CartDrawer.module.css';

interface RelayLandmarksProps {
  area: string;
  picked: RelayLandmarkOption | null;
  townPrice: number;
  onPick: (landmark: RelayLandmarkOption | null) => void;
}

/** Enough to recognise one at a glance; the rest are a tap away. */
const FIRST_SHOWN = 6;
/** A dropped request is retried once on its own before the customer is asked. */
const AUTO_RETRY_MS = 1500;

const same = (a: RelayLandmarkOption, b: RelayLandmarkOption) => a.name === b.name && a.lat === b.lat && a.lng === b.lng;

type LoadState =
  | { status: 'loading' }
  | { status: 'done'; landmarks: RelayLandmarkOption[]; attribution: string }
  | { status: 'error' };

async function loadLandmarks(area: string, signal: AbortSignal) {
  const response = await fetch(`/api/relay/landmarks?area=${encodeURIComponent(area)}`, { signal });
  const data = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(data?.landmarks)) throw new Error('landmarks unavailable');
  return { landmarks: data.landmarks as RelayLandmarkOption[], attribution: typeof data.attribution === 'string' ? data.attribution : '' };
}

/**
 * The Nearby Landmark choices, fetched from Relay as soon as a town is chosen.
 * Picking one tells the rider where to aim and prices the delivery to that
 * exact spot. A failed load retries once by itself, then offers "Try again";
 * typing a landmark in the field below always works too.
 */
export function RelayLandmarks({ area, picked, townPrice, onPick }: RelayLandmarksProps) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [showAll, setShowAll] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let retry: number | undefined;
    const run = (autoRetry: boolean) => {
      loadLandmarks(area, controller.signal)
        .then((value) => setState({ status: 'done', ...value }))
        .catch(() => {
          if (controller.signal.aborted) return;
          if (autoRetry) retry = window.setTimeout(() => run(false), AUTO_RETRY_MS);
          else setState({ status: 'error' });
        });
    };
    run(true);
    return () => {
      controller.abort();
      window.clearTimeout(retry);
    };
  }, [area, attempt]);

  const tryAgain = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((count) => count + 1);
  }, []);

  if (state.status === 'loading') {
    return (
      <p aria-live="polite" className={styles.landmarkStatus} role="status">
        <span aria-hidden="true" className={styles.landmarkSpinner} />
        Finding landmarks near {area}…
      </p>
    );
  }

  if (state.status === 'error') {
    return (
      <p className={styles.landmarkStatus} role="status">
        Couldn’t load landmarks near {area}.
        <button className={styles.linkButton} onClick={tryAgain} type="button">Try again</button>
      </p>
    );
  }

  const { landmarks, attribution } = state;
  if (landmarks.length === 0) return null;

  const shown = showAll
    ? landmarks
    : landmarks.filter((landmark, index) => index < FIRST_SHOWN || (picked && same(landmark, picked)));
  const priceVaries = landmarks.some((landmark) => landmark.price !== townPrice);

  return (
    <div aria-label={`Landmarks near ${area}`} className={styles.landmarks} role="group">
      <div className={styles.landmarkChips}>
        {shown.map((landmark) => {
          const on = Boolean(picked && same(landmark, picked));
          return (
            <button
              aria-pressed={on}
              className={`${styles.landmarkChip} ${on ? styles.landmarkOn : ''}`}
              key={`${landmark.name}-${landmark.lat}-${landmark.lng}`}
              onClick={() => onPick(on ? null : landmark)}
              title={landmark.kind || undefined}
              type="button"
            >
              {on && <CheckIcon height={12} width={12} />}
              {landmark.name}
              {priceVaries && <small>{formatCurrency(landmark.price)}</small>}
            </button>
          );
        })}
        {shown.length < landmarks.length && (
          <button className={styles.linkButton} onClick={() => setShowAll(true)} type="button">
            {landmarks.length - shown.length} more
          </button>
        )}
      </div>
      {attribution && <small className={styles.mapCredit}>{attribution}</small>}
    </div>
  );
}
