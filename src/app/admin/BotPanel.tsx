'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { BotInbox } from './BotInbox';
import { BotLearning } from './BotLearning';
import { BotSettingsSection } from './BotSettingsSection';
import { BotTeach } from './BotTeach';
import { type BotAct, type BotData } from './bot-panel-shared';
import ds from './DeliverySettingsPanel.module.css';
import styles from './BotPanel.module.css';

type Tab = 'inbox' | 'teach' | 'learning' | 'settings';
const REFRESH_MS = 20000;

/** The WhatsApp bot: what it needs from the team, what it knows, how it learns, and how it behaves. */
export function BotPanel({ owner, start = 'inbox' }: { owner: boolean; start?: Tab }) {
  const [data, setData] = useState<BotData | null>(null);
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<Tab>(start);
  const [busy, setBusy] = useState('');
  const [loadedAt, setLoadedAt] = useState(0);
  const [toast, setToast] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const loading = useRef(false);

  const load = useCallback(async (quiet = false) => {
    if (loading.current) return;
    loading.current = true;
    try {
      const response = await fetch('/api/admin/bot', { cache: 'no-store' }).catch(() => null);
      const body = await response?.json().catch(() => null);
      if (!response?.ok || !body) throw new Error(body?.error || 'Could not load the bot. Check your connection and try again.');
      setData(body);
      setLoadedAt(Date.now());
      setLoadError('');
    } catch (error) {
      if (!quiet) setLoadError(error instanceof Error ? error.message : 'Could not load the bot.');
    } finally {
      loading.current = false;
    }
  }, []);

  useEffect(() => {
    void load();
    // New inbox items show up on their own while the panel is open and visible.
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load(true); }, REFRESH_MS);
    const onFocus = () => void load(true);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      window.clearTimeout(toastTimer.current);
    };
  }, [load]);

  const notify = (tone: 'ok' | 'error', text: string) => {
    setToast({ tone, text });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), tone === 'ok' ? 5000 : 9000);
  };

  const act: BotAct = async (body, success) => {
    const key = `${body.action}:${body.id ?? ''}`;
    setBusy(key);
    try {
      const response = await fetch('/api/admin/bot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }).catch(() => null);
      const result = await response?.json().catch(() => null);
      if (!response?.ok || !result) throw new Error(result?.error || 'That did not go through. Check your connection and try again.');
      if (result.warning) notify('error', result.warning);
      else notify('ok', typeof success === 'function' ? success(result) : success);
      await load(true);
      return result;
    } catch (error) {
      notify('error', error instanceof Error ? error.message : 'That did not go through.');
      return null;
    } finally {
      setBusy('');
    }
  };

  if (!data) {
    return (
      <section className={ds.panel} role={loadError ? 'alert' : undefined}>
        {loadError ? (
          <>
            <p>{loadError}</p>
            <button className={ds.primary} onClick={() => { setLoadError(''); void load(); }} style={{ marginTop: 12 }} type="button">Try again</button>
          </>
        ) : <p className={ds.muted}>Loading the bot…</p>}
      </section>
    );
  }

  const waiting = waitingFor(data);
  const suggestions = data.notes.filter((note) => note.source === 'suggested').length;
  const known = data.notes.filter((note) => note.source !== 'suggested').length;
  const hasPayment = Boolean(data.business.momoNumber || data.business.bankAccountNumber);

  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: 'inbox', label: 'Inbox', count: waiting },
    { key: 'teach', label: 'Teach' },
    { key: 'learning', label: 'Learning', count: suggestions },
    // The bot's switches and the payment details are the main admin's alone.
    ...(owner ? [{ key: 'settings' as const, label: 'Settings' }] : [])
  ];

  return (
    <div className={ds.wrap}>
      <div className={ds.summary} data-tour="chat-state">
        <div className={waiting > 0 ? ds.summaryWarn : ''}><strong>{waiting}</strong><span>{waiting === 1 ? 'thing needs you' : 'things need you'}</span></div>
        <div>
          <strong><span className={`${styles.dot} ${data.bot.online ? styles.dotOn : styles.dotOff}`} />{data.bot.online ? 'Online' : 'Offline'}</strong>
          <span>{data.settings.whatsapp === 'off' ? data.settings.only ? 'answering only people you tagged' : 'WhatsApp replies are off' : data.bot.online ? 'answering on WhatsApp' : 'bot not reachable'}</span>
        </div>
        <div><strong>{known}</strong><span>things it knows</span></div>
        {owner && <div className={!hasPayment ? ds.summaryWarn : ''}>
          <strong>{hasPayment ? '✓' : '!'}</strong>
          <span>{hasPayment ? 'payment details set' : 'add payment details'}</span>
        </div>}
      </div>

      {!data.bot.online && (
        <p className={styles.offlineBar} role="status">
          <span>The bot isn’t reachable right now, so messages can’t be sent from here. What you teach is saved and it picks it up when it’s back.</span>
          <button className={ds.ghost} onClick={() => void load()} type="button">Check again</button>
        </p>
      )}

      <nav aria-label="Bot sections" className={`${ds.subTabs} ${styles.tabs}`} data-tour="chat-tabs">
        {tabs.map((item) => (
          <button
            aria-pressed={tab === item.key}
            className={`${ds.subTab} ${tab === item.key ? ds.subTabOn : ''}`}
            key={item.key}
            onClick={() => setTab(item.key)}
            type="button"
          >
            {item.label}
            {item.count ? <span className={styles.tabCount}>{item.count}</span> : null}
          </button>
        ))}
      </nav>

      {toast && (
        <p className={toast.tone === 'ok' ? ds.toastOk : ds.toastError} role="status">
          {toast.tone === 'ok' ? '✓ ' : ''}{toast.text}
        </p>
      )}

      {tab === 'inbox' && <BotInbox act={act} busy={busy} data={data} goTeach={() => setTab('teach')} />}
      {tab === 'teach' && <BotTeach act={act} busy={busy} data={data} owner={owner} />}
      {tab === 'learning' && <BotLearning act={act} busy={busy} data={data} />}
      {tab === 'settings' && <BotSettingsSection act={act} busy={busy} data={data} />}

      <p className={styles.hint}>
        Updated {new Date(loadedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · refreshes by itself every {REFRESH_MS / 1000} seconds
      </p>
    </div>
  );
}

function waitingFor(data: Pick<BotData, 'inbox' | 'questions'>) {
  return data.inbox.filter((item) => item.status === 'open').length + data.questions.filter((question) => question.status === 'open').length;
}
