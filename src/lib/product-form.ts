import { z } from 'zod';
import { MIN_WHOLESALE_QUANTITY } from '@/lib/wholesale';
import type { Product, Variant } from '@/types/product';

/** What the product page sends, checked the same way on the screen and on the server. */

const text = (max: number) => z.string().trim().max(max);
/** A photo that was really uploaded. Never the picture itself pasted in as text, which would bloat every page of the shop. */
const photo = z.string().trim().max(600).regex(/^(https:\/\/res\.cloudinary\.com\/|https:\/\/images\.unsplash\.com\/|\/assets\/)/, 'Upload the photo again.');

export const sizeSchema = z.object({
  size: text(30).min(1, 'Type every size, or take the empty one off.'),
  /** null: in stock, not counted. 0: sold out. */
  stock: z.number().int().min(0).max(100_000).nullable()
});

export const colourSchema = z.object({
  name: text(60).min(1, 'Type a name for every colour.'),
  hex: z.string().regex(/^#[0-9a-f]{6}$/i).nullable(),
  photos: z.array(photo).max(20),
  sizes: z.array(sizeSchema).max(40)
});

export const BADGES = ['NEW', 'SALE', 'LIMITED', 'SOLD OUT', 'COMING SOON'] as const;

export const productFields = z.object({
  name: text(120).min(2, 'Type the product’s name.'),
  price: z.number({ error: 'Type the price.' }).positive('Type the price.').max(1_000_000),
  category: text(80).min(1, 'Choose what kind of product it is.'),
  description: text(4000),
  colours: z.array(colourSchema).min(1, 'Add at least one colour.').max(60),
  /** The photo on the shop card. One of the photos above, or its own. */
  cover: photo.nullable(),
  badge: z.enum(BADGES).nullable(),
  wholesale: z.object({ minQuantity: z.number().int().min(MIN_WHOLESALE_QUANTITY).max(10_000), unitPrice: z.number().positive().max(1_000_000) }).nullable(),
  material: text(200),
  fit: text(200),
  details: z.array(text(300)).max(30),
  care: z.array(text(300)).max(30)
});

export type ProductFields = z.infer<typeof productFields>;
export type ColourFields = z.infer<typeof colourSchema>;

/** What is still wrong, in one sentence, or null. */
export function productProblem(fields: ProductFields): string | null {
  const parsed = productFields.safeParse(fields);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? 'Check the form.';
  const seen = new Set<string>();
  for (const colour of fields.colours) {
    const key = colour.name.trim().toLowerCase();
    if (seen.has(key)) return `${colour.name} is there twice.`;
    seen.add(key);
    if (!colour.sizes.length) return `Add at least one size to ${colour.name}.`;
    const sizes = colour.sizes.map((size) => size.size.trim().toLowerCase());
    if (new Set(sizes).size !== sizes.length) return `${colour.name} has the same size twice.`;
  }
  if (!coverOf(fields)) return 'Add at least one photo.';
  if (fields.wholesale && fields.wholesale.unitPrice >= fields.price) return 'The bulk price must be lower than the price.';
  return null;
}

export const coverOf = (fields: Pick<ProductFields, 'cover' | 'colours'>): string => fields.cover || fields.colours.flatMap((colour) => colour.photos)[0] || '';

/** The hex old products carry when nobody chose one; the shop reads the colour's name instead. */
export const NO_HEX = '#555555';
export const slugOf = (value: string): string => value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

const stockOf = (variant: Variant): number | null => (variant.stockStatus === 'out_of_stock' || variant.inventory === 0 ? 0 : (variant.inventory ?? null));

export function fieldsOf(product: Product): ProductFields {
  const names = [...new Set([...product.colors, ...product.variants.map((variant) => variant.color)])].filter(Boolean);
  const photosOf = (colour: string) => (product.colorImages?.[colour] ?? []).filter(Boolean);
  const onVariants = names.flatMap(photosOf);
  return {
    name: product.name,
    price: product.price,
    category: product.category.trim(),
    description: product.description,
    colours: names.map((name) => ({
      name,
      hex: product.colorHex?.[name] && product.colorHex[name].toLowerCase() !== NO_HEX && /^#[0-9a-f]{6}$/i.test(product.colorHex[name]) ? product.colorHex[name] : null,
      photos: photosOf(name),
      sizes: product.variants.filter((variant) => variant.color === name).map((variant) => ({ size: variant.size, stock: stockOf(variant) }))
    })),
    cover: product.image && !(onVariants[0] === product.image) ? product.image : null,
    badge: product.badge ?? null,
    wholesale: product.wholesale ?? null,
    material: product.material,
    fit: product.fit,
    details: product.details,
    care: product.care
  };
}

export const EMPTY_PRODUCT: ProductFields = {
  name: '', price: 0, category: '', description: '',
  colours: [{ name: 'Black', hex: null, photos: [], sizes: ['S', 'M', 'L', 'XL', 'XXL'].map((size) => ({ size, stock: null })) }],
  cover: null, badge: null, wholesale: null, material: '100% Cotton', fit: 'True to size', details: [], care: []
};

/** The columns these fields become. Sizes the product had keep their own id and code. */
export function columnsOf(id: string, fields: ProductFields, had: Variant[] = []) {
  const known = new Map(had.map((variant) => [`${variant.color}\n${variant.size}`, variant]));
  const variants: Variant[] = fields.colours.flatMap((colour) => colour.sizes.map(({ size, stock }) => {
    const before = known.get(`${colour.name}\n${size}`);
    const code = `${id}-${slugOf(colour.name)}-${slugOf(size)}`;
    return { id: before?.id || code, size, color: colour.name, inventory: stock, stockStatus: stock === 0 ? 'out_of_stock' as const : 'in_stock' as const, sku: before?.sku || `RD-${code}`.toUpperCase() };
  }));
  const colorImages = Object.fromEntries(fields.colours.map((colour) => [colour.name, colour.photos]));
  const image = coverOf(fields);
  return {
    name: fields.name, price: fields.price, category: fields.category, description: fields.description, badge: fields.badge,
    image, secondaryImage: fields.colours[0]?.photos[0] || image, imageAlt: fields.name,
    colors: fields.colours.map((colour) => colour.name),
    colorHex: Object.fromEntries(fields.colours.map((colour) => [colour.name, colour.hex || NO_HEX])),
    colorImages, variants, wholesale: fields.wholesale,
    material: fields.material, fit: fields.fit, details: fields.details.filter(Boolean), care: fields.care.filter(Boolean)
  };
}

export type ProductColumns = ReturnType<typeof columnsOf>;

const sameStock = (a?: Variant, b?: Variant) => stockOf(a ?? ({} as Variant)) === stockOf(b ?? ({} as Variant));

/**
 * Stock moves while someone has the product page open: customers keep buying.
 * Only the sizes this person changed take their new number; every other size
 * keeps what the database says now, so saving a new name never undoes a sale.
 */
export function mergeStock(edited: Variant[], opened: Variant[], now: Variant[]): Variant[] {
  const at = (list: Variant[]) => new Map(list.map((variant) => [`${variant.color}\n${variant.size}`, variant]));
  const [was, is] = [at(opened), at(now)];
  return edited.map((variant) => {
    const key = `${variant.color}\n${variant.size}`;
    const [before, current] = [was.get(key), is.get(key)];
    return before && current && sameStock(variant, before) ? { ...variant, inventory: current.inventory ?? null, stockStatus: current.stockStatus ?? 'in_stock' } : variant;
  });
}
