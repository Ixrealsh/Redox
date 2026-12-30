'use client';

import { useEffect, useState } from 'react';
import { call } from '../../_ui/call';
import { cx, ui } from '../../_ui/kit';
import { toast } from '../../_ui/toast';

type State = 'looking' | 'cannot' | 'needs-app' | 'blocked' | 'off' | 'on';

const bytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (letter) => letter.charCodeAt(0));
async function worker() {
  await navigator.serviceWorker.register('/admin-sw.js', { scope: '/admin', updateViaCache: 'none' });
  // `ready` waits for the worker that looks after this very page.
  return navigator.serviceWorker.ready;
}

/** Turns the free alerts on or off for this one phone or computer. */
export function PhoneAlerts({ getsAlerts }: { getsAlerts: boolean }) {
  const [state, setState] = useState<State>('looking');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const look = async (): Promise<State> => {
      const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return apple ? 'needs-app' : 'cannot';
      if (Notification.permission === 'denied') return 'blocked';
      const registration = await navigator.serviceWorker.getRegistration('/admin');
      return (await registration?.pushManager.getSubscription()) && Notification.permission === 'granted' ? 'on' : 'off';
    };
    look().then(setState, () => setState('cannot'));
  }, []);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try { await work(); } catch (error) { toast.bad(error); } finally { setBusy(false); }
  };
  const turnOn = () => run(async () => {
    if ((await Notification.requestPermission()) !== 'granted') return setState(Notification.permission === 'denied' ? 'blocked' : 'off');
    const { key } = await call<{ key: string }>('/api/admin/alerts', 'GET');
    const registration = await worker();
    await (await registration.pushManager.getSubscription())?.unsubscribe();
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
    const { endpoint, keys } = subscription.toJSON();
    await call('/api/admin/alerts', 'POST', { action: 'on', endpoint, p256dh: keys?.p256dh, auth: keys?.auth });
    setState('on');
    toast.ok('Alerts are on');
  });
  const current = async () => (await navigator.serviceWorker.getRegistration('/admin'))?.pushManager.getSubscription();
  const turnOff = () => run(async () => {
    const subscription = await current();
    if (subscription) {
      await call('/api/admin/alerts', 'POST', { action: 'off', endpoint: subscription.endpoint });
      await subscription.unsubscribe();
    }
    setState('off');
  });
  const test = () => run(async () => { await call('/api/admin/alerts', 'POST', { action: 'test', endpoint: (await current())?.endpoint }); toast.ok('Test sent. Look at your notifications.'); });

  if (!getsAlerts) return <p style={{ color: 'var(--ink-2)' }}>The main admin gets the alerts for now. If you need them for your work, ask.</p>;
  if (state === 'looking') return <p style={{ color: 'var(--ink-2)' }}>Checking this phone…</p>;
  if (state === 'cannot') return <p style={{ color: 'var(--ink-2)' }}>This browser can’t show alerts. Open the admin in Chrome.</p>;
  if (state === 'needs-app') return <p style={{ color: 'var(--ink-2)' }}>On iPhone, add the admin to your Home Screen first: tap Share, then “Add to Home Screen”. Open it from there and come back to this page.</p>;
  if (state === 'blocked') return <p style={{ color: 'var(--ink-2)' }}>Notifications are blocked for this site. Allow them in your browser’s settings, then open this page again.</p>;
  return state === 'on' ? (
    <div className={ui.stack}>
      <p>Alerts are on. This phone tells you even when the admin is closed.</p>
      <div className={ui.buttons}>
        <button className={cx(ui.btn, ui.quiet)} disabled={busy} onClick={test} type="button">Send me a test</button>
        <button className={cx(ui.btn, ui.quiet)} disabled={busy} onClick={turnOff} type="button">Turn off</button>
      </div>
    </div>
  ) : (
    <div className={ui.stack}>
      <p style={{ color: 'var(--ink-2)' }}>Know about new orders at once, without paying for a text.</p>
      <button className={cx(ui.btn, ui.main)} disabled={busy} onClick={turnOn} type="button">{busy ? 'One moment…' : 'Turn alerts on'}</button>
    </div>
  );
}
