import { ShopGrid } from '@/components/commerce/ShopGrid';
import { Hero, type HeroLook } from '@/components/home/Hero';
import { PreorderTeaser } from '@/components/home/PreorderTeaser';
import { PrintBand, type PrintShot } from '@/components/home/PrintBand';
import { Steps } from '@/components/home/Steps';
import { TypeTiles, type TypeTile } from '@/components/home/TypeTiles';
import { WeightScale, type WeightItem } from '@/components/home/WeightScale';
import { getVisibleDbProducts } from '@/lib/catalog-db';
import { shopOffers } from '@/lib/discounts-db';
import { currentStaff } from '@/lib/admin-auth';
import { can } from '@/lib/staff-permissions';
import { pickHeroProduct, resolveHero, stockedColors, type HeroSlide } from '@/lib/hero-product';
import { getHeroPicksOrAutomatic } from '@/lib/homepage-settings-db';
import { getProductStockSummary } from '@/lib/inventory';
import {
  KIND_LABELS,
  kindsIn,
  colorImage,
  colorTones,
  colorsWithPhotos,
  coverImage,
  displayColorName,
  displayProductName,
  inkOn,
  productGsm,
  productKind,
  swatchBackground
} from '@/lib/product-display';
import { getWholesaleRule } from '@/lib/wholesale';
import type { Product } from '@/types/product';

export const dynamic = 'force-dynamic';

/** What the hero needs to draw one picture: the colour it glows in and the product it sells. */
function toLook({ product, color, image }: HeroSlide): HeroLook {
  const colors = product.colors || [];
  // A product shown by its main photo has no colour picked: name its only colour, or count them.
  const shade = color || (colors.length === 1 ? colors[0] : '');
  const tint = (shade && colorTones(shade, product.colorHex?.[shade])[0]) || '#cc2131';
  return {
    color,
    label: shade ? displayColorName(shade) : colors.length > 1 ? `${colors.length} colours` : 'See it',
    image,
    swatch: shade ? swatchBackground(shade, product.colorHex?.[shade]) : tint,
    tint,
    ink: inkOn(tint),
    product: {
      slug: product.slug,
      name: displayProductName(product.name),
      price: product.price,
      gsm: productGsm(product),
      soldOut: getProductStockSummary(product).isSoldOut
    }
  };
}

/**
 * One tile per type of piece. The photo is a single garment (a colour shot)
 * from a piece still on sale, so the tile shows the thing, not a crowd.
 */
function typeTiles(products: Product[]): TypeTile[] {
  return kindsIn(products).map((kind) => {
    const ofKind = products.filter((product) => productKind(product) === kind);
    const onSale = ofKind.filter((product) => !getProductStockSummary(product).isSoldOut);
    const showcase = [...onSale, ...ofKind].find((product) => stockedColors(product).length > 0)
      || [...onSale, ...ofKind].find((product) => colorsWithPhotos(product).length > 0)
      || ofKind[0];
    const color = stockedColors(showcase)[0] || colorsWithPhotos(showcase)[0];
    return {
      kind,
      label: KIND_LABELS[kind].many,
      count: ofKind.length,
      fromPrice: onSale.length ? Math.min(...onSale.map((product) => product.price)) : null,
      image: color ? colorImage(showcase, color) : coverImage(showcase)
    };
  });
}

/** Shirts in order of fabric weight; caps and anything without a weight sit this one out. */
function weightItems(products: Product[]): WeightItem[] {
  return products
    .flatMap((product) => {
      const gsm = productGsm(product);
      const kind = productKind(product);
      if (!gsm || kind === 'caps') return [];
      return [{
        slug: product.slug,
        name: displayProductName(product.name),
        kind: KIND_LABELS[kind].one,
        gsm,
        price: product.price,
        image: coverImage(product)
      }];
    })
    .sort((a, b) => a.gsm - b.gsm || a.price - b.price);
}

/**
 * Three shirts for the print card: dark, light and a colour. Taken from a hero
 * product when one has enough colour photos, otherwise from the product the
 * site would lead with. Decorative, so sold-out colours are fine here.
 */
function printShots(heroProducts: Product[], products: Product[]): PrintShot[] {
  const source = [...heroProducts, pickHeroProduct(products)]
    .find((product): product is Product => Boolean(product && colorsWithPhotos(product).length >= 3));
  if (!source) return [];
  const colors = colorsWithPhotos(source);
  const byName = (pattern: RegExp) => colors.find((color) => pattern.test(color));
  const dark = byName(/^black$/i) || colors[0];
  const light = [byName(/^white$/i), byName(/cream/i), ...colors].find((color): color is string => Boolean(color) && color !== dark)!;
  const colour = colors.find((color) => color !== dark && color !== light && !/black|white|grey|gray|cream/i.test(color))
    || colors.find((color) => color !== dark && color !== light)!;
  return [dark, colour, light].map((color) => ({ image: colorImage(source, color) }));
}

export default async function HomePage() {
  // Already in the admin's shop order, so everything below follows it.
  const [products, heroPicks, { offers }, staff] = await Promise.all([
    getVisibleDbProducts(),
    getHeroPicksOrAutomatic(),
    // Without the discounts the shop still opens.
    shopOffers().catch(() => ({ offers: [] })),
    currentStaff()
  ]);
  const hero = resolveHero(products, heroPicks);
  const looks = hero.slides.map(toLook);
  const bulkMins = products.map((product) => getWholesaleRule(product)?.minQuantity).filter((min): min is number => Boolean(min));

  return (
    <>
      {/* Keyed by what it shows, so a new choice in the admin starts from its first picture. */}
      <Hero
        canEdit={can(staff, 'shop_look')}
        key={looks.map((look) => `${look.product.slug}:${look.color}`).join('|')}
        looks={looks}
      />
      <TypeTiles tiles={typeTiles(products)} />
      <Steps bulkMin={bulkMins.length ? Math.min(...bulkMins) : null} />
      <PreorderTeaser />
      <WeightScale items={weightItems(products)} />
      <ShopGrid id="shop" offers={offers} products={products} />
      <PrintBand shots={printShots(hero.products, products)} />
    </>
  );
}
