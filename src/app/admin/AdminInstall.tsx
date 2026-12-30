'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import Image from 'next/image';
import { AppPhoneIcon, InstallIcon, XIcon } from '@/components/ui/Icons';
import { ADMIN_APP_NAME, adminAppIconUrl } from '@/lib/admin-app';
import styles from './AdminInstall.module.css';

/**
 * "Install the admin app": a banner and a navbar button, shown only inside
 * the signed-in console, and gone for good once the app is on the device.
 *
 * Installed is known from: running as the app; the browser's own
 * "app installed" event; Chrome/Edge reporting it as installed; or the admin
 * confirming it on iPhone, where the browser cannot tell.
 */

interface InstallOffer extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

type Platform = 'ios' | 'android' | 'mac-safari' | 'desktop';

interface InstallState {
  /** Client checks have run. Nothing shows before, so there is no flash. */
  ready: boolean;
  installed: boolean;
  /** The browser offered its one-tap install. */
  canPrompt: boolean;
  prompting: boolean;
  platform: Platform;
  safari: boolean;
  dialogOpen: boolean;
  /** "Not now" hides the banner for a week; the navbar button stays. */
  snoozed: boolean;
}

const INSTALLED_KEY = 'redox-admin-app:installed';
const SNOOZE_KEY = 'redox-admin-app:snoozed-until';
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

const INITIAL: InstallState = {
  ready: false,
  installed: false,
  canPrompt: false,
  prompting: false,
  platform: 'desktop',
  safari: false,
  dialogOpen: false,
  snoozed: false
};

let state = INITIAL;
let offer: InstallOffer | null = null;
let started = false;
const listeners = new Set<() => void>();

function update(patch: Partial<InstallState>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

function readNote(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeNote(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Private browsing: the offer simply comes back next visit.
  }
}

function setInstalled() {
  offer = null;
  writeNote(INSTALLED_KEY, '1');
  update({ installed: true, canPrompt: false, dialogOpen: false });
}

function takeOffer(event: InstallOffer) {
  offer = event;
  // Browsers only offer the install while the app is NOT on the device, so an
  // old "installed" note is stale: the app was removed since.
  writeNote(INSTALLED_KEY, null);
  update({ canPrompt: true, installed: false });
}

function start() {
  if (started || typeof window === 'undefined') return;
  started = true;

  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const safari = /Safari/.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|EdgiOS|OPiOS|Android/.test(ua);
  const platform: Platform = ios ? 'ios' : /Android/i.test(ua) ? 'android' : safari ? 'mac-safari' : 'desktop';
  const standalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (standalone) writeNote(INSTALLED_KEY, '1');

  update({
    ready: true,
    platform,
    safari,
    installed: standalone || readNote(INSTALLED_KEY) === '1',
    snoozed: Number(readNote(SNOOZE_KEY)) > Date.now()
  });

  // Caught by the page before this code loaded (see app/admin/page.tsx).
  const early = (window as Window & { __redoxInstallOffer?: InstallOffer }).__redoxInstallOffer;
  if (early && !standalone) takeOffer(early);

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    if (!standalone) takeOffer(event as InstallOffer);
  });
  window.addEventListener('appinstalled', setInstalled);

  // Chrome and Edge can tell whether this app is already on the device.
  const nav = navigator as Navigator & { getInstalledRelatedApps?: () => Promise<{ platform: string }[]> };
  nav.getInstalledRelatedApps?.()
    .then((apps) => {
      if (apps.some((app) => app.platform === 'webapp')) setInstalled();
    })
    .catch(() => undefined);

  if (process.env.NODE_ENV === 'production' && 'serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/admin-sw.js', { scope: '/admin', updateViaCache: 'none' }).catch(() => {
      // The console works the same without it; only the offline page is missing.
    });
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  start();
  return () => {
    listeners.delete(listener);
  };
}

function useInstallState(): InstallState {
  return useSyncExternalStore(subscribe, () => state, () => INITIAL);
}

/** Worth offering here: not installed, and this browser can install it one way or another. */
function canOffer(s: InstallState): boolean {
  return s.ready && !s.installed && (s.canPrompt || s.platform !== 'desktop');
}

async function install() {
  if (!offer) {
    update({ dialogOpen: true });
    return;
  }
  const current = offer;
  update({ prompting: true });
  try {
    await current.prompt();
    const choice = await current.userChoice;
    // An offer works once. If the admin said no, the steps stay one tap away.
    offer = null;
    update({ canPrompt: false, dialogOpen: false });
    if (choice.outcome === 'accepted') setInstalled();
  } catch {
    offer = null;
    update({ canPrompt: false, dialogOpen: true });
  } finally {
    update({ prompting: false });
  }
}

function closeDialog() {
  if (state.dialogOpen) update({ dialogOpen: false });
}

function snooze() {
  writeNote(SNOOZE_KEY, String(Date.now() + SNOOZE_MS));
  update({ snoozed: true });
}

/** The button in Settings, with its install steps. Red until the app is installed, then it is gone. */
export function AdminInstallButton() {
  const s = useInstallState();
  if (!canOffer(s)) return null;
  return (
    <>
      <button
        aria-label={`Install the ${ADMIN_APP_NAME} app`}
        className={styles.navButton}
        onClick={() => void install()}
        title={`Install ${ADMIN_APP_NAME} on this device`}
        type="button"
      >
        <AppPhoneIcon size={18} weight="bold" />
        <span className={styles.navLabel}>Get app</span>
      </button>
      <InstallDialog s={s} />
    </>
  );
}

/** The banner at the top of the console, plus the install steps. */
export function AdminInstallBanner() {
  const s = useInstallState();
  return (
    <>
      {canOffer(s) && !s.snoozed && (
        <section aria-labelledby="admin-app-banner-title" className={styles.banner}>
          <Image alt="" className={styles.bannerIcon} height={56} src={adminAppIconUrl('192')} unoptimized width={56} />
          <div className={styles.bannerText}>
            <h2 id="admin-app-banner-title">Put {ADMIN_APP_NAME} on your phone</h2>
            <p>Orders and new sales in one tap. Full screen, no browser bar, and it opens straight into the admin.</p>
          </div>
          <div className={styles.bannerActions}>
            <button className={styles.primary} disabled={s.prompting} onClick={() => void install()} type="button">
              <InstallIcon size={17} />
              {s.prompting ? 'Opening…' : s.canPrompt ? 'Install app' : 'How to add it'}
            </button>
            <button className={styles.secondary} onClick={snooze} type="button">Not now</button>
          </div>
        </section>
      )}
      <InstallDialog s={s} />
    </>
  );
}

function ShareGlyph() {
  return (
    <svg aria-hidden="true" className={styles.inlineIcon} fill="none" height="17" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" viewBox="0 0 24 24" width="17">
      <path d="M12 3v12" />
      <path d="m8 7 4-4 4 4" />
      <path d="M8 10H6.5A1.5 1.5 0 0 0 5 11.5v8A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5v-8a1.5 1.5 0 0 0-1.5-1.5H16" />
    </svg>
  );
}

function InstallDialog({ s }: { s: InstallState }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (s.dialogOpen && !dialog.open) dialog.showModal();
    if (!s.dialogOpen && dialog.open) dialog.close();
  }, [s.dialogOpen]);

  const done = (label: string) => (
    <button className={`${styles.primary} ${styles.wide}`} onClick={setInstalled} type="button">{label}</button>
  );

  let body;
  if (s.canPrompt) {
    body = (
      <>
        <p className={styles.lead}>One tap and it is on this device, with its own icon.</p>
        <button className={`${styles.primary} ${styles.wide}`} disabled={s.prompting} onClick={() => void install()} type="button">
          <InstallIcon size={17} />
          {s.prompting ? 'Opening…' : 'Install now'}
        </button>
      </>
    );
  } else if (s.platform === 'ios') {
    body = (
      <>
        <ol className={styles.steps}>
          <li><span>Tap <strong>Share</strong> <ShareGlyph /> {s.safari ? 'in Safari’s toolbar' : 'in your browser'}.</span></li>
          <li><span>Scroll down and tap <strong>Add to Home Screen</strong>.</span></li>
          <li><span>Keep <strong>Open as Web App</strong> on, then tap <strong>Add</strong>.</span></li>
        </ol>
        <p className={styles.tip}>
          {s.safari ? '' : 'No Add to Home Screen? Open this page in Safari and try again. '}
          On iPhone the app keeps its own sign-in, so sign in once inside it.
        </p>
        {done('I’ve added it')}
      </>
    );
  } else if (s.platform === 'mac-safari') {
    body = (
      <>
        <ol className={styles.steps}>
          <li><span>In the menu bar, choose <strong>File › Add to Dock</strong>.</span></li>
          <li><span>Click <strong>Add</strong>.</span></li>
        </ol>
        {done('I’ve added it')}
      </>
    );
  } else {
    body = (
      <>
        <ol className={styles.steps}>
          <li><span>Open the browser menu <strong>⋮</strong> (top right).</span></li>
          <li><span>Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.</span></li>
          <li><span>Tap <strong>Install</strong> to confirm.</span></li>
        </ol>
        <p className={styles.tip}>Don’t see it? Open this page in Chrome and try again.</p>
        {done('I’ve installed it')}
      </>
    );
  }

  return (
    <dialog
      aria-labelledby="admin-app-dialog-title"
      className={styles.dialog}
      onClick={(event) => { if (event.target === event.currentTarget) closeDialog(); }}
      onClose={closeDialog}
      ref={ref}
    >
      <div className={styles.dialogBody}>
        <div className={styles.dialogHead}>
          <Image alt="" className={styles.dialogIcon} height={48} src={adminAppIconUrl('192')} unoptimized width={48} />
          <div>
            <h2 id="admin-app-dialog-title">Install {ADMIN_APP_NAME}</h2>
            <p>Opens straight into the admin, full screen.</p>
          </div>
          <button aria-label="Close" className={styles.close} onClick={closeDialog} type="button">
            <XIcon size={18} />
          </button>
        </div>
        {body}
        <p className={styles.note}>For admins only. Anyone else who opens it sees the sign-in screen, and customers are never offered the app.</p>
      </div>
    </dialog>
  );
}
