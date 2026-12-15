'use client';

import { useEffect, useMemo, useState } from 'react';
import { RelayLandmarks } from '@/components/cart/RelayLandmarks';
import { RelayBadge, RelayLogo } from '@/components/delivery/RelayLogo';
import { CheckIcon, LocateIcon, SearchIcon } from '@/components/ui/Icons';
import { RELAY_EXPRESS_TIME, RELAY_STANDARD_TIME } from '@/lib/delivery';
import { formatCurrency } from '@/lib/format';
import type { RelayAreaOption, RelayLandmarkOption } from '@/lib/relay-shared';
import type { RelayCatalogState } from '@/lib/use-relay-catalog';
import styles from './CartDrawer.module.css';

export type RelayPatch = Partial<{
  relayOption: RelayAreaOption | null;
  relayLandmark: RelayLandmarkOption | null;
  speed: 'standard' | 'urgent';
  address: string;
  relayDigital: string;
}>;

interface RelayPickerProps {
  catalog: RelayCatalogState;
  urgentAllowed: boolean;
  option: RelayAreaOption | null;
  /** The landmark picked near that town. Its own price replaces the town's. */
  landmark: RelayLandmarkOption | null;
  speed: 'standard' | 'urgent';
  address: string;
  digital: string;
  errors: Partial<Record<'relayArea' | 'address' | 'relayDigital', string>>;
  onChange: (patch: RelayPatch) => void;
  onUseOther: () => void;
  onUseOutsideAccra: () => void;
}

/** Shown first when nobody has searched yet. Only those Relay actually lists appear. */
const POPULAR = [
  'East Legon', 'Spintex', 'Madina', 'Osu', 'Adenta', 'Tema', 'Achimota', 'Dansoman',
  'Lapaz', 'Haatso', 'Dome', 'Teshie', 'Cantonments', 'Kaneshie', 'Weija', 'Ashaiman'
];

type Remote =
  | { status: 'idle' }
  | { status: 'loading'; key: string }
  | { status: 'done'; key: string; outsideAccra: boolean; city: string | null; places: RelayAreaOption[] }
  | { status: 'error'; key: string; message: string };

function fold(value: string) {
  return value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
}

export function RelayPicker({ catalog, urgentAllowed, option, landmark, speed, address, digital, errors, onChange, onUseOther, onUseOutsideAccra }: RelayPickerProps) {
  const [search, setSearch] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [remote, setRemote] = useState<Remote>({ status: 'idle' });
  const [nearby, setNearby] = useState<Remote>({ status: 'idle' });

  const query = fold(search);

  const popular = useMemo(() => {
    const byName = new Map(catalog.areas.map((area) => [area.area.toLowerCase(), area]));
    const picks = POPULAR.map((name) => byName.get(name.toLowerCase())).filter((area): area is RelayAreaOption => Boolean(area));
    for (const area of catalog.areas) {
      if (picks.length >= 6) break;
      if (!picks.includes(area)) picks.push(area);
    }
    return picks.slice(0, 8);
  }, [catalog.areas]);

  const matches = useMemo(() => {
    if (!query) return [];
    const scored: { area: RelayAreaOption; score: number }[] = [];
    for (const area of catalog.areas) {
      const name = fold(area.area);
      const district = fold(area.district);
      const score = name.startsWith(query) ? 0
        : name.split(' ').some((word) => word.startsWith(query)) ? 1
          : name.includes(query) ? 2
            : district.includes(query) ? 3 : -1;
      if (score >= 0) scored.push({ area, score });
    }
    return scored.sort((a, b) => a.score - b.score || a.area.area.localeCompare(b.area.area)).slice(0, 30).map((entry) => entry.area);
  }, [catalog.areas, query]);

  // Nothing in the list: ask Relay, which knows spellings, landmarks and when a town is outside Accra.
  useEffect(() => {
    if (query.length < 3 || matches.length > 0) return;
    const key = query;
    const timer = window.setTimeout(() => {
      setRemote({ status: 'loading', key });
      fetch(`/api/relay/places?q=${encodeURIComponent(search.trim())}`)
        .then(async (response) => {
          const data = await response.json().catch(() => null);
          if (!response.ok) throw new Error(data?.error || 'Search is busy right now.');
          setRemote({ status: 'done', key, outsideAccra: data.outsideAccra === true, city: data.city || null, places: data.places || [] });
        })
        .catch((error: Error) => setRemote({ status: 'error', key, message: error.message }));
    }, 380);
    return () => window.clearTimeout(timer);
  }, [query, matches.length, search]);

  const locate = () => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setNearby({ status: 'error', key: 'geo', message: 'This browser can’t share your location. Search instead.' });
      return;
    }
    setNearby({ status: 'loading', key: 'geo' });
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude } = position.coords;
        fetch(`/api/relay/places?lat=${latitude.toFixed(5)}&lng=${longitude.toFixed(5)}`)
          .then(async (response) => {
            const data = await response.json().catch(() => null);
            if (!response.ok) throw new Error(data?.error || 'Could not match your location.');
            setNearby({ status: 'done', key: 'geo', outsideAccra: data.outsideAccra === true, city: data.city || null, places: (data.places || []).slice(0, 3) });
          })
          .catch((error: Error) => setNearby({ status: 'error', key: 'geo', message: error.message }));
      },
      (error) => setNearby({
        status: 'error',
        key: 'geo',
        message: error.code === error.PERMISSION_DENIED ? 'Location is off for this site. Search your area instead.' : 'Couldn’t get your location. Search your area instead.'
      }),
      { enableHighAccuracy: false, timeout: 12000, maximumAge: 5 * 60 * 1000 }
    );
  };

  const pick = (area: RelayAreaOption) => {
    // A landmark belongs to its town, so a new town starts without one.
    onChange(option?.area === area.area ? { relayOption: area } : { relayOption: area, relayLandmark: null });
    setChoosing(false);
    setSearch('');
    setShowAll(false);
  };

  const row = (area: RelayAreaOption, key: string) => {
    const selected = option?.area === area.area;
    return (
      <button
        aria-checked={selected}
        className={`${styles.locationOption} ${selected ? styles.locationSelected : ''}`}
        key={key}
        onClick={() => pick(area)}
        role="radio"
        type="button"
      >
        <span aria-hidden="true" className={styles.radioMark}>{selected && <CheckIcon height={12} width={12} />}</span>
        <span className={styles.locationText}>
          <strong>{area.area}</strong>
          <small>{area.district || 'Greater Accra'}</small>
        </span>
        <span className={styles.locationPrice}>{formatCurrency(area.price)}</span>
      </button>
    );
  };

  const outsideNote = (city: string | null) => (
    <div className={styles.outsideNote} role="status">
      <p><strong>{city || 'That place'}</strong> is outside Accra.</p>
      <button className={styles.changeButton} onClick={onUseOutsideAccra} type="button">Station delivery · GH₵10 only</button>
    </div>
  );

  if (catalog.loading) {
    return (
      <div aria-busy="true" aria-label="Loading Accra areas" className={styles.pickerLoading}>
        <span className="skeleton" />
        <span className="skeleton" />
        <span className="skeleton" />
      </div>
    );
  }

  if (catalog.error || catalog.areas.length === 0) {
    return (
      <div className={styles.relayDown} role="alert">
        <p>{catalog.error || 'Accra rider delivery is busy right now.'}</p>
        <div>
          <button className={styles.changeButton} onClick={catalog.reload} type="button">Try again</button>
          <button className={styles.linkButton} onClick={onUseOther} type="button">Use other delivery</button>
        </div>
      </div>
    );
  }

  const showChooser = !option || choosing;
  const express = urgentAllowed && catalog.urgentFee > 0;
  const price = landmark?.price ?? option?.price ?? 0;
  const remoteHere = remote.status !== 'idle' && remote.key === query ? remote : null;

  return (
    <div className={styles.picker}>
      {option && !choosing && (
        <div className={styles.chosenCard}>
          <RelayBadge size={40} />
          <div className={styles.chosenText}>
            <small>Delivering to</small>
            <strong>{option.area}</strong>
            <span>{landmark ? `Near ${landmark.name}` : `A rider brings it ${RELAY_STANDARD_TIME.toLowerCase()}`}</span>
          </div>
          <div className={styles.chosenSide}>
            <span className={styles.locationPrice}>{formatCurrency(price)}</span>
            <button className={styles.changeButton} onClick={() => setChoosing(true)} type="button">Change</button>
          </div>
        </div>
      )}

      {showChooser && (
        <div aria-describedby={errors.relayArea ? 'relay-area-error' : undefined} className={styles.chooser} data-field="relayArea" tabIndex={-1}>
          <label className={styles.searchBox}>
            <SearchIcon height={18} width={18} />
            <span className="srOnly">Search your area in Accra</span>
            <input
              autoComplete="off"
              className={styles.searchInput}
              enterKeyHint="search"
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search your area, e.g. Madina"
              type="search"
              value={search}
            />
          </label>

          {!query && (
            <button className={styles.relayLocate} disabled={nearby.status === 'loading'} onClick={locate} type="button">
              <LocateIcon height={16} width={16} />
              {nearby.status === 'loading' ? 'Finding you…' : 'Use my location'}
            </button>
          )}

          {!query && nearby.status === 'error' && <p className={styles.infoNote} role="status">{nearby.message}</p>}
          {!query && nearby.status === 'done' && nearby.outsideAccra && outsideNote(nearby.city)}
          {!query && nearby.status === 'done' && !nearby.outsideAccra && nearby.places.length > 0 && (
            <div aria-label="Closest areas" className={styles.nearest} role="radiogroup">
              <span className={styles.groupLabel}>Closest to you</span>
              {nearby.places.map((area) => row(area, `near-${area.area}`))}
            </div>
          )}

          <div aria-label="Accra areas" className={`${styles.locationList} ${errors.relayArea ? styles.locationListError : ''}`} role="radiogroup">
            {query ? (
              <>
                {matches.map((area) => row(area, area.area))}
                {matches.length === 0 && remoteHere?.status === 'loading' && <p className={styles.noMatch}>Searching…</p>}
                {matches.length === 0 && remoteHere?.status === 'done' && remoteHere.outsideAccra && outsideNote(remoteHere.city)}
                {matches.length === 0 && remoteHere?.status === 'done' && !remoteHere.outsideAccra && remoteHere.places.map((area) => row(area, `q-${area.area}`))}
                {matches.length === 0 && (query.length < 3 || (remoteHere?.status === 'done' && !remoteHere.outsideAccra && remoteHere.places.length === 0) || remoteHere?.status === 'error') && (
                  <p className={styles.noMatch}>
                    No Accra area matches &ldquo;{search.trim()}&rdquo;. Try a nearby area, or{' '}
                    <button className={styles.inlineLink} onClick={onUseOther} type="button">use other delivery</button>.
                  </p>
                )}
              </>
            ) : showAll ? (
              catalog.areas.map((area) => row(area, `all-${area.area}`))
            ) : (
              <>
                <span className={styles.groupLabel}>Popular</span>
                {popular.map((area) => row(area, `pop-${area.area}`))}
              </>
            )}
          </div>

          {errors.relayArea && <p className={styles.fieldError} id="relay-area-error">{errors.relayArea}</p>}

          <div className={styles.chooserFoot}>
            {!query && (
              <button className={styles.linkButton} onClick={() => setShowAll((open) => !open)} type="button">
                {showAll ? 'Show popular areas' : `See all ${catalog.areas.length} areas`}
              </button>
            )}
            {option && choosing && (
              <button className={styles.linkButton} onClick={() => { setChoosing(false); setSearch(''); }} type="button">
                Keep {option.area}
              </button>
            )}
          </div>
        </div>
      )}

      {!showChooser && express && (
        <fieldset className={styles.speedGroup}>
          <legend className={styles.fieldLabel}>Speed</legend>
          <label className={`${styles.speedOption} ${speed !== 'urgent' ? styles.speedSelected : ''}`}>
            <input checked={speed !== 'urgent'} name="relay-speed" onChange={() => onChange({ speed: 'standard' })} type="radio" />
            <span>
              <strong>Standard</strong>
              <small>{RELAY_STANDARD_TIME}</small>
            </span>
            <em>{formatCurrency(price)}</em>
          </label>
          <label className={`${styles.speedOption} ${speed === 'urgent' ? styles.speedSelected : ''}`}>
            <input checked={speed === 'urgent'} name="relay-speed" onChange={() => onChange({ speed: 'urgent' })} type="radio" />
            <span>
              <strong>Express</strong>
              <small>{RELAY_EXPRESS_TIME}</small>
            </span>
            <em>+{formatCurrency(catalog.urgentFee)}</em>
          </label>
        </fieldset>
      )}

      {!showChooser && (
        <>
          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor="checkout-address">Nearby Landmark</label>
            {option && (
              <RelayLandmarks
                area={option.area}
                key={option.area}
                onPick={(picked) => onChange({ relayLandmark: picked })}
                picked={landmark}
                townPrice={option.price}
              />
            )}
            <input
              aria-describedby={errors.address ? 'checkout-address-error' : undefined}
              aria-invalid={Boolean(errors.address)}
              autoComplete="street-address"
              className={styles.input}
              data-field="address"
              id="checkout-address"
              maxLength={landmark ? 160 : 300}
              onChange={(event) => onChange({ address: event.target.value })}
              placeholder={landmark ? 'More directions (optional), e.g. Blue gate, second floor' : 'Or type your own, e.g. Behind the Methodist church'}
              type="text"
              value={address}
            />
            {errors.address && <p className={styles.fieldError} id="checkout-address-error">{errors.address}</p>}
          </div>

          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor="checkout-digital">
              GhanaPost GPS <span className={styles.optional}>optional</span>
            </label>
            <input
              aria-describedby={errors.relayDigital ? 'checkout-digital-error' : undefined}
              aria-invalid={Boolean(errors.relayDigital)}
              autoCapitalize="characters"
              autoComplete="off"
              className={styles.input}
              data-field="relayDigital"
              id="checkout-digital"
              maxLength={14}
              onChange={(event) => onChange({ relayDigital: event.target.value })}
              placeholder="GA-123-4567"
              type="text"
              value={digital}
            />
            {errors.relayDigital && <p className={styles.fieldError} id="checkout-digital-error">{errors.relayDigital}</p>}
          </div>
        </>
      )}

      <div className={styles.relayFoot}>
        <span>Delivered by</span>
        <RelayLogo size={14} />
        <span className={styles.relayFootNote}>Live tracking · SMS updates</span>
      </div>
    </div>
  );
}
