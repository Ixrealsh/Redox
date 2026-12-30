'use client';

import { useEffect, useState } from 'react';
import { RelayLogo } from '@/components/delivery/RelayLogo';
import type { DeliverySettings, RelaySettings } from '@/lib/delivery';
import { formatCurrency } from '@/lib/format';
import styles from './DeliverySettingsPanel.module.css';
import relayStyles from './RelayAdmin.module.css';

interface RelayStatus {
  configured: boolean;
  mode: 'test' | 'live' | null;
  webhookSecretSet: boolean;
  webhookUrl: string;
  connection: { ok: boolean; message: string };
  prices: {
    currency: string;
    urgentFee: number;
    zones: { id: string; name: string; maxKm: number | null; price: number }[];
    station: { name: string; area: string } | null;
    distanceFee: { freeKm: number; perKm: number; max: number } | null;
  } | null;
  fulfilment: { doorstep: boolean; points: { id: string }[] } | null;
  orders: { onTheRoad: number; waiting: number; delivered: number } | null;
  checkedAt: string;
}

interface RelaySettingsSectionProps {
  settings: DeliverySettings;
  busyId: string | null;
  persist: (next: DeliverySettings, message: string, busyKey: string) => Promise<boolean>;
}

function timeOf(iso: string | undefined) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Africa/Accra' }).format(new Date(iso));
}

/**
 * Relay Dispatch for Greater Accra: one master switch the admin can flip at
 * any time, a live health check, and the finer options underneath.
 *
 * Off means off: Relay disappears from checkout, no new riders are booked,
 * and only deliveries already on the road carry on to the end.
 */
export function RelaySettingsSection({ settings, busyId, persist }: RelaySettingsSectionProps) {
  const [status, setStatus] = useState<RelayStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/admin/relay', { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: RelayStatus | null) => { if (!cancelled) setStatus(data); })
      .catch(() => { if (!cancelled) setStatus(null); })
      .finally(() => { if (!cancelled) setChecking(false); });
    return () => { cancelled = true; };
  }, [attempt]);

  const recheck = () => {
    setChecking(true);
    setAttempt((count) => count + 1);
  };

  const on = settings.relay.enabled;
  const connected = Boolean(status?.connection.ok);
  const live = on && Boolean(status?.configured) && connected;
  const onTheRoad = status?.orders?.onTheRoad || 0;
  const waiting = status?.orders?.waiting || 0;

  const toggleMaster = () => {
    if (on) {
      const notes = [
        'Accra customers will see your other delivery options instead.',
        'No new Relay riders will be booked.',
        onTheRoad > 0 ? `${onTheRoad} rider${onTheRoad === 1 ? '' : 's'} already on the road will finish their deliveries.` : '',
        waiting > 0
          ? `${waiting} paid order${waiting === 1 ? ' still needs' : 's still need'} a rider: book ${waiting === 1 ? 'it' : 'them'} from Orders, or deliver ${waiting === 1 ? 'it' : 'them'} your own way.`
          : ''
      ].filter(Boolean);
      if (!window.confirm(`Turn Relay Dispatch off?\n\n${notes.join('\n')}\n\nYou can turn it back on at any time.`)) return;
    }
    void persist(
      { ...settings, relay: { ...settings.relay, enabled: !on } },
      on ? 'Relay is off. Checkout shows your other delivery options.' : 'Relay is on. Accra customers see it first.',
      'relay-enabled'
    ).then(() => recheck());
  };

  const toggle = (key: Exclude<keyof RelaySettings, 'enabled'>, onText: string, offText: string) => {
    const relay = { ...settings.relay, [key]: !settings.relay[key] };
    void persist({ ...settings, relay }, relay[key] ? onText : offText, `relay-${key}`);
  };

  const copyWebhook = async () => {
    if (!status?.webhookUrl) return;
    try {
      await navigator.clipboard.writeText(status.webhookUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Copy this address:', status.webhookUrl);
    }
  };

  const pill = checking && !status
    ? { text: 'Checking…', tone: 'muted' }
    : !status?.configured
      ? { text: 'Not connected', tone: 'warn' }
      : !connected
        ? { text: 'Key refused', tone: 'bad' }
        : status.mode === 'test'
          ? { text: 'Connected · test mode', tone: 'test' }
          : { text: 'Connected · live', tone: 'ok' };

  const masterLine = !on
    ? 'Hidden at checkout. No new riders are booked. Riders already on the road finish.'
    : !status?.configured
      ? 'Not connected yet. Customers see it once the Relay key is added.'
      : !connected
        ? 'Relay refused the key. Customers don’t see it until this is fixed.'
        : status.fulfilment?.doorstep === false
          ? 'Riders are off in Relay (pickup only). Customers see your pickup points.'
          : 'Accra customers see rider delivery first: within 12 hours.';
  const points = status?.fulfilment?.points.length ?? 0;

  const switchRow = (key: Exclude<keyof RelaySettings, 'enabled'>, title: string, body: string, onText: string, offText: string) => (
    <div className={`${styles.optionCard} ${!on ? relayStyles.dim : ''}`}>
      <div>
        <strong>{title}</strong>
        <p>{body}</p>
      </div>
      <button
        aria-pressed={settings.relay[key]}
        className={`${styles.switch} ${settings.relay[key] ? styles.switchOn : ''}`}
        disabled={!on || busyId === `relay-${key}`}
        onClick={() => toggle(key, onText, offText)}
        title={!on ? 'Turn Relay on first' : undefined}
        type="button"
      >
        <span className={styles.switchKnob} />
        <span className={styles.switchLabel}>{settings.relay[key] ? 'On' : 'Off'}</span>
      </button>
    </div>
  );

  return (
    <section aria-labelledby="relay-settings-title" className={styles.panel} data-tour="delivery-tool">
      <div className={relayStyles.head}>
        <div className={relayStyles.brand}>
          <RelayLogo size={24} />
          <h3 id="relay-settings-title">Rider delivery across Accra</h3>
        </div>
        <span className={relayStyles.pill} data-tone={pill.tone}>{pill.text}</span>
      </div>

      {/* ── The master switch ─────────────────────────────── */}
      <div className={relayStyles.master} data-state={!on ? 'off' : live ? 'live' : 'waiting'}>
        <div className={relayStyles.masterText}>
          <strong>Relay is {on ? 'on' : 'off'}</strong>
          <p>{masterLine}</p>
        </div>
        <button
          aria-label={on ? 'Turn Relay off' : 'Turn Relay on'}
          aria-pressed={on}
          className={`${styles.switch} ${on ? styles.switchOn : ''} ${relayStyles.masterSwitch}`}
          disabled={busyId === 'relay-enabled'}
          onClick={toggleMaster}
          type="button"
        >
          <span className={styles.switchKnob} />
          <span className={styles.switchLabel}>{busyId === 'relay-enabled' ? '…' : on ? 'On' : 'Off'}</span>
        </button>
      </div>

      {status?.orders && (
        <div className={relayStyles.stats}>
          <div data-tone={onTheRoad > 0 ? 'move' : undefined}><strong>{onTheRoad}</strong><span>on the road</span></div>
          <div data-tone={waiting > 0 ? 'wait' : undefined}><strong>{waiting}</strong><span>waiting for a rider</span></div>
          <div><strong>{status.orders.delivered}</strong><span>delivered · 30 days</span></div>
        </div>
      )}

      {!checking && status && !status.configured && (
        <ol className={relayStyles.steps}>
          <li>In Relay Dispatch, open <strong>Businesses → your shop → Keys</strong> and make a key. Start with a test key (<code>dsp_test_…</code>).</li>
          <li>Add it to the server as <code>RELAY_API_KEY</code> (Vercel → Settings → Environment Variables), then redeploy.</li>
          <li>In Relay, open <strong>Status updates</strong> and save the address below. Put the secret it shows in <code>RELAY_WEBHOOK_SECRET</code>.</li>
        </ol>
      )}

      {!checking && status?.configured && !connected && (
        <p className={styles.errorText}>{status.connection.message}</p>
      )}

      {status?.mode === 'test' && connected && (
        <p className={relayStyles.testNote}>
          Test key: orders are priced, booked and tracked, but no real rider is sent. Swap to a <code>dsp_live_…</code> key when you are ready.
        </p>
      )}

      {switchRow(
        'autoDispatch',
        'Book the rider when paid',
        'A rider is booked the moment Paystack confirms the payment. Turn off to press “Book rider” on each order yourself.',
        'Riders are now booked automatically.',
        'Book riders from each order.'
      )}
      {switchRow(
        'urgent',
        'Offer express',
        `Customers can pay ${status?.prices ? formatCurrency(status.prices.urgentFee) : 'Relay’s urgent fee'} more to go first in the rider’s run.`,
        'Express is offered at checkout.',
        'Express is hidden.'
      )}
      {switchRow(
        'pickup',
        'Offer pickup points',
        points > 0
          ? `Customers can collect from ${points === 1 ? 'your pickup point' : `your ${points} pickup points`}. Relay texts them a code when the order is ready.`
          : 'You have no open pickup point in Relay yet. Add one there (Businesses → your shop) and it shows at checkout.',
        'Pickup points are offered at checkout.',
        'Pickup points are hidden.'
      )}

      <div className={relayStyles.webhook}>
        <span className={styles.label}>Status updates address (paste into Relay)</span>
        <div className={relayStyles.webhookRow}>
          <code>{status?.webhookUrl || '…/api/relay/webhook'}</code>
          <button className={styles.ghost} disabled={!status?.webhookUrl} onClick={copyWebhook} type="button">{copied ? 'Copied ✓' : 'Copy'}</button>
        </div>
        {status && (
          <small className={status.webhookSecretSet ? relayStyles.ok : relayStyles.warn}>
            {status.webhookSecretSet
              ? '✓ Signing secret set. Orders move to Shipped and Delivered on their own.'
              : '⚠ RELAY_WEBHOOK_SECRET is not set. Statuses only refresh when you or the customer look.'}
          </small>
        )}
      </div>

      {status?.prices && status.prices.zones.length > 0 && (
        <div className={relayStyles.prices}>
          <span className={styles.label}>
            Relay prices{status.prices.station ? ` from ${status.prices.station.name}` : ''} (customers pay these)
          </span>
          <div className={relayStyles.zones}>
            {status.prices.zones.map((zone, index) => {
              const from = index === 0 ? 0 : status.prices!.zones[index - 1].maxKm;
              return (
                <div key={zone.id || zone.name}>
                  <strong>{formatCurrency(zone.price)}</strong>
                  <span>{zone.maxKm ? `${from}–${zone.maxKm} km` : `${from}+ km`}</span>
                </div>
              );
            })}
          </div>
          <small className={styles.muted}>Road distance from your pickup. Express adds {formatCurrency(status.prices.urgentFee)}. No surge.
            {status.prices.distanceFee && (
              <> Drop-offs more than {status.prices.distanceFee.freeKm} km from Relay’s station add {formatCurrency(status.prices.distanceFee.perKm)} per extra km{status.prices.distanceFee.max > 0 ? `, up to ${formatCurrency(status.prices.distanceFee.max)}` : ''}. Checkout already includes it.</>
            )}
          </small>
        </div>
      )}

      <div className={relayStyles.checkRow}>
        <button className={styles.ghost} disabled={checking} onClick={recheck} type="button">
          {checking ? 'Checking…' : 'Check now'}
        </button>
        {status?.checkedAt && !checking && <small className={styles.muted}>Checked {timeOf(status.checkedAt)}</small>}
      </div>
    </section>
  );
}
