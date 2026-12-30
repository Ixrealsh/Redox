import { siteMeta } from '@/lib/metadata';

const originOf = (address: string): URL | null => {
  try {
    return new URL(address);
  } catch {
    return null;
  }
};

/** An address that only exists on someone's own computer. */
const isTestCopy = ({ hostname }: URL): boolean => ['localhost', '127.0.0.1', '[::1]'].includes(hostname) || hostname.endsWith('.localhost') || hostname.endsWith('.test');

/**
 * The address that goes into links people open somewhere else: invites, the page
 * Paystack sends a customer back to, order tracking, product links for the bot.
 *
 * The live shop always uses the one address in `siteMeta`. A mistyped
 * NEXT_PUBLIC_SITE_URL on the host once sent all of these to a site that does not
 * exist, so that setting only counts for a test copy (localhost).
 */
export function resolveSiteUrl(request?: Request): string {
  const configured = originOf((process.env.NEXT_PUBLIC_SITE_URL || '').trim());
  if (configured && isTestCopy(configured)) return configured.origin;

  // While developing, a link leads back to the copy it was made on.
  if (request && process.env.NODE_ENV === 'development') {
    const host = request.headers.get('host');
    if (host) return `${request.headers.get('x-forwarded-proto') || 'http'}://${host}`;
  }

  return siteMeta.siteUrl;
}
