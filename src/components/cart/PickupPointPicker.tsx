'use client';

import { RelayLogo } from '@/components/delivery/RelayLogo';
import { CheckIcon } from '@/components/ui/Icons';
import { formatCurrency } from '@/lib/format';
import type { RelayPickupPoint } from '@/lib/relay-shared';
import styles from './CartDrawer.module.css';

interface PickupPointPickerProps {
  points: RelayPickupPoint[];
  selectedId: string | undefined;
  error?: string;
  onPick: (point: RelayPickupPoint) => void;
}

function holdText(hours: number) {
  if (hours <= 0) return '';
  return hours % 24 === 0 ? `Kept ${hours / 24} ${hours === 24 ? 'day' : 'days'} once ready` : `Kept ${hours} hours once ready`;
}

/** The shop's Relay pickup points. Nothing is chosen for the customer: they have to go there. */
export function PickupPointPicker({ points, selectedId, error, onPick }: PickupPointPickerProps) {
  return (
    <div className={styles.picker}>
      <div
        aria-describedby={error ? 'pickup-point-error' : undefined}
        aria-label="Pickup points"
        className={`${styles.locationList} ${styles.pointList} ${error ? styles.locationListError : ''}`}
        data-field="point"
        role="radiogroup"
        tabIndex={-1}
      >
        {points.map((point) => {
          const selected = point.id === selectedId;
          return (
            <button
              aria-checked={selected}
              className={`${styles.locationOption} ${selected ? styles.locationSelected : ''}`}
              key={point.id}
              onClick={() => onPick(point)}
              role="radio"
              type="button"
            >
              <span aria-hidden="true" className={styles.radioMark}>{selected && <CheckIcon height={12} width={12} />}</span>
              <span className={styles.locationText}>
                <strong>{point.name}</strong>
                <small>{[point.address, point.area].filter(Boolean).join(', ')}</small>
                <small>{[point.hours, holdText(point.holdHours)].filter(Boolean).join(' · ')}</small>
              </span>
              <span className={`${styles.locationPrice} ${point.fee === 0 ? styles.free : ''}`}>
                {point.fee === 0 ? 'Free' : formatCurrency(point.fee)}
              </span>
            </button>
          );
        })}
      </div>
      {error && <p className={styles.fieldError} id="pickup-point-error">{error}</p>}

      <div className={styles.relayFoot}>
        <span>Handled by</span>
        <RelayLogo size={14} />
        <span className={styles.relayFootNote}>SMS with your code when it is ready</span>
      </div>
    </div>
  );
}
