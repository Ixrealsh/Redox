'use client';

import { useState } from 'react';
import { RelayLogo } from '@/components/delivery/RelayLogo';
import { RiderIcon } from '@/components/ui/Icons';
import {
  formatRelayArrival,
  formatRelayDeadline,
  relayPromisedBy,
  RELAY_PICKUP_PROGRESS,
  RELAY_PICKUP_STATUS_TEXT,
  RELAY_PROGRESS,
  RELAY_STATUS_TEXT,
  relayProgressIndex,
  type RelayPickupStatus,
  type RelayStatus
} from '@/lib/relay-shared';
import styles from './RelayTrackCard.module.css';

export interface TrackedRelay {
  area: string;
  urgent: boolean;
  booked: boolean;
  ref?: string;
  status?: RelayStatus;
  rider: string | null;
  eta: { from: string; to: string } | null;
  /** The latest Relay's promise allows, shown until a rider has a time of their own. */
  dueBy?: string | null;
  failedReason: string | null;
  receivedBy: string | null;
  liveMap: boolean;
  /** Set when the customer collects from a pickup point. */
  pickup?: {
    name: string;
    area: string;
    address: string;
    hours: string;
    status?: RelayPickupStatus;
    collectBy: string | null;
    /** A pickup code is waiting, behind the last 4 digits of the phone number. */
    hasCode: boolean;
  };
}

type LiveState =
  | { step: 'closed' }
  | { step: 'ask'; digits: string; error: string; busy: boolean }
  | { step: 'open'; embedUrl?: string; trackingUrl: string };

/** The Relay Dispatch part of an order's tracking page. */
export function RelayTrackCard({ relay, orderRef, paid }: { relay: TrackedRelay; orderRef: string; paid: boolean }) {
  const [live, setLive] = useState<LiveState>({ step: 'closed' });
  const pickup = relay.pickup;
  const steps: { status: string; label: string }[] = pickup ? RELAY_PICKUP_PROGRESS : RELAY_PROGRESS;
  const current = pickup
    ? RELAY_PICKUP_PROGRESS.findIndex((step) => step.status === pickup.status)
    : relayProgressIndex(relay.status);
  const text = pickup
    ? pickup.status ? RELAY_PICKUP_STATUS_TEXT[pickup.status] : null
    : relay.status ? RELAY_STATUS_TEXT[relay.status] : null;
  const eta = formatRelayArrival(relay.eta);
  const dueBy = current >= 0 && relay.status !== 'delivered' && !eta ? formatRelayDeadline(relayPromisedBy(relay)) : '';
  const collectBy = pickup?.status === 'ready' ? formatRelayDeadline(pickup.collectBy) : '';
  const opens = pickup
    ? { ready: pickup.hasCode, button: 'See my pickup code', submit: 'Show code' }
    : { ready: relay.liveMap, button: 'See live map', submit: 'Show map' };

  const openLive = async (digits: string) => {
    setLive({ step: 'ask', digits, error: '', busy: true });
    try {
      const response = await fetch('/api/orders/relay-live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref: orderRef, last4: digits })
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.trackingUrl) throw new Error(data?.error || 'Could not open your tracking page.');
      setLive({ step: 'open', embedUrl: data.embedUrl, trackingUrl: data.trackingUrl });
    } catch (error) {
      setLive({ step: 'ask', digits, error: error instanceof Error ? error.message : 'Could not open your tracking page.', busy: false });
    }
  };

  return (
    <section aria-label={pickup ? 'Pickup' : 'Rider delivery'} className={styles.card}>
      <header className={styles.head}>
        <RelayLogo size={15} />
        <span className={styles.chip}>{pickup ? 'Pick up' : relay.urgent ? 'Express' : 'Standard'} · {relay.area}</span>
      </header>

      {!relay.booked ? (
        <div className={styles.status}>
          <strong>
            {pickup
              ? paid ? 'Preparing your order' : 'Pickup booked after payment'
              : paid ? 'Booking your rider' : 'Rider booked after payment'}
          </strong>
          <span>
            {!paid ? 'Once your payment is confirmed.'
              : pickup ? 'You’ll get an SMS when it is ready to collect.' : 'You’ll get a tracking link by SMS.'}
          </span>
        </div>
      ) : (
        <>
          <div className={styles.status} data-status={pickup ? pickup.status : relay.status}>
            <strong>{text?.label || (pickup ? 'Pickup booked' : 'Rider booked')}</strong>
            <span>
              {relay.status === 'failed' && relay.failedReason ? relay.failedReason
                : relay.status === 'delivered' && relay.receivedBy ? `Received by ${relay.receivedBy}`
                  : text?.detail}
            </span>
          </div>

          {current >= 0 && (
            <ol aria-label={pickup ? 'Pickup progress' : 'Rider progress'} className={styles.progress} style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
              {steps.map((step, index) => (
                <li
                  aria-current={index === current ? 'step' : undefined}
                  className={`${index <= current ? styles.done : ''} ${index === current ? styles.now : ''}`}
                  key={step.status}
                >
                  <span aria-hidden="true" className={styles.dot} />
                  {step.label}
                </li>
              ))}
            </ol>
          )}

          {(relay.rider || eta || dueBy || collectBy) && (
            <dl className={styles.facts}>
              {relay.rider && (
                <div>
                  <dt><RiderIcon size={15} /> Rider</dt>
                  <dd>{relay.rider}</dd>
                </div>
              )}
              {eta && (
                <div>
                  <dt>Arrives</dt>
                  <dd>{eta}</dd>
                </div>
              )}
              {dueBy && (
                <div>
                  <dt>Arrives by</dt>
                  <dd>{dueBy}</dd>
                </div>
              )}
              {collectBy && (
                <div>
                  <dt>Collect before</dt>
                  <dd>{collectBy}</dd>
                </div>
              )}
            </dl>
          )}

          {opens.ready && live.step === 'closed' && (
            <button className={styles.liveButton} onClick={() => setLive({ step: 'ask', digits: '', error: '', busy: false })} type="button">
              <span aria-hidden="true" className={styles.pulse} /> {opens.button}
            </button>
          )}

          {opens.ready && live.step === 'ask' && (
            <form
              className={styles.verify}
              onSubmit={(event) => {
                event.preventDefault();
                if (live.digits.length === 4) void openLive(live.digits);
              }}
            >
              <label htmlFor="relay-last4">Last 4 digits of your phone</label>
              <div>
                <input
                  autoComplete="off"
                  autoFocus
                  id="relay-last4"
                  inputMode="numeric"
                  maxLength={4}
                  onChange={(event) => setLive({ ...live, digits: event.target.value.replace(/\D/g, '').slice(0, 4), error: '' })}
                  pattern="[0-9]{4}"
                  placeholder="0000"
                  value={live.digits}
                />
                <button disabled={live.busy || live.digits.length !== 4} type="submit">{live.busy ? 'Checking…' : opens.submit}</button>
              </div>
              {live.error && <p className={styles.verifyError} role="alert">{live.error}</p>}
            </form>
          )}

          {live.step === 'open' && !live.embedUrl && (
            <a className={styles.liveButton} href={live.trackingUrl} rel="noopener noreferrer" target="_blank">Open my pickup code ↗</a>
          )}

          {live.step === 'open' && live.embedUrl && (
            <div className={styles.map}>
              <iframe
                loading="lazy"
                referrerPolicy="no-referrer"
                src={live.embedUrl}
                title="Live rider map"
              />
              <a href={live.trackingUrl} rel="noopener noreferrer" target="_blank">Open full tracking ↗</a>
            </div>
          )}

          {relay.ref && <p className={styles.ref}>Relay ref {relay.ref}</p>}
        </>
      )}

      {pickup && (
        <div className={styles.point}>
          <strong>{pickup.name}</strong>
          <span>{[pickup.address, pickup.area].filter(Boolean).join(', ')}</span>
          {pickup.hours && <span>{pickup.hours}</span>}
        </div>
      )}
    </section>
  );
}
