import type { Product } from '@/types/product';
import { getProductStockSummary, isVariantInStock } from '@/lib/inventory';
import { colorImage, colorsWithPhotos, coverImage, productKind } from '@/lib/product-display';

/** On automatic, the hero shows at most this many colours of its shirt. */
export const MAX_HERO_LOOKS = 8;

/** How many products the admin can put in the homepage picture. */
export const MAX_HERO_PRODUCTS = 6;

/** Pictures in the hero when the admin chose them. More than this and nobody sees the last one. */
export const MAX_CHOSEN_LOOKS = 12;

/** Product ids are stored as VARCHAR(100). */
const MAX_ID_LENGTH = 100;
const MAX_COLORS_PER_PICK = 40;
const MAX_COLOR_LENGTH = 100;

/** One product the admin put in the homepage picture. No colours listed means all of them. */
export interface HeroPick {
  productId: string;
  colors: string[];
}

/** One picture in the hero. An empty colour means the product's main photo. */
export interface HeroSlide {
  product: Product;
  color: string;
  image: string;
}

export interface ResolvedHero {
  slides: HeroSlide[];
  /** The products on show, in order. */
  products: Product[];
  /** True when the site chose, because the admin has not or their picks are all gone. */
  automatic: boolean;
}

/** Colours with their own photo and at least one size left: the ones worth sending people to. */
export function stockedColors(product: Product): string[] {
  return colorsWithPhotos(product).filter((color) =>
    (product.variants || []).some((variant) => variant.color === color && isVariantInStock(variant))
  );
}

/**
 * Which product leads the homepage when the admin has not chosen one.
 *
 * It is the first product in the shop order that can fill the hero — at least
 * two colour photos with stock (caps need three, since a tee says "apparel"
 * faster). If nothing qualifies on stocked colours, the first product with
 * enough colour photos at all leads instead.
 */
export function pickHeroProduct(products: Product[]): Product | null {
  const leads = (colorsOf: (product: Product) => string[]) =>
    products.find((product) => {
      if (getProductStockSummary(product).isSoldOut) return false;
      const needed = productKind(product) === 'caps' ? 3 : 2;
      return colorsOf(product).length >= needed;
    }) || null;

  return leads(stockedColors) || leads(colorsWithPhotos);
}

/** Whether a product has any photo to show. Without one it cannot be the homepage picture. */
export function canLeadHomepage(product: Product): boolean {
  return Boolean(coverImage(product)) || colorsWithPhotos(product).length > 0;
}

function toSlides(product: Product, colors: string[]): HeroSlide[] {
  return colors.map((color) => ({ product, color, image: colorImage(product, color) }));
}

/** Every picture one chosen product would like to show, best first. */
function wantedSlides(product: Product, pick: HeroPick): HeroSlide[] {
  const withPhotos = colorsWithPhotos(product);
  // A colour renamed or removed since it was ticked simply drops out.
  const ticked = withPhotos.filter((color) => pick.colors.includes(color));
  if (ticked.length > 0) return toSlides(product, ticked);

  const stocked = stockedColors(product);
  if (stocked.length > 0) return toSlides(product, stocked);
  if (withPhotos.length > 0) return toSlides(product, withPhotos);

  const image = coverImage(product);
  return image ? [{ product, color: '', image }] : [];
}

/**
 * What the homepage picture shows.
 *
 * The admin's picks win, in the admin's order, whatever the shop order, stock or
 * number of colours. A pick that is hidden, deleted or has no photo is skipped;
 * with none left the site goes back to choosing on its own, so the homepage is
 * never empty.
 *
 * Shared by the homepage and the admin panel, so the panel always previews
 * exactly what the site shows. Pass only products a customer may see.
 */
export function resolveHero(products: Product[], picks: HeroPick[]): ResolvedHero {
  const byId = new Map(products.map((product) => [product.id, product]));
  const wanted = picks
    .slice(0, MAX_HERO_PRODUCTS)
    .flatMap((pick) => {
      const product = byId.get(pick.productId);
      const slides = product ? wantedSlides(product, pick) : [];
      return product && slides.length > 0 ? [{ product, slides }] : [];
    });

  if (wanted.length > 0) {
    // Deal the places out one round at a time, so a shirt in twelve colours
    // cannot push the next product off the homepage.
    const given = wanted.map(() => 0);
    let left = MAX_CHOSEN_LOOKS;
    for (let dealt = true; dealt && left > 0; ) {
      dealt = false;
      for (let index = 0; index < wanted.length && left > 0; index += 1) {
        if (given[index] >= wanted[index].slides.length) continue;
        given[index] += 1;
        left -= 1;
        dealt = true;
      }
    }
    return {
      slides: wanted.flatMap(({ slides }, index) => slides.slice(0, given[index])),
      products: wanted.map(({ product }) => product),
      automatic: false
    };
  }

  const product = pickHeroProduct(products);
  if (!product) return { slides: [], products: [], automatic: true };
  const stocked = stockedColors(product);
  const colors = stocked.length >= 2 ? stocked : colorsWithPhotos(product);
  return { slides: toSlides(product, colors.slice(0, MAX_HERO_LOOKS)), products: [product], automatic: true };
}

/**
 * Validates picks sent to the API. An empty list is valid and means "choose for
 * me". Returns null for anything malformed.
 */
export function parseHeroPicks(input: unknown): HeroPick[] | null {
  if (!Array.isArray(input) || input.length > MAX_HERO_PRODUCTS) return null;

  const picks: HeroPick[] = [];
  for (const value of input) {
    if (!value || typeof value !== 'object') return null;
    const { productId, colors } = value as { productId?: unknown; colors?: unknown };
    if (typeof productId !== 'string') return null;
    const id = productId.trim();
    if (!id || id.length > MAX_ID_LENGTH || picks.some((pick) => pick.productId === id)) return null;
    if (colors !== undefined && !Array.isArray(colors)) return null;
    const list = (colors as unknown[] | undefined) ?? [];
    if (list.length > MAX_COLORS_PER_PICK) return null;
    if (!list.every((color): color is string => typeof color === 'string' && color.length > 0 && color.length <= MAX_COLOR_LENGTH)) return null;
    picks.push({ productId: id, colors: Array.from(new Set(list)) });
  }
  return picks;
}

export function sameHeroPicks(a: HeroPick[], b: HeroPick[]): boolean {
  return a.length === b.length && a.every((pick, index) => {
    const other = b[index];
    return pick.productId === other.productId
      && pick.colors.length === other.colors.length
      && pick.colors.every((color) => other.colors.includes(color));
  });
}
