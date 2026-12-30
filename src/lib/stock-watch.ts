import { hasTrackedInventory } from '@/lib/inventory';
import type { Product } from '@/types/product';

/** Which sizes will be gone soon, judged by how fast each one really sells. Safe to import anywhere. */

/** Pieces sold of one colour and size. */
export type Sold = Map<string, { week: number; month: number }>;
export const soldKey = (slug: string, color: string, size: string): string => `${slug}\n${color}\n${size}`;

/** So few left that the next customer or two may miss it, however slowly it sells. */
const FEW = 3;

/** Counted sizes with a handful left, or fewer than a normal week sells. The most urgent first. */
export function runningLow(product: Pick<Product, 'slug' | 'variants'>, sold: Sold): { color: string; size: string; left: number }[] {
  return product.variants
    .filter(hasTrackedInventory)
    .map(({ color, size, inventory }) => ({ color, size, left: Number(inventory), week: sold.get(soldKey(product.slug, color, size))?.week ?? 0 }))
    .filter(({ left, week }) => left <= Math.max(FEW, week))
    .sort((a, b) => a.left / Math.max(1, a.week) - b.left / Math.max(1, b.week) || a.left - b.left)
    .map(({ color, size, left }) => ({ color, size, left }));
}

/** What sells most first, what is sold out last, everything else in the shop's own order. */
export function bestFirst<T extends Pick<Product, 'slug' | 'variants'>>(products: T[], sold: Sold, soldOut: (product: T) => boolean): T[] {
  const pieces = new Map<string, number>();
  for (const [key, { month }] of sold) { const slug = key.split('\n')[0]!; pieces.set(slug, (pieces.get(slug) ?? 0) + month); }
  return products
    .map((product, index) => ({ product, index, gone: Number(soldOut(product)), count: pieces.get(product.slug) ?? 0 }))
    .sort((a, b) => a.gone - b.gone || b.count - a.count || a.index - b.index)
    .map(({ product }) => product);
}
