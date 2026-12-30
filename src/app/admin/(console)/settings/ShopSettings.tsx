'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { SMS_KIND_LABEL, type Audience, type ShopSettings as Settings, type SmsKind, type SmsUsage } from '@/lib/admin-settings';
import { call } from '../../_ui/call';
import { Block, cx, ui } from '../../_ui/kit';
import { toast } from '../../_ui/toast';
import styles from './Settings.module.css';

/** What goes out, to whom, and the most it may cost. Every change saves by itself. */
export function ShopSettings({ settings: first, usage, ready }: { settings: Settings; usage: SmsUsage; ready: boolean }) {
  const router = useRouter();
  const [settings, setSettings] = useState(first);
  const [limit, setLimit] = useState(first.smsDailyLimit ? String(first.smsDailyLimit) : '');
  const [busy, setBusy] = useState(false);

  const save = async (patch: Partial<Settings>) => {
    const before = settings;
    setSettings({ ...settings, ...patch });
    setBusy(true);
    try {
      const saved = await call<{ settings: Settings }>('/api/admin/settings', 'PATCH', patch);
      setSettings(saved.settings);
      toast.ok('Saved');
      router.refresh();
    } catch (error) {
      setSettings(before);
      toast.bad(error);
    } finally {
      setBusy(false);
    }
  };
  const flip = (key: 'smsMaster' | 'smsConfirmed' | 'smsSent', title: string, hint: string) => (
    <button aria-checked={settings[key]} className={ui.switchRow} disabled={busy || (key !== 'smsMaster' && !settings.smsMaster)} onClick={() => void save({ [key]: !settings[key] })} role="switch" type="button">
      <span className={ui.switchText}><b>{title}</b><small>{hint}</small></span><span aria-hidden="true" className={ui.switch} />
    </button>
  );
  const who = (key: 'smsTeam' | 'alertPaid' | 'alertApprove' | 'alertTeam', title: string, hint: string, team = 'Team', off = false) => (
    <div className={styles.who}>
      <span className={ui.switchText}><b>{title}</b><small>{hint}</small></span>
      <div aria-label={title} className={ui.segments} role="radiogroup">
        {([['off', 'Off'], ['owner', 'Only me'], ...(team ? [['team', team]] : [])] as [Audience, string][]).map(([value, label]) => (
          <button aria-checked={settings[key] === value} className={cx(ui.segment, settings[key] === value && ui.segmentOn)} disabled={busy || off} key={value} onClick={() => void save({ [key]: value })} role="radio" type="button">{label}</button>
        ))}
      </div>
    </div>
  );
  const saveLimit = () => { const next = Number(limit) || 0; if (next !== settings.smsDailyLimit) void save({ smsDailyLimit: next }); };

  return (
    <>
      <Block hint="Each text costs money. Switch off what you don’t need." title="Texts (SMS)" tour="sms">
        {!ready && <p className={cx(ui.note, ui.noteWarn)}>Hubtel is not set up on the server, so no texts can go out.</p>}
        <dl className={styles.used}><div><dt>Sent today</dt><dd>{usage.today}{settings.smsDailyLimit > 0 && <small> of {settings.smsDailyLimit}</small>}</dd></div><div><dt>This month</dt><dd>{usage.month}</dd></div></dl>
        {usage.month > 0 && <p className={ui.help}>{(Object.entries(usage.byKind) as [SmsKind, number][]).map(([kind, count]) => `${SMS_KIND_LABEL[kind]}: ${count}`).join(' · ')}</p>}
        {flip('smsMaster', 'All texts', settings.smsMaster ? 'On. Choose below which ones go out.' : 'Off. Nothing goes out, whatever is chosen below.')}
        {flip('smsConfirmed', 'Order confirmed', 'To the customer, once they have paid')}
        {flip('smsSent', 'Order sent', 'To the customer, when it is on its way or ready to collect')}
        {who('smsTeam', 'Text about each paid order', 'Phone alerts below do the same for free', 'Team', !settings.smsMaster)}
        <div className={styles.who}>
          <span className={ui.switchText}><b>Most texts in one day</b><small>After that, texts stop until tomorrow. Empty: no limit.</small></span>
          <span className={styles.limit}>
            <input aria-label="Most texts in one day" className={ui.input} inputMode="numeric" onBlur={saveLimit} onChange={(event) => setLimit(event.target.value.replace(/\D/g, '').slice(0, 5))} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} placeholder="No limit" value={limit} />
          </span>
        </div>
      </Block>
      <Block hint="Free. Each person turns them on once, on their own phone." title="Phone alerts" tour="alerts">
        {who('alertPaid', 'New paid order', 'Team: everyone who sees orders')}
        {who('alertApprove', 'Product waiting for an OK', 'Team: everyone who approves products')}
        {who('alertTeam', 'Someone joins or signs in on a new phone', 'For you alone, to keep the admin safe', '')}
      </Block>
    </>
  );
}
