'use client';

import { useCallback, useEffect, useState } from 'react';
import type { RelayAreaOption, RelayPickupPoint } from '@/lib/relay-shared';

export interface RelayCatalogState {
  areas: RelayAreaOption[];
  urgentFee: number;
  fromPrice: number | null;
  /** Riders to the door. Off when the shop is pickup-only in Relay. */
  doorstep: boolean;
  /** Pickup points open right now. */
  points: RelayPickupPoint[];
  loading: boolean;
  error: string;
  /** The shop has switched Relay off (or it is not connected): hide it, don't show an error. */
  unavailable: boolean;
  reload: () => void;
}

interface CatalogData {
  areas: RelayAreaOption[];
  urgentFee: number;
  fromPrice: number | null;
  doorstep: boolean;
  points: RelayPickupPoint[];
}

class CatalogError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const FRESH_MS = 5 * 60 * 1000;
let cached: { data: CatalogData; at: number } | null = null;
let inFlight: Promise<CatalogData> | null = null;

function load(force = false): Promise<CatalogData> {
  if (!force && cached && Date.now() - cached.at < FRESH_MS) return Promise.resolve(cached.data);
  if (inFlight) return inFlight;
  inFlight = fetch('/api/relay/areas', { cache: 'no-store' })
    .then(async (response) => {
      const data = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(data?.areas)) {
        if (response.status === 404) cached = null;
        throw new CatalogError(data?.error || 'Accra delivery is busy right now.', response.status);
      }
      const clean: CatalogData = {
        areas: data.areas,
        urgentFee: Number(data.urgentFee) || 0,
        fromPrice: typeof data.fromPrice === 'number' ? data.fromPrice : null,
        doorstep: data.doorstep !== false,
        points: Array.isArray(data.points) ? data.points : []
      };
      cached = { data: clean, at: Date.now() };
      return clean;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Relay's Greater Accra towns and prices, loaded once per visit and shared by every mount. */
export function useRelayCatalog(enabled: boolean): RelayCatalogState {
  const [data, setData] = useState<CatalogData | null>(() => cached?.data || null);
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    load(attempt > 0)
      .then((next) => { if (!cancelled) setData(next); })
      .catch((caught: unknown) => {
        if (cancelled) return;
        if (caught instanceof CatalogError && caught.status === 404) {
          setData(null);
          setUnavailable(true);
          return;
        }
        setError(caught instanceof Error ? caught.message : 'Accra delivery is busy right now.');
      });
    return () => { cancelled = true; };
  }, [enabled, attempt]);

  const reload = useCallback(() => {
    setError('');
    setAttempt((count) => count + 1);
  }, []);

  return {
    areas: data?.areas || [],
    urgentFee: data?.urgentFee || 0,
    fromPrice: data?.fromPrice ?? null,
    doorstep: data?.doorstep ?? true,
    points: data?.points || [],
    loading: enabled && !data && !error && !unavailable,
    error,
    unavailable,
    reload
  };
}
