/**
 * REDOX Admin: the admin console as an app on the admin's phone (or computer).
 *
 * Only the console is installable. The shop is a website and offers no app,
 * and the console's manifest is only linked, and only served, to a signed-in
 * admin (see app/admin/page.tsx and app/admin/app.webmanifest/route.ts).
 */
export const ADMIN_APP_NAME = 'REDOX Admin';
export const ADMIN_APP_PATH = '/admin';
export const ADMIN_MANIFEST_PATH = '/admin/app.webmanifest';
export const ADMIN_THEME_COLOR = '#050505';

/** Bump when the icon artwork changes, so phones fetch the new one. */
const ICON_VERSION = '1';

export const ADMIN_ICON_VARIANTS = {
  '192': { size: 192, maskable: false },
  '512': { size: 512, maskable: false },
  maskable: { size: 512, maskable: true },
  apple: { size: 180, maskable: false }
} as const;

export type AdminIconVariant = keyof typeof ADMIN_ICON_VARIANTS;

export function adminAppIconUrl(variant: AdminIconVariant): string {
  return `/admin/app-icon/${variant}?v=${ICON_VERSION}`;
}

export function buildAdminManifest(origin: string) {
  return {
    id: ADMIN_APP_PATH,
    name: ADMIN_APP_NAME,
    short_name: ADMIN_APP_NAME,
    description: 'Orders, sales and products for REDOXDESIGNX, one tap from your Home Screen.',
    // The app opens straight into the console, and stays there: the shop opens
    // in the browser, never inside the admin app.
    start_url: ADMIN_APP_PATH,
    scope: ADMIN_APP_PATH,
    display: 'standalone',
    background_color: ADMIN_THEME_COLOR,
    theme_color: ADMIN_THEME_COLOR,
    lang: 'en',
    dir: 'ltr',
    categories: ['business', 'productivity'],
    icons: [
      { src: adminAppIconUrl('192'), sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: adminAppIconUrl('512'), sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: adminAppIconUrl('maskable'), sizes: '512x512', type: 'image/png', purpose: 'maskable' }
    ],
    // Lets the console ask the browser "am I installed already?", so the
    // install offer disappears for good once the app is on the device.
    related_applications: [{ platform: 'webapp', url: new URL(ADMIN_MANIFEST_PATH, origin).toString() }],
    prefer_related_applications: false
  };
}
