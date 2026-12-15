import type { Product } from '@/types/product';

/**
 * Products the shopper has already seen on a card, kept in memory for this tab.
 *
 * A product page is rendered on the server, so opening one used to mean staring
 * at the old page until the database answered. The card already holds every
 * field the product page needs, so `products/[slug]/loading.tsx` renders the
 * page straight from here the moment the link is tapped, and the server's
 * fresh copy replaces it a beat later (with the same stock checks at checkout).
 *
 * Browser-only: on the server this map is never written, so it stays empty and
 * the loading screen falls back to a skeleton.
 */
const seen = new Map<string, Product>();
const previewed = new Map<string, number>();

/** How long after a preview the real page counts as its continuation. */
const HANDOFF_WINDOW_MS = 15_000;

function keysFor(slug: string) {
  const keys = new Set<string>([slug]);
  try {
    keys.add(decodeURIComponent(slug));
  } catch {
    /* A malformed escape is just looked up as typed. */
  }
  keys.add(encodeURIComponent(slug));
  return keys;
}

export function rememberProduct(product: Product) {
  if (typeof window === 'undefined' || !product?.slug) return;
  seen.set(product.slug, product);
  if (product.id) seen.set(product.id, product);
}

export function rememberProducts(products: Product[]) {
  products.forEach(rememberProduct);
}

export function getRememberedProduct(slug: string | undefined): Product | undefined {
  if (!slug) return undefined;
  for (const key of keysFor(slug)) {
    const product = seen.get(key);
    if (product) return product;
  }
  return undefined;
}

/** Called by the instant preview so the real page does not replay its entrance. */
export function markPreviewShown(product: Product) {
  previewed.set(product.id, Date.now());
}

/**
 * True just after a preview of this product: the real page swapping in should
 * not fade in a second time. Read-only, so React's double-run of state
 * initialisers in development gets the same answer both times.
 */
export function wasJustPreviewed(productId: string): boolean {
  const shownAt = previewed.get(productId);
  return shownAt !== undefined && Date.now() - shownAt < HANDOFF_WINDOW_MS;
}
