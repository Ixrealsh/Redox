import { ArrowUpRightIcon, ClockIcon, MapPinIcon, StorefrontIcon } from '@/components/ui/Icons';
import type { StorePickupSettings } from '@/lib/delivery';
import styles from './StorePickupCard.module.css';

interface StorePickupCardProps {
  store: StorePickupSettings;
  /** A short line under the store's name, e.g. what happens next. */
  note?: string;
  /** Status word shown as a chip, e.g. "Ready to collect". */
  status?: string;
  /** Green chip when the order is waiting at the store. */
  ready?: boolean;
}

/** Where to collect an order from the shop's own store: name, address, hours and a map link. */
export function StorePickupCard({ store, note, status, ready = false }: StorePickupCardProps) {
  return (
    <div className={styles.card}>
      <div className={styles.head}>
        <span aria-hidden="true" className={styles.icon}><StorefrontIcon size={20} /></span>
        <span className={styles.title}>
          <strong>{store.name}</strong>
          {note && <small>{note}</small>}
        </span>
        {status && <span className={styles.chip} data-ready={ready}>{status}</span>}
      </div>
      <ul className={styles.facts}>
        {store.address && (
          <li><MapPinIcon size={16} /><span>{store.address}</span></li>
        )}
        {store.hours && (
          <li><ClockIcon size={16} /><span>{store.hours}</span></li>
        )}
      </ul>
      {store.mapUrl && (
        <a className={styles.map} href={store.mapUrl} rel="noopener noreferrer" target="_blank">
          Get directions <ArrowUpRightIcon size={14} />
        </a>
      )}
    </div>
  );
}
