import { createHash } from 'node:crypto';
import { isDbConfigured, sql } from './db';
import { phonePaymentGuardSql } from './phone-payment-sql';
import { orderNumberIndexSql, orderNumberSchemaSql } from './order-number-sql';
import { cache } from 'react';
import { earnsOrderNumber, formatOrderNumber, parsePublicOrderId } from './order-reference';
import { 
  products as mockProducts, 
  drops as mockDrops,
  collections as mockCollections,
  lookbooks as mockLookbooks
} from '@/data/catalog';
import {
  isProductVisible,
  isVariantInStock,
  normalizeVariantStock,
  visibleProducts
} from '@/lib/inventory';
import { SERVICE_CHARGE_RATE } from '@/lib/format';
import { normalizeWholesaleRule } from '@/lib/wholesale';
import { normalizeDeliveryMethod, usesRelay } from '@/lib/delivery';
import { parseRelayInfo, type RelayOrderInfo } from '@/lib/relay-shared';
import {
  AUTO_DELIVER_AFTER_HOURS,
  isAutoDeliveryDue,
  isInFulfilment,
  nextFulfilmentStartedAt
} from '@/lib/auto-delivery';
import type {
  Product,
  Drop,
  Collection,
  LookbookIssue,
  Order,
  OrderExtra,
  OrderItem,
  PaymentStatus,
  PaymentVerificationSource
} from '@/types/product';
import type { Actor } from '@/lib/activity';

export interface WaitlistSignup {
  id: number;
  email: string;
  dropSlug: string;
  createdAt: string;
}

// ----------------------------------------------------
// Product Row Mapping Helpers
// ----------------------------------------------------
function safeParseJson<T>(val: any, fallback: T): T {
  if (val == null) return fallback;
  if (typeof val === 'object') return val as T;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function safeStringArray(val: any, fallback: string[] = []): string[] {
  if (Array.isArray(val)) return val.map((x) => String(x || '').trim()).filter(Boolean);
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.map((x) => String(x || '').trim()).filter(Boolean);
      } catch {}
    }
    // Postgres array format "{item1,item2}"
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      return trimmed
        .slice(1, -1)
        .split(',')
        .map((s) => s.replace(/^"|"$/g, '').trim())
        .filter(Boolean);
    }
    return trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return fallback;
}

export function mapProductRow(row: any): Product {
  const parsedVariants = safeParseJson<any[]>(row.variants, []);
  const variants = Array.isArray(parsedVariants) ? parsedVariants.map(normalizeVariantStock) : [];
  const price = Number(row.price) || 0;

  return {
    id: String(row.id || ''),
    slug: String(row.slug || ''),
    name: String(row.name || ''),
    collectionSlug: String(row.collection_slug || ''),
    collectionName: String(row.collection_name || ''),
    category: String(row.category || ''),
    price,
    visibility: row.visibility === 'hidden' ? 'hidden' : 'visible',
    wholesale: normalizeWholesaleRule(
      { minQuantity: row.wholesale_min_quantity, unitPrice: row.wholesale_price },
      price
    ),
    badge: row.badge || undefined,
    image: String(row.image || ''),
    secondaryImage: row.secondary_image || undefined,
    imageAlt: String(row.image_alt || row.name || ''),
    colors: safeStringArray(row.colors, ['Obsidian Black']),
    colorHex: safeParseJson<Record<string, string>>(row.color_hex, { 'Obsidian Black': '#090909' }),
    variants,
    description: String(row.description || ''),
    story: String(row.story || ''),
    details: safeStringArray(row.details, []),
    care: safeStringArray(row.care, []),
    material: String(row.material || '100% Cotton'),
    fit: String(row.fit || 'True to size'),
    rating: Number(row.rating) || 0,
    reviewCount: Number(row.review_count) || 0,
    colorImages: safeParseJson<Record<string, string[]>>(row.color_images, {})
  };
}

// ----------------------------------------------------
// Drop Row Mapping
// ----------------------------------------------------
function mapDropRow(row: any): Drop {
  return {
    slug: row.slug,
    name: row.name,
    status: row.status as 'live' | 'upcoming' | 'archive',
    releaseDate: new Date(row.release_date).toISOString(),
    itemCount: Number(row.item_count),
    summary: row.summary,
    image: row.image
  };
}

// ----------------------------------------------------
// Collection Row Mapping
// ----------------------------------------------------
function mapCollectionRow(row: any): Collection {
  return {
    slug: row.slug,
    name: row.name,
    tagline: row.tagline,
    description: row.description,
    image: row.image,
    productSlugs: row.product_slugs || []
  };
}

// ----------------------------------------------------
// Lookbook Row Mapping
// ----------------------------------------------------
function mapLookbookRow(row: any): LookbookIssue {
  return {
    slug: row.slug,
    title: row.title,
    season: row.season,
    dek: row.dek,
    image: row.image,
    featuredProductSlugs: row.featured_product_slugs || []
  };
}

// ----------------------------------------------------
// Products Getters / Setters
// ----------------------------------------------------

/**
 * Brings the products table up to date. Mirrors `ensureOrdersSchema`: additive,
 * idempotent, and memoised so it costs one round trip per process rather than
 * one per request.
 *
 * The table itself is created by the admin panel's "Initialize Database" button,
 * so this only ever adds what a later build needs — it must never be the thing
 * that creates the table, or a fresh deploy would race the seeder.
 */
let productsSchemaPromise: Promise<void> | null = null;

/**
 * Runs a set of table changes once per version of itself, for every server
 * together. Each new server used to repeat all of them (some thirty questions to
 * the database) before its first customer got an answer; now it asks one. The
 * version is read from the statements themselves, so changing them is enough.
 */
async function applyOncePerVersion(name: string, source: string, apply: () => Promise<void>): Promise<void> {
  const mark = `${name}:${createHash('sha256').update(source).digest('hex').slice(0, 24)}`;
  try {
    if ((await sql`SELECT 1 FROM schema_migrations WHERE name = ${mark}`).length > 0) return;
  } catch (error: any) {
    // 42P01: a brand-new database without the table yet.
    if (error?.code !== '42P01') throw error;
  }
  await apply();
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name VARCHAR(160) PRIMARY KEY, applied_at TIMESTAMP WITH TIME ZONE DEFAULT NOW())`;
  // Only the newest version stays marked, so going back to an older build applies that build's again.
  await sql`DELETE FROM schema_migrations WHERE name LIKE ${name + ':%'} AND name <> ${mark}`;
  await sql`INSERT INTO schema_migrations (name) VALUES (${mark}) ON CONFLICT DO NOTHING`;
}

export async function ensureProductsSchema(): Promise<void> {
  if (!isDbConfigured) return;

  if (!productsSchemaPromise) {
    productsSchemaPromise = applyOncePerVersion('products_schema', applyProductsSchema.toString(), applyProductsSchema).catch((error) => {
      // Let the next caller retry rather than caching a permanent failure.
      productsSchemaPromise = null;
      throw error;
    });
  }

  return productsSchemaPromise;
}

async function applyProductsSchema(): Promise<void> {
      // `sort_order` is the shop order the admin arranges: lowest shows first.
      // NULL (never arranged) falls back to newest first, which is exactly how
      // the shop was ordered before the column existed.
      await sql`
        ALTER TABLE products
          ADD COLUMN IF NOT EXISTS visibility VARCHAR(20) NOT NULL DEFAULT 'visible',
          ADD COLUMN IF NOT EXISTS wholesale_min_quantity INTEGER,
          ADD COLUMN IF NOT EXISTS wholesale_price NUMERIC,
          ADD COLUMN IF NOT EXISTS sort_order INTEGER,
          -- Who added it, and whether it still waits for an OK. Only the admin
          -- reads these (admin-products-db.ts); the shop never sees them.
          ADD COLUMN IF NOT EXISTS created_by_id TEXT,
          ADD COLUMN IF NOT EXISTS created_by_name TEXT,
          ADD COLUMN IF NOT EXISTS approval VARCHAR(12) NOT NULL DEFAULT 'ok',
          ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE,
          ADD COLUMN IF NOT EXISTS updated_by_name TEXT
      `;
      // The old editor stamped every product with the same invented "4.8 from 24 reviews".
      await sql`UPDATE products SET rating = 0, review_count = 0 WHERE rating = 4.8 AND review_count = 24`;
}

/**
 * Runs a read, bringing the products table up to date only if the read finds a
 * column missing. The ALTER TABLE in ensureProductsSchema takes a lock and a
 * round trip, and used to run on the first page view of every new server
 * instance; on a table that is already current (the normal case) it is skipped.
 */
async function readProducts<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error: any) {
    // 42703: undefined_column, e.g. `sort_order` on a database not yet migrated.
    if (error?.code !== '42703') throw error;
    await ensureProductsSchema();
    return read();
  }
}

export const getDbProducts = cache(async (): Promise<Product[]> => {
  if (!isDbConfigured) return mockProducts;
  try {
    // Every storefront list (homepage, shop, search, collections) reads through
    // here, so this one ORDER BY is what puts the admin's chosen products first.
    const rows = await readProducts<any[]>(
      () => sql`SELECT * FROM products ORDER BY sort_order ASC NULLS LAST, created_at DESC`
    );
    return rows.map(mapProductRow);
  } catch (error) {
    console.error('Failed to fetch products from Neon Postgres:', error);
    throw error;
  }
});

export const getDbProduct = cache(async (slug: string): Promise<Product | undefined> => {
  if (!slug) return undefined;
  const decoded = decodeURIComponent(slug).trim();
  const raw = slug.trim();

  const findInMock = () =>
    mockProducts.find(
      (p) =>
        p.slug === decoded ||
        p.slug === raw ||
        p.id === decoded ||
        p.id === raw ||
        p.slug.toLowerCase() === decoded.toLowerCase()
    );

  if (!isDbConfigured) return findInMock();

  try {
    // `SELECT *` names no newer column, and mapProductRow defaults them, so
    // this read needs no schema step at all.
    const rows = await sql`
      SELECT * FROM products 
      WHERE slug = ${decoded} 
         OR slug = ${raw} 
         OR id = ${decoded} 
         OR id = ${raw} 
         OR LOWER(slug) = LOWER(${decoded})
      LIMIT 1
    `;
    if (!rows || rows.length === 0) return undefined;
    return mapProductRow(rows[0]);
  } catch (error) {
    console.error(`Failed to fetch product ${slug} from Neon Postgres:`, error);
    throw error;
  }
});

/** Checkout must never price a demo fallback or a stale product on DB failure. */
export async function getDbProductForSale(slug: string): Promise<Product | undefined> {
  if (!isDbConfigured) throw new Error('The database is unavailable. Please try again later.');
  await ensureProductsSchema();
  const rows = await sql`
    SELECT * FROM products
    WHERE slug = ${slug} OR id = ${slug} OR LOWER(slug) = LOWER(${slug})
    LIMIT 1
  `;
  return rows[0] ? mapProductRow(rows[0]) : undefined;
}

/**
 * Everything a customer is allowed to see.
 *
 * Storefront pages must read through here rather than `getDbProducts`, which
 * deliberately returns hidden products too — the admin panel needs them, and so
 * does anything resolving a past order's line items.
 */
export async function getVisibleDbProducts(): Promise<Product[]> {
  return visibleProducts(await getDbProducts());
}

export async function getDbCollectionProducts(collectionSlug: string): Promise<Product[]> {
  const allProducts = await getVisibleDbProducts();
  return allProducts.filter((p) => p.collectionSlug === collectionSlug);
}

/**
 * Saves the shop order the admin arranged: `ids[0]` shows first everywhere the
 * storefront lists products. One statement, so the shop never shows a
 * half-applied order.
 *
 * Products missing from the list keep their current place number. That covers
 * a product created in another tab after this list was loaded — it stays at the
 * front, where new products go, instead of being shuffled to the back.
 *
 * Returns how many products were placed.
 */
export async function saveDbProductOrder(ids: string[]): Promise<number> {
  if (!isDbConfigured || ids.length === 0) return 0;
  await ensureProductsSchema();
  const rows = await sql`
    UPDATE products AS p SET sort_order = o.position
    FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) WITH ORDINALITY AS o(id, position)
    WHERE p.id = o.id
    RETURNING p.id
  `;
  return rows.length;
}

export interface StockSelection {
  color: string;
  size: string;
  quantity: number;
}

/** Only for running without a database. A real one changes stock in a single statement. */
function persistProduct(product: Product, slug: string) {
  const index = mockProducts.findIndex((candidate) => candidate.slug === slug || candidate.id === product.id);
  if (index > -1) mockProducts[index] = product;
}

export interface StockDeltaOptions {
  /**
   * Lets the sale go through even when the recorded stock does not cover it.
   *
   * Only ever set by the admin panel, where the merchant is holding the garment
   * and the database is simply behind. The decrement below already floors at
   * zero, so inventory can never go negative.
   */
  allowShortfall?: boolean;
}

/** Decrement stock for a purchase. Validates availability first and throws if short. */
export async function applyDbProductStockDelta(
  slug: string,
  selections: StockSelection[],
  options: StockDeltaOptions = {}
): Promise<Product | undefined> {
  if (isDbConfigured) {
    const requested = JSON.stringify(selections);
    const allowShortfall = options.allowShortfall === true;
    const rows = await sql`
      UPDATE products AS p SET variants = (
        SELECT COALESCE(jsonb_agg(
          CASE WHEN q.quantity > 0 AND jsonb_typeof(v.value->'inventory') = 'number' THEN
            jsonb_set(
              jsonb_set(v.value, '{inventory}',
                to_jsonb(GREATEST((v.value->>'inventory')::INTEGER - q.quantity, 0))),
              '{stockStatus}', to_jsonb(
                CASE WHEN (v.value->>'inventory')::INTEGER - q.quantity <= 0
                  THEN 'out_of_stock' ELSE 'in_stock' END
              )
            )
          ELSE v.value END ORDER BY v.position
        ), '[]'::jsonb)
        FROM jsonb_array_elements(p.variants) WITH ORDINALITY AS v(value, position)
        LEFT JOIN (
          SELECT x.color, x.size, SUM(x.quantity)::INTEGER AS quantity
          FROM jsonb_to_recordset(${requested}::jsonb) AS x(color TEXT, size TEXT, quantity INTEGER)
          GROUP BY x.color, x.size
        ) AS q ON q.color = v.value->>'color' AND q.size = v.value->>'size'
      )
      WHERE p.slug = ${slug}
        AND (${allowShortfall} OR p.visibility <> 'hidden')
        AND NOT EXISTS (
          SELECT 1 FROM (
            SELECT x.color, x.size, SUM(x.quantity)::INTEGER AS quantity
            FROM jsonb_to_recordset(${requested}::jsonb) AS x(color TEXT, size TEXT, quantity INTEGER)
            GROUP BY x.color, x.size
          ) AS q
          WHERE q.quantity < 1 OR NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(p.variants) AS v(value)
            WHERE v.value->>'color' = q.color AND v.value->>'size' = q.size
              AND (${allowShortfall} OR (
                v.value->>'stockStatus' <> 'out_of_stock' AND
                (jsonb_typeof(v.value->'inventory') <> 'number' OR
                  (v.value->>'inventory')::INTEGER >= q.quantity)
              ))
          )
        )
      RETURNING *
    `;
    if (!rows[0]) throw new Error('Requested stock is unavailable.');
    return mapProductRow(rows[0]);
  }

  const product = await getDbProduct(slug);
  if (!product) return undefined;

  // The last gate before inventory moves. A product taken off the site is not
  // something a customer can be holding a checkout for.
  if (!options.allowShortfall && !isProductVisible(product)) {
    throw new Error(`${product.name} is not available.`);
  }

  const normalizedSelections = selections.map((selection) => ({
    ...selection,
    quantity: Math.max(1, Math.floor(Number(selection.quantity) || 1))
  }));

  for (const selection of normalizedSelections) {
    const variant = product.variants.find(
      (candidate) => candidate.color === selection.color && candidate.size === selection.size
    );

    // A colour/size that was never made is refused whatever the caller asks for
    // — an override covers "the count is wrong", not "this product doesn't exist".
    if (!variant) {
      throw new Error(`${selection.color} / ${selection.size} is out of stock.`);
    }

    if (options.allowShortfall) continue;

    if (!isVariantInStock(variant)) {
      throw new Error(`${selection.color} / ${selection.size} is out of stock.`);
    }

    if (typeof variant.inventory === 'number' && variant.inventory < selection.quantity) {
      throw new Error(`Only ${variant.inventory} left for ${selection.color} / ${selection.size}.`);
    }
  }

  const nextProduct: Product = {
    ...product,
    variants: product.variants.map((variant) => {
      const orderedQuantity = normalizedSelections
        .filter((selection) => selection.color === variant.color && selection.size === variant.size)
        .reduce((sum, selection) => sum + selection.quantity, 0);

      if (!orderedQuantity || typeof variant.inventory !== 'number') {
        return variant;
      }

      const nextInventory = Math.max(variant.inventory - orderedQuantity, 0);
      return {
        ...variant,
        inventory: nextInventory,
        stockStatus: nextInventory === 0 ? 'out_of_stock' : 'in_stock'
      };
    })
  };

  persistProduct(nextProduct, slug);
  return nextProduct;
}

/**
 * Give reserved stock back. Used to roll back a reservation when the order row
 * fails to persist, so a failed checkout never silently eats inventory.
 */
export async function restoreDbProductStock(slug: string, selections: StockSelection[]): Promise<void> {
  if (isDbConfigured) {
    // PostgreSQL evaluates this UPDATE under the product row lock. A concurrent
    // checkout cannot have its new stock count overwritten by a stale read.
    await sql`
      UPDATE products AS p
      SET variants = (
        SELECT COALESCE(jsonb_agg(
          CASE
            WHEN q.quantity > 0 AND jsonb_typeof(v.value->'inventory') = 'number' THEN
              jsonb_set(
                jsonb_set(v.value, '{inventory}',
                  to_jsonb((v.value->>'inventory')::INTEGER + q.quantity)),
                '{stockStatus}', to_jsonb('in_stock'::TEXT)
              )
            ELSE v.value
          END ORDER BY v.position
        ), '[]'::jsonb)
        FROM jsonb_array_elements(p.variants) WITH ORDINALITY AS v(value, position)
        LEFT JOIN (
          SELECT x.color, x.size, SUM(x.quantity)::INTEGER AS quantity
          FROM jsonb_to_recordset(${JSON.stringify(selections)}::jsonb)
            AS x(color TEXT, size TEXT, quantity INTEGER)
          GROUP BY x.color, x.size
        ) AS q ON q.color = v.value->>'color' AND q.size = v.value->>'size'
      )
      WHERE p.slug = ${slug}
    `;
    return;
  }

  const product = await getDbProduct(slug);
  if (!product) return;

  const nextProduct: Product = {
    ...product,
    variants: product.variants.map((variant) => {
      const returnedQuantity = selections
        .filter((selection) => selection.color === variant.color && selection.size === variant.size)
        .reduce((sum, selection) => sum + Math.max(1, Math.floor(Number(selection.quantity) || 1)), 0);

      // Untracked variants (inventory === null) have nothing to give back.
      if (!returnedQuantity || typeof variant.inventory !== 'number') {
        return variant;
      }

      const nextInventory = variant.inventory + returnedQuantity;
      return {
        ...variant,
        inventory: nextInventory,
        stockStatus: nextInventory === 0 ? 'out_of_stock' : 'in_stock'
      };
    })
  };

  persistProduct(nextProduct, slug);
}

// ----------------------------------------------------
// Drops Getters / Setters
// ----------------------------------------------------
export async function getDbDrops(): Promise<Drop[]> {
  if (!isDbConfigured) return mockDrops;
  try {
    const rows = await sql`SELECT * FROM drops ORDER BY release_date DESC`;
    return rows.map(mapDropRow);
  } catch (error) {
    console.error('Failed to fetch drops from Neon Postgres:', error);
    throw error;
  }
}

export async function getDbDrop(slug: string): Promise<Drop | undefined> {
  if (!isDbConfigured) return mockDrops.find((d) => d.slug === slug);
  try {
    const rows = await sql`SELECT * FROM drops WHERE slug = ${slug} LIMIT 1`;
    if (!rows || rows.length === 0) return undefined;
    return mapDropRow(rows[0]);
  } catch (error) {
    console.error(`Failed to fetch drop ${slug} from Neon Postgres:`, error);
    throw error;
  }
}

export async function saveDbDrop(d: Drop): Promise<boolean> {
  if (!isDbConfigured) return false;
  try {
    const dropReleaseDate = new Date(d.releaseDate).toISOString();
    await sql`
      INSERT INTO drops (slug, name, status, release_date, item_count, summary, image)
      VALUES (${d.slug}, ${d.name}, ${d.status}, ${dropReleaseDate}, ${d.itemCount}, ${d.summary}, ${d.image})
      ON CONFLICT (slug) DO UPDATE SET
        name = EXCLUDED.name,
        status = EXCLUDED.status,
        release_date = EXCLUDED.release_date,
        item_count = EXCLUDED.item_count,
        summary = EXCLUDED.summary,
        image = EXCLUDED.image;
    `;
    return true;
  } catch (error) {
    console.error('Failed to save drop to Neon Postgres:', error);
    throw error;
  }
}

// ----------------------------------------------------
// Collections Getters / Setters
// ----------------------------------------------------
export const getDbCollections = cache(async (): Promise<Collection[]> => {
  if (!isDbConfigured) return mockCollections;
  try {
    const rows = await sql`SELECT * FROM collections ORDER BY created_at DESC`;
    return rows.map(mapCollectionRow);
  } catch (error) {
    console.error('Failed to fetch collections from Neon Postgres:', error);
    throw error;
  }
});

export const getDbCollection = cache(async (slug: string): Promise<Collection | undefined> => {
  if (!isDbConfigured) return mockCollections.find((c) => c.slug === slug);
  try {
    const rows = await sql`SELECT * FROM collections WHERE slug = ${slug} LIMIT 1`;
    if (!rows || rows.length === 0) return undefined;
    return mapCollectionRow(rows[0]);
  } catch (error) {
    console.error(`Failed to fetch collection ${slug} from Neon Postgres:`, error);
    throw error;
  }
});

export async function saveDbCollection(c: Collection): Promise<boolean> {
  if (!isDbConfigured) return false;
  try {
    await sql`
      INSERT INTO collections (slug, name, tagline, description, image, product_slugs)
      VALUES (${c.slug}, ${c.name}, ${c.tagline}, ${c.description}, ${c.image}, ${c.productSlugs})
      ON CONFLICT (slug) DO UPDATE SET
        name = EXCLUDED.name,
        tagline = EXCLUDED.tagline,
        description = EXCLUDED.description,
        image = EXCLUDED.image,
        product_slugs = EXCLUDED.product_slugs;
    `;
    return true;
  } catch (error) {
    console.error('Failed to save collection to Neon Postgres:', error);
    throw error;
  }
}

// ----------------------------------------------------
// Lookbooks Getters / Setters
// ----------------------------------------------------
export const getDbLookbooks = cache(async (): Promise<LookbookIssue[]> => {
  if (!isDbConfigured) return mockLookbooks;
  try {
    const rows = await sql`SELECT * FROM lookbooks ORDER BY created_at DESC`;
    return rows.map(mapLookbookRow);
  } catch (error) {
    console.error('Failed to fetch lookbooks from Neon Postgres:', error);
    throw error;
  }
});

export const getDbLookbook = cache(async (slug: string): Promise<LookbookIssue | undefined> => {
  if (!isDbConfigured) return mockLookbooks.find((l) => l.slug === slug);
  try {
    const rows = await sql`SELECT * FROM lookbooks WHERE slug = ${slug} LIMIT 1`;
    if (!rows || rows.length === 0) return undefined;
    return mapLookbookRow(rows[0]);
  } catch (error) {
    console.error(`Failed to fetch lookbook ${slug} from Neon Postgres:`, error);
    throw error;
  }
});

export async function saveDbLookbook(l: LookbookIssue): Promise<boolean> {
  if (!isDbConfigured) return false;
  try {
    await sql`
      INSERT INTO lookbooks (slug, title, season, dek, image, featured_product_slugs)
      VALUES (${l.slug}, ${l.title}, ${l.season}, ${l.dek}, ${l.image}, ${l.featuredProductSlugs})
      ON CONFLICT (slug) DO UPDATE SET
        title = EXCLUDED.title,
        season = EXCLUDED.season,
        dek = EXCLUDED.dek,
        image = EXCLUDED.image,
        featured_product_slugs = EXCLUDED.featured_product_slugs;
    `;
    return true;
  } catch (error) {
    console.error('Failed to save lookbook to Neon Postgres:', error);
    throw error;
  }
}

// ----------------------------------------------------
// Waitlist Getters / Setters
// ----------------------------------------------------
export async function getDbWaitlist(): Promise<WaitlistSignup[]> {
  if (!isDbConfigured) return [];
  try {
    const rows = await sql`SELECT * FROM waitlist ORDER BY created_at DESC`;
    return rows.map((row: any) => ({
      id: row.id,
      email: row.email,
      dropSlug: row.drop_slug,
      createdAt: new Date(row.created_at).toISOString()
    }));
  } catch (error) {
    console.error('Failed to fetch waitlist signups from Neon Postgres:', error);
    return [];
  }
}

export async function addWaitlistSignup(email: string, dropSlug: string): Promise<boolean> {
  if (!isDbConfigured) return false;
  try {
    await sql`
      INSERT INTO waitlist (email, drop_slug) VALUES (${email}, ${dropSlug});
    `;
    return true;
  } catch (error) {
    console.error('Failed to save waitlist signup to Neon Postgres:', error);
    return false;
  }
}

// In-memory fallback for sandbox orders
let sandboxOrders: Order[] = [];
let sandboxLastOrderNumber = 1000;

/** The sandbox's stand-in for the database trigger in order-number-sql.ts. */
function numberSandboxOrder(order: Order): void {
  if (order.orderNumber || !earnsOrderNumber(order)) return;
  sandboxLastOrderNumber += 1;
  order.orderNumber = formatOrderNumber(sandboxLastOrderNumber);
}

/**
 * The original schema stored every purchased variant flattened into a single
 * `selected_size VARCHAR(50)`. Postgres rejects (never truncates) an oversized
 * value, so any order with three or more variants failed to insert outright.
 * This widens those columns, adds the real line-item columns, and adds the
 * payment ledger. Idempotent, and memoised so it costs one round trip per
 * process rather than one per request.
 */
let ordersSchemaPromise: Promise<void> | null = null;

/** Applied exactly once across every instance, guarded by `schema_migrations`. */
const PAYMENT_LEDGER_MIGRATION = 'orders_payment_ledger_v1';

export async function ensureOrdersSchema(): Promise<void> {
  if (!isDbConfigured) return;

  if (!ordersSchemaPromise) {
    const source = [applyOrdersSchema.toString(), ...orderNumberSchemaSql, orderNumberIndexSql, phonePaymentGuardSql].join('\n');
    ordersSchemaPromise = applyOncePerVersion('orders_schema', source, applyOrdersSchema).catch((error) => {
      // Let the next caller retry rather than caching a permanent failure.
      ordersSchemaPromise = null;
      throw error;
    });
  }

  return ordersSchemaPromise;
}

async function applyOrdersSchema(): Promise<void> {
      await sql`
        CREATE TABLE IF NOT EXISTS orders (
          id SERIAL PRIMARY KEY,
          product_id VARCHAR(100) NOT NULL,
          product_name VARCHAR(255) NOT NULL,
          product_slug VARCHAR(255) NOT NULL,
          selected_color TEXT NOT NULL,
          selected_size TEXT NOT NULL,
          price NUMERIC NOT NULL,
          customer_name VARCHAR(255) NOT NULL,
          customer_phone VARCHAR(100) NOT NULL,
          customer_email VARCHAR(255) NOT NULL,
          shipping_address TEXT NOT NULL,
          shipping_city VARCHAR(255) NOT NULL,
          payment_method VARCHAR(100) NOT NULL,
          momo_network VARCHAR(100),
          momo_number VARCHAR(100),
          status VARCHAR(100) DEFAULT 'Pending',
          created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
        );
      `;

      const narrowColumns = await sql`
        SELECT column_name FROM information_schema.columns
        WHERE table_name = 'orders'
          AND column_name IN ('selected_color', 'selected_size')
          AND data_type <> 'text'
      `;

      if (narrowColumns.length > 0) {
        await sql`
          ALTER TABLE orders
            ALTER COLUMN selected_color TYPE TEXT,
            ALTER COLUMN selected_size TYPE TEXT
        `;
      }

      // One ALTER, not seventeen: this runs on every cold start, and each Neon
      // round trip is latency a waiting customer pays for.
      await sql`
        ALTER TABLE orders
          ADD COLUMN IF NOT EXISTS items JSONB NOT NULL DEFAULT '[]'::jsonb,
          ADD COLUMN IF NOT EXISTS total_quantity INTEGER NOT NULL DEFAULT 1,
          ADD COLUMN IF NOT EXISTS subtotal NUMERIC,
          ADD COLUMN IF NOT EXISTS service_charge NUMERIC,
          ADD COLUMN IF NOT EXISTS payment_status VARCHAR(20) NOT NULL DEFAULT 'unpaid',
          ADD COLUMN IF NOT EXISTS payment_reference VARCHAR(120),
          ADD COLUMN IF NOT EXISTS paid_at TIMESTAMP WITH TIME ZONE,
          ADD COLUMN IF NOT EXISTS amount_paid NUMERIC,
          ADD COLUMN IF NOT EXISTS payment_channel VARCHAR(60),
          ADD COLUMN IF NOT EXISTS paystack_transaction_id VARCHAR(64),
          ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMP WITH TIME ZONE,
          ADD COLUMN IF NOT EXISTS payment_verified_by VARCHAR(20),
          ADD COLUMN IF NOT EXISTS gateway_response TEXT,
          ADD COLUMN IF NOT EXISTS payment_note TEXT,
          ADD COLUMN IF NOT EXISTS stock_reserved BOOLEAN NOT NULL DEFAULT TRUE,
          ADD COLUMN IF NOT EXISTS stock_released BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS sms_sent BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS sms_deferred BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS shipped_sms_sent BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS discount NUMERIC NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'web',
          ADD COLUMN IF NOT EXISTS client_request_id VARCHAR(80),
          ADD COLUMN IF NOT EXISTS extras JSONB NOT NULL DEFAULT '[]'::jsonb
      `;

      // The admin's "new order" text goes out at most once per order, and the
      // automatic retry gives up after a few tries. Rows that existed before
      // these columns count as already told (DEFAULT TRUE on the add), so old
      // orders can never text the admin again; new rows then start at FALSE.
      await sql`
        ALTER TABLE orders
          ADD COLUMN IF NOT EXISTS admin_sms_sent BOOLEAN NOT NULL DEFAULT TRUE,
          ADD COLUMN IF NOT EXISTS sms_attempts INTEGER NOT NULL DEFAULT 0
      `;
      await sql`ALTER TABLE orders ALTER COLUMN admin_sms_sent SET DEFAULT FALSE`;

      await sql`
        ALTER TABLE orders
          ADD COLUMN IF NOT EXISTS delivery_method VARCHAR(20) NOT NULL DEFAULT 'none',
          ADD COLUMN IF NOT EXISTS delivery_fee NUMERIC(10, 2) NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS relay JSONB
      `;

      // The person who recorded the order, and the one who confirmed its money.
      // Empty on website orders (the customer did it) and on everything older.
      await sql`
        ALTER TABLE orders
          ADD COLUMN IF NOT EXISTS created_by_id TEXT,
          ADD COLUMN IF NOT EXISTS created_by_name TEXT,
          ADD COLUMN IF NOT EXISTS paid_by_id TEXT,
          ADD COLUMN IF NOT EXISTS paid_by_name TEXT
      `;

      // Automatic delivery (see lib/auto-delivery.ts). `fulfilment_started_at`
      // is the 24-hour clock: set when an order first enters Processing or
      // Shipped, kept while it moves between them, cleared when it leaves.
      await sql`
        ALTER TABLE orders
          ADD COLUMN IF NOT EXISTS fulfilment_started_at TIMESTAMP WITH TIME ZONE,
          ADD COLUMN IF NOT EXISTS auto_delivered_at TIMESTAMP WITH TIME ZONE
      `;

      // Discounts (lib/discounts.ts), and which one an order got. The amount is
      // already in `discount`; the name stays on the order when the discount is gone.
      await sql`
        CREATE TABLE IF NOT EXISTS discounts (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          code TEXT,
          rule JSONB NOT NULL,
          is_on BOOLEAN NOT NULL DEFAULT TRUE,
          starts_at TIMESTAMPTZ,
          ends_at TIMESTAMPTZ,
          max_uses INTEGER,
          once BOOLEAN NOT NULL DEFAULT FALSE,
          new_only BOOLEAN NOT NULL DEFAULT FALSE,
          created_by_name TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          removed_at TIMESTAMPTZ
        )
      `;
      await sql`CREATE UNIQUE INDEX IF NOT EXISTS discounts_code_uidx ON discounts (code) WHERE code IS NOT NULL AND removed_at IS NULL`;
      await sql`
        ALTER TABLE orders
          ADD COLUMN IF NOT EXISTS discount_id INTEGER,
          ADD COLUMN IF NOT EXISTS discount_name TEXT,
          ADD COLUMN IF NOT EXISTS discount_code TEXT
      `;
      await sql`CREATE INDEX IF NOT EXISTS orders_discount_idx ON orders (discount_id) WHERE discount_id IS NOT NULL`;

      // How often a discount was used. Someone at the payment screen holds their
      // place for an hour, except against themselves: they may close it and try again.
      await sql`
        CREATE OR REPLACE FUNCTION discount_uses(p_id INTEGER, p_phone TEXT DEFAULT '')
        RETURNS INTEGER LANGUAGE sql STABLE AS $fn$
          SELECT COUNT(*)::INTEGER FROM orders
          WHERE discount_id = p_id AND status <> 'Cancelled' AND (
            payment_status = 'paid'
            OR (payment_status = 'unpaid' AND source = 'admin')
            OR (payment_status = 'unpaid' AND status = 'Awaiting Payment' AND created_at > NOW() - INTERVAL '1 hour'
              AND (p_phone = '' OR RIGHT(regexp_replace(customer_phone, '[^0-9]', '', 'g'), 9) <> p_phone))
          )
        $fn$
      `;
      // What one phone number (its last nine digits) already did: bought before, and used this discount.
      await sql`
        CREATE OR REPLACE FUNCTION discount_history(p_id INTEGER, p_phone TEXT)
        RETURNS TABLE (bought BOOLEAN, used BOOLEAN) LANGUAGE sql STABLE AS $fn$
          SELECT COALESCE(BOOL_OR(payment_status = 'paid'), FALSE), COALESCE(BOOL_OR(discount_id = p_id), FALSE) FROM orders
          WHERE p_phone <> '' AND RIGHT(regexp_replace(customer_phone, '[^0-9]', '', 'g'), 9) = p_phone AND status <> 'Cancelled'
            AND (payment_status = 'paid' OR (payment_status = 'unpaid' AND source = 'admin'))
        $fn$
      `;
      // The last check, in the same transaction as the order. The row lock lets
      // one customer through at a time, so the last use is never given twice.
      await sql`
        CREATE OR REPLACE FUNCTION claim_discount(p_id INTEGER, p_phone TEXT)
        RETURNS VOID LANGUAGE plpgsql AS $fn$
        DECLARE
          offer RECORD;
          past RECORD;
        BEGIN
          SELECT * INTO offer FROM discounts WHERE id = p_id FOR UPDATE;
          IF NOT FOUND OR offer.removed_at IS NOT NULL OR NOT offer.is_on
            OR offer.starts_at > NOW() OR offer.ends_at <= NOW()
            OR discount_uses(p_id, p_phone) >= offer.max_uses THEN
            RAISE EXCEPTION 'That discount has just ended.' USING ERRCODE = 'RD001';
          END IF;
          IF offer.once OR offer.new_only THEN
            SELECT * INTO past FROM discount_history(p_id, p_phone);
            IF p_phone = '' OR (offer.once AND past.used) OR (offer.new_only AND past.bought) THEN
              RAISE EXCEPTION 'That discount was already used with this phone number.' USING ERRCODE = 'RD001';
            END IF;
          END IF;
        END;
        $fn$
      `;

      // Orders already in fulfilment when this shipped have no clock. When they
      // went in is unknown, so their 24 hours start now: nothing is marked
      // delivered early. Also catches any row an older build moved into
      // fulfilment during a deploy.
      await sql`
        UPDATE orders SET fulfilment_started_at = NOW()
        WHERE status IN ('Processing', 'Shipped') AND fulfilment_started_at IS NULL
      `;

      // Every hand-made status change goes through here, so the clock can
      // never drift from the status it belongs to.
      await sql`
        CREATE OR REPLACE FUNCTION set_order_status(p_id INTEGER, p_status TEXT)
        RETURNS SETOF orders LANGUAGE plpgsql AS $fn$
        BEGIN
          RETURN QUERY UPDATE orders SET
            status = p_status,
            fulfilment_started_at = CASE
              WHEN p_status NOT IN ('Processing', 'Shipped') THEN NULL
              WHEN orders.status IN ('Processing', 'Shipped')
                THEN COALESCE(orders.fulfilment_started_at, NOW())
              ELSE NOW()
            END,
            auto_delivered_at = CASE
              WHEN p_status = 'Delivered' THEN orders.auto_delivered_at ELSE NULL
            END
          WHERE orders.id = p_id
          RETURNING *;
        END;
        $fn$;
      `;

      // Marks every order whose clock has run out as Delivered, and returns
      // their ids. Safe to run from any number of places at once: an order that
      // another caller just delivered no longer matches the WHERE.
      await sql`
        CREATE OR REPLACE FUNCTION deliver_due_orders(p_hours INTEGER)
        RETURNS SETOF INTEGER LANGUAGE plpgsql AS $fn$
        BEGIN
          RETURN QUERY UPDATE orders SET
            status = 'Delivered',
            fulfilment_started_at = NULL,
            auto_delivered_at = NOW()
          WHERE orders.status IN ('Processing', 'Shipped')
            AND orders.fulfilment_started_at IS NOT NULL
            AND orders.fulfilment_started_at <= NOW() - make_interval(hours => p_hours)
            -- A booked Relay rider reports the real handover, and a refused
            -- booking is still waiting for someone: never guess either.
            AND (orders.relay IS NULL
              OR (orders.relay->>'deliveryId' IS NULL AND orders.relay->>'error' IS NULL))
            -- A store pickup is done only when the customer comes in for it.
            AND orders.delivery_method IS DISTINCT FROM 'store-pickup'
          RETURNING orders.id;
        END;
        $fn$;
      `;

      try {
        await sql`
          CREATE INDEX IF NOT EXISTS orders_fulfilment_clock_idx
          ON orders (fulfilment_started_at) WHERE status IN ('Processing', 'Shipped')
        `;
      } catch (error) {
        console.error('[orders] Could not create the fulfilment clock index:', error);
      }

      await sql`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          name VARCHAR(160) PRIMARY KEY,
          applied_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
        );
      `;

      /**
       * Rows written by the old flow only ever existed *after* Paystack had
       * verified the charge, so they are genuinely paid and must not surface as
       * "unpaid" in the new admin view.
       *
       * The claim and the backfill share one statement on purpose: only the
       * instance that wins the INSERT sees a row from `claim`, and the UPDATE
       * runs against that statement's snapshot, so an order inserted by another
       * instance a millisecond later can never be swept up by it.
       */
      await sql`
        WITH claim AS (
          INSERT INTO schema_migrations (name)
          VALUES (${PAYMENT_LEDGER_MIGRATION})
          ON CONFLICT (name) DO NOTHING
          RETURNING name
        )
        UPDATE orders SET
          payment_status = 'paid',
          payment_reference = COALESCE(payment_reference, momo_number),
          paid_at = COALESCE(paid_at, created_at),
          amount_paid = COALESCE(amount_paid, price),
          payment_verified_by = COALESCE(payment_verified_by, 'legacy'),
          last_verified_at = COALESCE(last_verified_at, created_at),
          sms_sent = TRUE,
          stock_reserved = TRUE,
          stock_released = FALSE
        WHERE EXISTS (SELECT 1 FROM claim)
          AND payment_method = 'PAYSTACK'
          AND payment_status = 'unpaid';
      `;

      // Public order numbers: given by a trigger only once an order is
      // confirmed. Needs schema_migrations, created just above.
      const statements = sql as ReturnType<typeof import('@neondatabase/serverless').neon>;
      for (const statement of orderNumberSchemaSql) {
        await statements.query(statement);
      }
      try {
        await statements.query(orderNumberIndexSql);
      } catch (error) {
        console.error('[orders] Could not create the unique order_number index:', error);
      }

      // Non-Paystack legacy rows keep their fulfilment status but are marked as
      // notified, so reconciliation never re-sends their confirmation SMS.
      await sql`
        UPDATE orders SET sms_sent = TRUE
        WHERE sms_sent = FALSE
          AND payment_method <> 'PAYSTACK'
          AND created_at < (SELECT COALESCE(applied_at, NOW()) FROM schema_migrations WHERE name = ${PAYMENT_LEDGER_MIGRATION});
      `;

      // Indexes are an optimisation, not a correctness requirement: a duplicate
      // left behind by an older build must not take checkout down with it.
      try {
        await sql`
          CREATE UNIQUE INDEX IF NOT EXISTS orders_payment_reference_uidx
          ON orders (payment_reference) WHERE payment_reference IS NOT NULL
        `;
      } catch (error) {
        console.error('[orders] Could not create the unique payment_reference index:', error);
      }

      try {
        await sql`
          CREATE INDEX IF NOT EXISTS orders_payment_status_idx
          ON orders (payment_status, created_at DESC)
        `;
      } catch (error) {
        console.error('[orders] Could not create the payment_status index:', error);
      }

      await sql`
        CREATE INDEX IF NOT EXISTS orders_momo_number_idx
        ON orders (momo_number) WHERE momo_number IS NOT NULL
      `;

      // The guard that makes admin order creation idempotent: a retried or
      // double-tapped request carrying the same key cannot insert twice.
      try {
        await sql`
          CREATE UNIQUE INDEX IF NOT EXISTS orders_client_request_id_uidx
          ON orders (client_request_id) WHERE client_request_id IS NOT NULL
        `;
      } catch (error) {
        console.error('[orders] Could not create the unique client_request_id index:', error);
      }

      // One database statement owns the stock and order row. Row locks serialize
      // shoppers competing for the same variant; an INSERT error rolls back every
      // stock change made by this function, including multi-product baskets.
      await sql`
        CREATE OR REPLACE FUNCTION create_order_with_reservation(
          p_order JSONB, p_lines JSONB, p_allow_shortfall BOOLEAN DEFAULT FALSE
        ) RETURNS SETOF orders LANGUAGE plpgsql AS $fn$
        DECLARE
          item RECORD;
          selection RECORD;
          product_row products%ROWTYPE;
          variant JSONB;
          updated_variants JSONB;
          requested INTEGER;
          remaining INTEGER;
        BEGIN
          IF jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
            RAISE EXCEPTION 'The basket is empty.' USING ERRCODE = 'P0001';
          END IF;

          IF NULLIF(p_order->>'paymentReference', '') IS NOT NULL THEN
            PERFORM pg_advisory_xact_lock(hashtext('payment:' || (p_order->>'paymentReference')));
            IF EXISTS (SELECT 1 FROM orders WHERE payment_reference = p_order->>'paymentReference') THEN
              RAISE EXCEPTION 'Payment reference already has an order.' USING ERRCODE = '23505';
            END IF;
          END IF;
          IF NULLIF(p_order->>'clientRequestId', '') IS NOT NULL THEN
            PERFORM pg_advisory_xact_lock(hashtext('order:' || (p_order->>'clientRequestId')));
            IF EXISTS (SELECT 1 FROM orders WHERE client_request_id = p_order->>'clientRequestId') THEN
              RAISE EXCEPTION 'This order was already created.' USING ERRCODE = '23505';
            END IF;
          END IF;

          FOR item IN
            SELECT DISTINCT x."productSlug" AS slug
            FROM jsonb_to_recordset(p_lines) AS x("productSlug" TEXT, color TEXT, size TEXT, quantity INTEGER)
            ORDER BY slug
          LOOP
            SELECT * INTO product_row FROM products WHERE slug = item.slug FOR UPDATE;
            IF NOT FOUND THEN
              RAISE EXCEPTION 'A product is no longer available.' USING ERRCODE = 'P0001';
            END IF;
            IF NOT p_allow_shortfall AND product_row.visibility = 'hidden' THEN
              RAISE EXCEPTION 'A product is no longer available.' USING ERRCODE = 'P0001';
            END IF;

            FOR selection IN
              SELECT x.color, x.size, SUM(x.quantity)::INTEGER AS quantity
              FROM jsonb_to_recordset(p_lines) AS x("productSlug" TEXT, color TEXT, size TEXT, quantity INTEGER)
              WHERE x."productSlug" = item.slug
              GROUP BY x.color, x.size
            LOOP
              IF selection.quantity IS NULL OR selection.quantity < 1 THEN
                RAISE EXCEPTION 'Invalid quantity.' USING ERRCODE = 'P0001';
              END IF;
              SELECT value INTO variant FROM jsonb_array_elements(product_row.variants)
              WHERE value->>'color' = selection.color AND value->>'size' = selection.size LIMIT 1;
              IF variant IS NULL THEN
                RAISE EXCEPTION 'A selected size or color is unavailable.' USING ERRCODE = 'P0001';
              END IF;
              IF NOT p_allow_shortfall AND (
                variant->>'stockStatus' = 'out_of_stock' OR
                (jsonb_typeof(variant->'inventory') = 'number' AND
                  (variant->>'inventory')::INTEGER < selection.quantity)
              ) THEN
                RAISE EXCEPTION 'Requested stock is unavailable.' USING ERRCODE = 'P0001';
              END IF;
            END LOOP;

            IF p_order->>'paymentStatus' = 'paid' THEN
              updated_variants := '[]'::jsonb;
              FOR variant IN SELECT value FROM jsonb_array_elements(product_row.variants)
              LOOP
                SELECT COALESCE(SUM(x.quantity), 0)::INTEGER INTO requested
                FROM jsonb_to_recordset(p_lines) AS x("productSlug" TEXT, color TEXT, size TEXT, quantity INTEGER)
                WHERE x."productSlug" = item.slug
                  AND x.color = variant->>'color' AND x.size = variant->>'size';
                IF requested > 0 AND jsonb_typeof(variant->'inventory') = 'number' THEN
                  remaining := GREATEST((variant->>'inventory')::INTEGER - requested, 0);
                  variant := jsonb_set(variant, '{inventory}', to_jsonb(remaining));
                  variant := jsonb_set(variant, '{stockStatus}', to_jsonb(
                    CASE WHEN remaining = 0 THEN 'out_of_stock' ELSE 'in_stock' END
                  ));
                END IF;
                updated_variants := updated_variants || jsonb_build_array(variant);
              END LOOP;
              UPDATE products SET variants = updated_variants WHERE id = product_row.id;
            END IF;
          END LOOP;

          RETURN QUERY INSERT INTO orders (
            product_id, product_name, product_slug, selected_color, selected_size, price,
            customer_name, customer_phone, customer_email, shipping_address, shipping_city,
            payment_method, momo_network, momo_number, status, items, total_quantity,
            subtotal, service_charge, payment_status, payment_reference, paid_at,
            amount_paid, payment_channel, paystack_transaction_id, last_verified_at,
            payment_verified_by, gateway_response, stock_reserved, stock_released,
            sms_sent, sms_deferred, discount, source, client_request_id, payment_note, extras,
            delivery_method, delivery_fee, fulfilment_started_at, relay
          ) VALUES (
            p_order->>'productId', p_order->>'productName', p_order->>'productSlug',
            p_order->>'selectedColor', p_order->>'selectedSize', (p_order->>'price')::NUMERIC,
            p_order->>'customerName', p_order->>'customerPhone', p_order->>'customerEmail',
            p_order->>'shippingAddress', p_order->>'shippingCity', p_order->>'paymentMethod',
            p_order->>'momoNetwork', COALESCE(p_order->>'momoNumber', p_order->>'paymentReference'),
            COALESCE(p_order->>'status', 'Pending'), COALESCE(p_order->'items', '[]'::jsonb),
            (p_order->>'totalQuantity')::INTEGER, (p_order->>'subtotal')::NUMERIC,
            (p_order->>'serviceCharge')::NUMERIC, COALESCE(p_order->>'paymentStatus', 'unpaid'),
            p_order->>'paymentReference', (p_order->>'paidAt')::TIMESTAMPTZ,
            (p_order->>'amountPaid')::NUMERIC, p_order->>'paymentChannel',
            p_order->>'paystackTransactionId', (p_order->>'lastVerifiedAt')::TIMESTAMPTZ,
            p_order->>'paymentVerifiedBy', p_order->>'gatewayResponse',
            p_order->>'paymentStatus' = 'paid', FALSE,
            FALSE, COALESCE((p_order->>'smsDeferred')::BOOLEAN, FALSE),
            COALESCE((p_order->>'discount')::NUMERIC, 0),
            COALESCE(p_order->>'source', 'web'), p_order->>'clientRequestId',
            p_order->>'paymentNote', COALESCE(p_order->'extras', '[]'::jsonb),
            COALESCE(p_order->>'deliveryMethod', 'none'), COALESCE((p_order->>'deliveryFee')::NUMERIC, 0),
            CASE WHEN COALESCE(p_order->>'status', 'Pending') IN ('Processing', 'Shipped') THEN NOW() END,
            CASE WHEN jsonb_typeof(p_order->'relay') = 'object' THEN p_order->'relay' END
          ) RETURNING *;
        END;
        $fn$;
      `;

      // Payment and the first stock deduction are one transaction. A retry of a
      // webhook or an admin click sees the paid row and cannot deduct twice.
      await sql`
        CREATE OR REPLACE FUNCTION confirm_order_payment(
          p_id INTEGER, p_paid_at TIMESTAMPTZ, p_amount NUMERIC,
          p_channel TEXT, p_transaction TEXT, p_response TEXT,
          p_note TEXT, p_source TEXT
        ) RETURNS SETOF orders LANGUAGE plpgsql AS $fn$
        DECLARE
          order_row orders%ROWTYPE;
          product_row products%ROWTYPE;
          item RECORD;
          variant JSONB;
          updated_variants JSONB;
          requested INTEGER;
          remaining INTEGER;
        BEGIN
          SELECT * INTO order_row FROM orders WHERE id = p_id FOR UPDATE;
          IF NOT FOUND OR order_row.payment_status = 'paid' THEN RETURN; END IF;

          IF NOT order_row.stock_reserved OR order_row.stock_released THEN
            FOR item IN
              SELECT DISTINCT x."productSlug" AS slug
              FROM jsonb_to_recordset(order_row.items) AS x("productSlug" TEXT)
              ORDER BY slug
            LOOP
              SELECT * INTO product_row FROM products WHERE slug = item.slug FOR UPDATE;
              IF NOT FOUND THEN CONTINUE; END IF;
              updated_variants := '[]'::jsonb;
              FOR variant IN SELECT value FROM jsonb_array_elements(product_row.variants)
              LOOP
                SELECT COALESCE(SUM(x.quantity), 0)::INTEGER INTO requested
                FROM jsonb_to_recordset(order_row.items) AS x("productSlug" TEXT, color TEXT, size TEXT, quantity INTEGER)
                WHERE x."productSlug" = item.slug AND x.color = variant->>'color' AND x.size = variant->>'size';
                IF requested > 0 AND jsonb_typeof(variant->'inventory') = 'number' THEN
                  remaining := (variant->>'inventory')::INTEGER - requested;
                  remaining := GREATEST(remaining, 0);
                  variant := jsonb_set(variant, '{inventory}', to_jsonb(remaining));
                  variant := jsonb_set(variant, '{stockStatus}', to_jsonb(
                    CASE WHEN remaining = 0 THEN 'out_of_stock' ELSE 'in_stock' END
                  ));
                END IF;
                updated_variants := updated_variants || jsonb_build_array(variant);
              END LOOP;
              UPDATE products SET variants = updated_variants WHERE id = product_row.id;
            END LOOP;
          END IF;

          RETURN QUERY UPDATE orders SET
            payment_status = 'paid',
            status = CASE WHEN status IN ('Awaiting Payment', 'Payment Failed') THEN 'Pending' ELSE status END,
            paid_at = COALESCE(orders.paid_at, p_paid_at),
            amount_paid = p_amount,
            payment_channel = COALESCE(p_channel, orders.payment_channel),
            paystack_transaction_id = COALESCE(p_transaction, orders.paystack_transaction_id),
            gateway_response = COALESCE(p_response, orders.gateway_response),
            payment_note = COALESCE(p_note, orders.payment_note),
            payment_verified_by = p_source,
            last_verified_at = NOW(),
            stock_reserved = TRUE,
            stock_released = FALSE
          WHERE id = p_id RETURNING *;
        END;
        $fn$;
      `;

      await sql`
        CREATE OR REPLACE FUNCTION edit_in_person_order(
          p_id INTEGER, p_order JSONB, p_allow_shortfall BOOLEAN DEFAULT FALSE
        ) RETURNS SETOF orders LANGUAGE plpgsql AS $fn$
        DECLARE
          order_row orders%ROWTYPE;
          product_row products%ROWTYPE;
          item RECORD;
          variant JSONB;
          updated_variants JSONB;
          old_quantity INTEGER;
          new_quantity INTEGER;
          delta INTEGER;
          remaining INTEGER;
          holds BOOLEAN;
          takes BOOLEAN;
        BEGIN
          SELECT * INTO order_row FROM orders WHERE id = p_id FOR UPDATE;
          IF NOT FOUND OR order_row.source <> 'admin' THEN
            RAISE EXCEPTION 'This in-person order no longer exists.' USING ERRCODE = 'P0001';
          END IF;
          IF order_row.payment_status NOT IN ('paid', 'unpaid') THEN
            RAISE EXCEPTION 'This payment state cannot be edited.' USING ERRCODE = 'P0001';
          END IF;
          holds := COALESCE(order_row.stock_reserved AND NOT order_row.stock_released, FALSE);
          -- A cancelled order whose pieces went back on the shelf takes none out again.
          takes := order_row.payment_status = 'paid' AND (order_row.status <> 'Cancelled' OR holds);

          FOR item IN
            SELECT slug FROM (
              SELECT DISTINCT x."productSlug" AS slug FROM jsonb_to_recordset(order_row.items) AS x("productSlug" TEXT)
              UNION
              SELECT DISTINCT x."productSlug" AS slug FROM jsonb_to_recordset(p_order->'items') AS x("productSlug" TEXT)
            ) AS slugs ORDER BY slug
          LOOP
            SELECT * INTO product_row FROM products WHERE slug = item.slug FOR UPDATE;
            IF NOT FOUND THEN
              -- Taken out of the shop since: there is no count left to keep.
              CONTINUE;
            END IF;
            updated_variants := '[]'::jsonb;
            FOR variant IN SELECT value FROM jsonb_array_elements(product_row.variants)
            LOOP
              SELECT COALESCE(SUM(x.quantity), 0)::INTEGER INTO old_quantity
              FROM jsonb_to_recordset(order_row.items) AS x("productSlug" TEXT, color TEXT, size TEXT, quantity INTEGER)
              WHERE x."productSlug" = item.slug AND x.color = variant->>'color' AND x.size = variant->>'size';
              SELECT COALESCE(SUM(x.quantity), 0)::INTEGER INTO new_quantity
              FROM jsonb_to_recordset(p_order->'items') AS x("productSlug" TEXT, color TEXT, size TEXT, quantity INTEGER)
              WHERE x."productSlug" = item.slug AND x.color = variant->>'color' AND x.size = variant->>'size';
              delta := CASE WHEN takes THEN new_quantity ELSE 0 END - CASE WHEN holds THEN old_quantity ELSE 0 END;
              IF delta <> 0 AND jsonb_typeof(variant->'inventory') = 'number' THEN
                remaining := (variant->>'inventory')::INTEGER - delta;
                IF remaining < 0 AND NOT p_allow_shortfall THEN
                  RAISE EXCEPTION 'Requested stock is unavailable.' USING ERRCODE = 'P0001';
                END IF;
                remaining := GREATEST(remaining, 0);
                variant := jsonb_set(variant, '{inventory}', to_jsonb(remaining));
                variant := jsonb_set(variant, '{stockStatus}', to_jsonb(
                  CASE WHEN remaining = 0 THEN 'out_of_stock' ELSE 'in_stock' END
                ));
              END IF;
              updated_variants := updated_variants || jsonb_build_array(variant);
            END LOOP;
            UPDATE products SET variants = updated_variants WHERE id = product_row.id;
          END LOOP;

          RETURN QUERY UPDATE orders SET
            product_id = p_order->>'productId', product_name = p_order->>'productName',
            product_slug = p_order->>'productSlug', selected_color = p_order->>'selectedColor',
            selected_size = p_order->>'selectedSize', items = p_order->'items',
            total_quantity = (p_order->>'totalQuantity')::INTEGER,
            subtotal = (p_order->>'subtotal')::NUMERIC,
            extras = COALESCE(p_order->'extras', '[]'::jsonb),
            discount = (p_order->>'discount')::NUMERIC, price = (p_order->>'price')::NUMERIC,
            amount_paid = COALESCE((p_order->>'amountPaid')::NUMERIC, orders.amount_paid),
            customer_name = p_order->>'customerName', customer_phone = p_order->>'customerPhone',
            customer_email = p_order->>'customerEmail', shipping_address = p_order->>'shippingAddress',
            shipping_city = p_order->>'shippingCity',
            payment_note = p_order->>'paymentNote',
            sms_sent = CASE WHEN customer_phone = p_order->>'customerPhone' THEN sms_sent ELSE FALSE END,
            sms_deferred = CASE WHEN customer_phone = p_order->>'customerPhone' THEN sms_deferred ELSE TRUE END,
            stock_reserved = CASE WHEN status = 'Cancelled' AND NOT holds THEN stock_reserved ELSE payment_status = 'paid' END,
            stock_released = CASE WHEN status = 'Cancelled' AND NOT holds THEN stock_released ELSE FALSE END
          WHERE id = p_id RETURNING *;
        END;
        $fn$;
      `;

      await sql`
        CREATE OR REPLACE FUNCTION undo_order_payment(p_id INTEGER, p_note TEXT)
        RETURNS SETOF orders LANGUAGE plpgsql AS $fn$
        DECLARE
          order_row orders%ROWTYPE;
          product_row products%ROWTYPE;
          item RECORD;
          variant JSONB;
          updated_variants JSONB;
          quantity_to_return INTEGER;
          remaining INTEGER;
        BEGIN
          SELECT * INTO order_row FROM orders WHERE id = p_id FOR UPDATE;
          IF NOT FOUND OR order_row.payment_status = 'unpaid' THEN RETURN; END IF;
          IF order_row.stock_reserved AND NOT order_row.stock_released THEN
            FOR item IN
              SELECT DISTINCT x."productSlug" AS slug
              FROM jsonb_to_recordset(order_row.items) AS x("productSlug" TEXT)
              ORDER BY slug
            LOOP
              SELECT * INTO product_row FROM products WHERE slug = item.slug FOR UPDATE;
              IF NOT FOUND THEN CONTINUE; END IF;
              updated_variants := '[]'::jsonb;
              FOR variant IN SELECT value FROM jsonb_array_elements(product_row.variants)
              LOOP
                SELECT COALESCE(SUM(x.quantity), 0)::INTEGER INTO quantity_to_return
                FROM jsonb_to_recordset(order_row.items) AS x("productSlug" TEXT, color TEXT, size TEXT, quantity INTEGER)
                WHERE x."productSlug" = item.slug AND x.color = variant->>'color' AND x.size = variant->>'size';
                IF quantity_to_return > 0 AND jsonb_typeof(variant->'inventory') = 'number' THEN
                  remaining := (variant->>'inventory')::INTEGER + quantity_to_return;
                  variant := jsonb_set(variant, '{inventory}', to_jsonb(remaining));
                  variant := jsonb_set(variant, '{stockStatus}', '"in_stock"'::jsonb);
                END IF;
                updated_variants := updated_variants || jsonb_build_array(variant);
              END LOOP;
              UPDATE products SET variants = updated_variants WHERE id = product_row.id;
            END LOOP;
          END IF;

          RETURN QUERY UPDATE orders SET payment_status = 'unpaid', paid_at = NULL,
            amount_paid = NULL, payment_note = COALESCE(p_note, orders.payment_note),
            payment_verified_by = 'admin', last_verified_at = NOW(),
            stock_reserved = FALSE, stock_released = FALSE
          WHERE id = p_id RETURNING *;
        END;
        $fn$;
      `;
      // Cancelling puts the pieces back on sale; bringing the order back takes
      // them out again. `stock_released` says where they are, so doing either
      // twice moves nothing.
      await sql`
        CREATE OR REPLACE FUNCTION move_order_stock(p_id INTEGER, p_back BOOLEAN)
        RETURNS BOOLEAN LANGUAGE plpgsql AS $fn$
        DECLARE
          order_row orders%ROWTYPE;
          product_row products%ROWTYPE;
          item RECORD;
          variant JSONB;
          updated_variants JSONB;
          quantity_to_move INTEGER;
          remaining INTEGER;
        BEGIN
          SELECT * INTO order_row FROM orders WHERE id = p_id FOR UPDATE;
          IF NOT FOUND OR NOT order_row.stock_reserved OR order_row.stock_released = p_back THEN RETURN FALSE; END IF;
          FOR item IN
            SELECT DISTINCT x."productSlug" AS slug FROM jsonb_to_recordset(order_row.items) AS x("productSlug" TEXT) ORDER BY slug
          LOOP
            SELECT * INTO product_row FROM products WHERE slug = item.slug FOR UPDATE;
            IF NOT FOUND THEN CONTINUE; END IF;
            updated_variants := '[]'::jsonb;
            FOR variant IN SELECT value FROM jsonb_array_elements(product_row.variants)
            LOOP
              SELECT COALESCE(SUM(x.quantity), 0)::INTEGER INTO quantity_to_move
              FROM jsonb_to_recordset(order_row.items) AS x("productSlug" TEXT, color TEXT, size TEXT, quantity INTEGER)
              WHERE x."productSlug" = item.slug AND x.color = variant->>'color' AND x.size = variant->>'size';
              IF quantity_to_move > 0 AND jsonb_typeof(variant->'inventory') = 'number' THEN
                remaining := GREATEST((variant->>'inventory')::INTEGER + CASE WHEN p_back THEN quantity_to_move ELSE -quantity_to_move END, 0);
                variant := jsonb_set(variant, '{inventory}', to_jsonb(remaining));
                variant := jsonb_set(variant, '{stockStatus}', to_jsonb(CASE WHEN remaining = 0 THEN 'out_of_stock' ELSE 'in_stock' END));
              END IF;
              updated_variants := updated_variants || jsonb_build_array(variant);
            END LOOP;
            UPDATE products SET variants = updated_variants WHERE id = product_row.id;
          END LOOP;
          UPDATE orders SET stock_released = p_back WHERE id = p_id;
          RETURN TRUE;
        END;
        $fn$;
      `;

      const query = sql as ReturnType<typeof import('@neondatabase/serverless').neon>;
      await query.query(phonePaymentGuardSql);
      await sql`
        CREATE OR REPLACE TRIGGER orders_phone_payment_guard
        BEFORE UPDATE OR DELETE ON orders
        FOR EACH ROW EXECUTE FUNCTION guard_phone_payment()
      `;
}

/**
 * Reconstruct line items for rows written before `items` existed, where the
 * variants live in a string like "Obsidian Black / M (x2), Oxide Bone / L".
 */
export function parseLegacyOrderItems(row: any, grandTotal: number): OrderItem[] {
  const summary = String(row.selected_size || '').trim();
  if (!summary) return [];

  const fallbackColor = String(row.selected_color || '').split(',')[0]?.trim() || '';

  const parsed = summary
    .split(',')
    .map((part: string) => part.trim())
    .filter(Boolean)
    .map((part: string) => {
      const quantityMatch = part.match(/\(x(\d+)\)\s*$/i);
      const quantity = quantityMatch ? Number(quantityMatch[1]) : 1;
      const label = quantityMatch ? part.slice(0, quantityMatch.index).trim() : part;

      const [first, second] = label.split('/').map((segment) => segment.trim());
      return {
        color: second ? first : fallbackColor,
        size: second || first,
        quantity
      };
    });

  const totalQuantity = parsed.reduce((sum, item) => sum + item.quantity, 0) || 1;
  // Stored price includes the service charge; back it out to approximate unit price.
  const subtotal = grandTotal / (1 + SERVICE_CHARGE_RATE);
  const unitPrice = Math.round((subtotal / totalQuantity) * 100) / 100;

  return parsed.map((item) => ({
    productId: row.product_id,
    productSlug: row.product_slug,
    productName: row.product_name,
    color: item.color,
    size: item.size,
    sku: '',
    quantity: item.quantity,
    unitPrice,
    lineTotal: Math.round(unitPrice * item.quantity * 100) / 100
  }));
}

function toIso(value: any): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Reads the extras column defensively — a malformed value must not break an order. */
function parseOrderExtras(value: any): OrderExtra[] {
  const raw = typeof value === 'string' ? safeJsonParse(value) : value;
  if (!Array.isArray(raw)) return [];

  return raw
    .map((entry: any) => ({
      label: String(entry?.label ?? '').trim(),
      amount: Number(entry?.amount)
    }))
    .filter((extra) => extra.label.length > 0 && Number.isFinite(extra.amount) && extra.amount > 0);
}

function safeJsonParse(value: string): any {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function mapOrderRow(row: any): Order {
  const price = Number(row.price);
  const rawItems = typeof row.items === 'string' ? JSON.parse(row.items) : row.items;

  const items: OrderItem[] =
    Array.isArray(rawItems) && rawItems.length > 0 ? rawItems : parseLegacyOrderItems(row, price);

  const totalQuantity =
    Number(row.total_quantity) || items.reduce((sum, item) => sum + item.quantity, 0) || 1;

  const subtotal =
    row.subtotal != null
      ? Number(row.subtotal)
      : Math.round((price / (1 + SERVICE_CHARGE_RATE)) * 100) / 100;

  const serviceCharge =
    row.service_charge != null ? Number(row.service_charge) : Math.round((price - subtotal) * 100) / 100;

  return {
    id: Number(row.id),
    orderNumber: formatOrderNumber(row.order_number),
    productId: row.product_id,
    productName: row.product_name,
    productSlug: row.product_slug,
    selectedColor: row.selected_color,
    selectedSize: row.selected_size,
    items,
    totalQuantity,
    subtotal,
    serviceCharge,
    deliveryMethod: normalizeDeliveryMethod(row.delivery_method),
    deliveryFee: Number(row.delivery_fee) || 0,
    relay: parseRelayInfo(row.relay),
    extras: parseOrderExtras(row.extras),
    discount: row.discount != null ? Number(row.discount) : 0,
    offer: row.discount_id != null ? { id: Number(row.discount_id), name: row.discount_name || 'Discount', code: row.discount_code || undefined } : undefined,
    price,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    customerEmail: row.customer_email,
    shippingAddress: row.shipping_address,
    shippingCity: row.shipping_city,
    paymentMethod: row.payment_method,
    momoNetwork: row.momo_network || undefined,
    momoNumber: row.momo_number || undefined,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    fulfilmentStartedAt: toIso(row.fulfilment_started_at),
    autoDeliveredAt: toIso(row.auto_delivered_at),
    source: row.source === 'admin' ? 'admin' : 'web',
    clientRequestId: row.client_request_id || undefined,

    paymentStatus: (row.payment_status as PaymentStatus) || 'unpaid',
    paymentReference: row.payment_reference || row.momo_number || undefined,
    paidAt: toIso(row.paid_at),
    amountPaid: row.amount_paid != null ? Number(row.amount_paid) : undefined,
    paymentChannel: row.payment_channel || undefined,
    paystackTransactionId: row.paystack_transaction_id || undefined,
    lastVerifiedAt: toIso(row.last_verified_at),
    paymentVerifiedBy: (row.payment_verified_by as PaymentVerificationSource) || undefined,
    gatewayResponse: row.gateway_response || undefined,
    paymentNote: row.payment_note || undefined,
    stockReserved: row.stock_reserved !== false,
    stockReleased: row.stock_released === true,
    smsSent: row.sms_sent === true,
    shippedSmsSent: row.shipped_sms_sent === true,
    smsDeferred: row.sms_deferred === true
  };
}

/**
 * Marks every order that has been in Processing or Shipped for 24 hours as
 * Delivered, and returns their ids.
 *
 * Runs before every read that shows an order's status to a person (the admin
 * list, customer tracking) and from the scheduled cron, so the status is right
 * the moment anyone looks — whether or not the cron is set up. Never throws: a
 * failed sweep must not stop the merchant from seeing their orders.
 */
export async function deliverDueDbOrders(): Promise<number[]> {
  if (!isDbConfigured) {
    const now = new Date();
    const delivered: number[] = [];
    for (const order of sandboxOrders) {
      if (!isAutoDeliveryDue(order, now)) continue;
      order.status = 'Delivered';
      order.fulfilmentStartedAt = undefined;
      order.autoDeliveredAt = now.toISOString();
      delivered.push(order.id);
    }
    return delivered;
  }

  try {
    await ensureOrdersSchema();
    const rows = await sql`
      SELECT delivered_id FROM deliver_due_orders(${AUTO_DELIVER_AFTER_HOURS}::INTEGER) AS delivered_id
    `;
    const ids: number[] = rows.map((row: { delivered_id: unknown }) => Number(row.delivered_id));
    if (ids.length > 0) {
      console.info(`[orders] Marked ${ids.length} order(s) delivered automatically (rows ${ids.join(', ')}).`);
    }
    return ids;
  } catch (error) {
    console.error('[orders] Automatic delivery sweep failed:', error);
    return [];
  }
}

/** Bounded, literal name search for the authenticated merchant assistant. */
export async function findDbOrdersByCustomerName(name: string): Promise<Order[]> {
  if (!isDbConfigured) throw new Error('Order lookup is unavailable.');
  await ensureOrdersSchema();
  await deliverDueDbOrders();
  const query = name.trim();
  const rows = await sql`
    SELECT * FROM orders
    WHERE position(lower(${query}) in lower(customer_name)) > 0
    ORDER BY (lower(customer_name) = lower(${query})) DESC, created_at DESC, id DESC
    LIMIT 6
  `;
  return rows.map(mapOrderRow);
}

export async function getDbOrders(): Promise<Order[]> {
  if (!isDbConfigured) {
    await deliverDueDbOrders();
    return sandboxOrders;
  }
  try {
    await ensureOrdersSchema();
    await deliverDueDbOrders();
    const rows = await sql`SELECT * FROM orders ORDER BY created_at DESC`;
    return rows.map(mapOrderRow);
  } catch (error) {
    console.error('Failed to fetch orders from Neon Postgres:', error);
    throw error;
  }
}

/**
 * Guards against a Paystack reference being replayed into several orders, and
 * is the lookup every post-payment path uses. `momo_number` is still consulted
 * because rows written before the dedicated column existed stored it there.
 */
export async function findDbOrderByPaymentRef(reference: string): Promise<Order | undefined> {
  if (!reference) return undefined;

  if (!isDbConfigured) {
    return sandboxOrders.find(
      (order) => order.paymentReference === reference || order.momoNumber === reference
    );
  }

  try {
    await ensureOrdersSchema();
    const rows = await sql`
      SELECT * FROM orders
      WHERE payment_reference = ${reference} OR momo_number = ${reference}
      ORDER BY id DESC
      LIMIT 1
    `;
    return rows.length > 0 ? mapOrderRow(rows[0]) : undefined;
  } catch (error) {
    console.error('Failed to look up order by payment reference:', error);
    throw error;
  }
}

/**
 * Looks an order up by the key its creator supplied, which is what makes admin
 * order creation idempotent. A merchant double-tapping "Create order" on a phone
 * with poor signal sends the same key twice; the second request finds this row
 * and returns it instead of minting a second order and deducting stock again.
 */
export async function findDbOrderByClientRequestId(
  clientRequestId: string
): Promise<Order | undefined> {
  if (!clientRequestId) return undefined;

  if (!isDbConfigured) {
    return sandboxOrders.find((order) => order.clientRequestId === clientRequestId);
  }

  try {
    await ensureOrdersSchema();
    const rows = await sql`
      SELECT * FROM orders WHERE client_request_id = ${clientRequestId} LIMIT 1
    `;
    return rows.length > 0 ? mapOrderRow(rows[0]) : undefined;
  } catch (error) {
    console.error('Failed to look up order by client request id:', error);
    return undefined;
  }
}

export async function getDbOrderById(id: number): Promise<Order | undefined> {
  if (!Number.isFinite(id)) return undefined;

  if (!isDbConfigured) {
    return sandboxOrders.find((order) => order.id === id);
  }

  try {
    await ensureOrdersSchema();
    const rows = await sql`SELECT * FROM orders WHERE id = ${id} LIMIT 1`;
    return rows.length > 0 ? mapOrderRow(rows[0]) : undefined;
  } catch (error) {
    console.error(`Failed to load order #${id}:`, error);
    return undefined;
  }
}

/** Exact lookup for customer tracking; never scans the full orders table. */
export async function getDbOrderByPublicReference(reference: string): Promise<Order | undefined> {
  if (!isDbConfigured) throw new Error('Order tracking is temporarily unavailable.');
  await ensureOrdersSchema();
  // A customer checking on a shipped order should see "Delivered" the moment
  // its 24 hours are up, not whenever the admin next opens the panel.
  await deliverDueDbOrders();
  const trimmed = reference.trim();
  const number = parsePublicOrderId(trimmed);
  // RD-123 is the order number, never the row id: an order that has not been
  // confirmed has no number, so it can only be found by its payment reference.
  const rows = await sql`
    SELECT * FROM orders
    WHERE (${number}::INTEGER IS NOT NULL AND order_number = ${number}::INTEGER)
       OR payment_reference = ${trimmed}
       OR momo_number = ${trimmed}
    ORDER BY id DESC LIMIT 1
  `;
  return rows[0] ? mapOrderRow(rows[0]) : undefined;
}

/** The order carrying this public number (123 for RD-123), if any. */
export async function getDbOrderByNumber(number: number): Promise<Order | undefined> {
  if (!Number.isSafeInteger(number) || number <= 0) return undefined;

  if (!isDbConfigured) {
    const label = formatOrderNumber(number);
    return sandboxOrders.find((order) => order.orderNumber === label);
  }

  await ensureOrdersSchema();
  const rows = await sql`SELECT * FROM orders WHERE order_number = ${number} LIMIT 1`;
  return rows[0] ? mapOrderRow(rows[0]) : undefined;
}

/** Small image lookup for tracking one order, without loading the whole catalog. */
export async function getDbOrderProductImages(keys: string[]): Promise<{
  id: string;
  slug: string;
  image: string;
  colorImages: Record<string, string[]>;
}[]> {
  if (!isDbConfigured || keys.length === 0) return [];
  const values = JSON.stringify(Array.from(new Set(keys.filter(Boolean))));
  const rows = await sql`
    SELECT id, slug, image, color_images FROM products
    WHERE slug IN (SELECT jsonb_array_elements_text(${values}::jsonb))
       OR id IN (SELECT jsonb_array_elements_text(${values}::jsonb))
  `;
  return rows.map((row: Record<string, unknown>) => ({
    id: String(row.id),
    slug: String(row.slug),
    image: String(row.image || ''),
    colorImages: safeParseJson<Record<string, string[]>>(row.color_images, {})
  }));
}

export type NewOrderInput = Omit<
  Order,
  | 'id'
  | 'createdAt'
  | 'paymentStatus'
  | 'stockReserved'
  | 'stockReleased'
  | 'smsSent'
  | 'smsDeferred'
  | 'shippedSmsSent'
  | 'discount'
  | 'source'
  | 'extras'
> &
  Partial<
    Pick<
      Order,
      'paymentStatus' | 'stockReserved' | 'stockReleased' | 'smsSent' | 'smsDeferred' | 'discount' | 'source' | 'extras'
    >
  >;

export async function addDbOrder(o: NewOrderInput): Promise<Order> {
  const defaults = {
    paymentStatus: o.paymentStatus || ('unpaid' as PaymentStatus),
    stockReserved: o.stockReserved !== false,
    stockReleased: o.stockReleased === true,
    smsSent: o.smsSent === true,
    smsDeferred: o.smsDeferred === true,
    shippedSmsSent: false,
    discount: Number.isFinite(o.discount) ? Math.max(0, Number(o.discount)) : 0,
    source: o.source === 'admin' ? ('admin' as const) : ('web' as const),
    extras: parseOrderExtras(o.extras),
    deliveryMethod: o.deliveryMethod || 'none',
    deliveryFee: Number(o.deliveryFee) || 0
  };

  if (!isDbConfigured) {
    const createdAt = new Date().toISOString();
    const newOrder: Order = {
      ...o,
      ...defaults,
      id: Math.floor(Math.random() * 100000),
      createdAt,
      fulfilmentStartedAt: isInFulfilment(o.status) ? createdAt : undefined
    };
    numberSandboxOrder(newOrder);
    sandboxOrders.unshift(newOrder);
    return newOrder;
  }

  try {
    await ensureOrdersSchema();
    const rows = await sql`
      INSERT INTO orders (
        product_id, product_name, product_slug, selected_color, selected_size, price,
        customer_name, customer_phone, customer_email, shipping_address, shipping_city,
        payment_method, momo_network, momo_number, status,
        items, total_quantity, subtotal, service_charge,
        payment_status, payment_reference, paid_at, amount_paid, payment_channel,
        paystack_transaction_id, last_verified_at, payment_verified_by, gateway_response,
        stock_reserved, stock_released, sms_sent, sms_deferred,
        discount, source, client_request_id, payment_note, extras,
        delivery_method, delivery_fee, fulfilment_started_at
      ) VALUES (
        ${o.productId}, ${o.productName}, ${o.productSlug}, ${o.selectedColor}, ${o.selectedSize}, ${o.price},
        ${o.customerName}, ${o.customerPhone}, ${o.customerEmail}, ${o.shippingAddress}, ${o.shippingCity},
        ${o.paymentMethod}, ${o.momoNetwork || null}, ${o.momoNumber || o.paymentReference || null}, ${o.status || 'Pending'},
        ${JSON.stringify(o.items || [])}, ${o.totalQuantity}, ${o.subtotal}, ${o.serviceCharge},
        ${defaults.paymentStatus}, ${o.paymentReference || null}, ${o.paidAt || null}, ${o.amountPaid ?? null},
        ${o.paymentChannel || null}, ${o.paystackTransactionId || null}, ${o.lastVerifiedAt || null},
        ${o.paymentVerifiedBy || null}, ${o.gatewayResponse || null},
        ${defaults.stockReserved}, ${defaults.stockReleased}, ${defaults.smsSent}, ${defaults.smsDeferred},
        ${defaults.discount}, ${defaults.source}, ${o.clientRequestId || null}, ${o.paymentNote || null},
        ${JSON.stringify(defaults.extras)}, ${defaults.deliveryMethod}, ${defaults.deliveryFee},
        ${isInFulfilment(o.status) ? 'now' : null}::TIMESTAMPTZ
      )
      RETURNING *;
    `;
    return mapOrderRow(rows[0]);
  } catch (error) {
    console.error('Failed to save order to Neon Postgres:', error);
    throw error;
  }
}

/** Atomically reserves all tracked variants and records the order. */
export async function createDbOrderWithStock(
  order: NewOrderInput,
  lines: StockSelectionWithSlug[],
  allowShortfall = false,
  by?: Actor
): Promise<Order> {
  if (!isDbConfigured) {
    throw new Error('Checkout is temporarily unavailable. Please try again later.');
  }
  await ensureProductsSchema();
  await ensureOrdersSchema();
  const create = sql`
    SELECT * FROM create_order_with_reservation(
      ${JSON.stringify(order)}::jsonb,
      ${JSON.stringify(lines)}::jsonb,
      ${allowShortfall}
    )
  `;
  // The discount is claimed in the same transaction: if it just ended, there is no order either.
  if (order.offer) {
    const phone = order.customerPhone.replace(/\D/g, '').slice(-9);
    const [, , , saved] = await (sql as any).transaction([
      create,
      sql`SELECT claim_discount(${order.offer.id}, ${phone})`,
      sql`
        UPDATE orders SET discount_id = ${order.offer.id}, discount_name = ${order.offer.name}, discount_code = ${order.offer.code ?? null}
        WHERE client_request_id = ${order.clientRequestId ?? null} OR (${order.clientRequestId ?? null}::TEXT IS NULL AND payment_reference = ${order.paymentReference ?? null})
      `,
      sql`
        UPDATE orders SET created_by_id = ${by?.id ?? null}, created_by_name = ${by?.name ?? null},
          paid_by_id = CASE WHEN payment_status = 'paid' THEN ${by?.id ?? null} END, paid_by_name = CASE WHEN payment_status = 'paid' THEN ${by?.name ?? null} END
        WHERE client_request_id = ${order.clientRequestId ?? null} OR (${order.clientRequestId ?? null}::TEXT IS NULL AND payment_reference = ${order.paymentReference ?? null})
        RETURNING *
      `
    ]);
    if (!saved?.[0]) throw new Error('The order could not be saved. Please try again.');
    return mapOrderRow(saved[0]);
  }
  // Saved together with the order, so an order never exists without its maker's name.
  const rows = by && order.clientRequestId
    ? (await (sql as any).transaction([
        create,
        sql`
          UPDATE orders SET created_by_id = ${by.id}, created_by_name = ${by.name},
            paid_by_id = CASE WHEN payment_status = 'paid' THEN ${by.id} END, paid_by_name = CASE WHEN payment_status = 'paid' THEN ${by.name} END
          WHERE client_request_id = ${order.clientRequestId}
        `
      ]))[0]
    : await create;
  if (!rows[0]) throw new Error('The order could not be saved. Please try again.');
  return mapOrderRow(rows[0]);
}

/** Claim before contacting Paystack. Never clear the reference after a timeout. */
export async function claimDbPhonePayment(input: {
  orderId: number; reference: string; provider: string; expectedTotal: number;
  customerPhone: string; expectedEmail: string;
}): Promise<Order | undefined> {
  if (!isDbConfigured) throw new Error('A database is required for phone payments.');
  await ensureOrdersSchema();
  const rows = await sql`
    UPDATE orders SET payment_reference = ${input.reference}, momo_number = ${input.reference},
      payment_method = 'PAYSTACK', momo_network = ${input.provider},
      status = 'Awaiting Payment', gateway_response = 'Phone payment request started.',
      last_verified_at = NOW()
    WHERE id = ${input.orderId} AND source = 'admin' AND payment_status = 'unpaid'
      AND payment_reference IS NULL AND price = ${input.expectedTotal} AND price > 0
      AND customer_phone = ${input.customerPhone} AND customer_email = ${input.expectedEmail}
      AND status = 'Pending'
    RETURNING *
  `;
  return rows[0] ? mapOrderRow(rows[0]) : undefined;
}

export async function editDbInPersonOrder(
  id: number,
  changes: Pick<NewOrderInput,
    'productId' | 'productName' | 'productSlug' | 'selectedColor' | 'selectedSize' |
    'items' | 'totalQuantity' | 'subtotal' | 'extras' | 'discount' | 'price' |
    'customerName' | 'customerPhone' | 'customerEmail' | 'shippingAddress' |
    'shippingCity' | 'paymentNote' | 'amountPaid'>,
  allowShortfall = false
): Promise<Order> {
  await ensureProductsSchema();
  await ensureOrdersSchema();
  const rows = await sql`
    SELECT * FROM edit_in_person_order(${id}, ${JSON.stringify(changes)}::jsonb, ${allowShortfall})
  `;
  if (!rows[0]) throw new Error('That order could not be updated.');
  return mapOrderRow(rows[0]);
}

export interface StockSelectionWithSlug extends StockSelection {
  productSlug: string;
}

/**
 * Moves an unpaid order onto a fresh payment reference, after Paystack has
 * spent the old one. Best-effort: the caller keeps the old reference if this
 * fails.
 */
export async function rebrandDbOrderReference(id: number, reference: string): Promise<boolean> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (!order) return false;
    order.paymentReference = reference;
    order.momoNumber = reference;
    return true;
  }

  try {
    const rows = await sql`
      UPDATE orders
      SET payment_reference = ${reference}, momo_number = ${reference}
      WHERE id = ${id} AND payment_status = 'unpaid'
      RETURNING id
    `;
    return rows.length > 0;
  } catch (error) {
    console.error(`Could not upgrade the payment reference for order #${id}:`, error);
    return false;
  }
}

// ----------------------------------------------------------------
// Payment ledger transitions
//
// Every transition below is expressed as a conditional UPDATE that returns the
// row only when *this* caller actually changed it. The client callback, the
// Paystack webhook, the reconciliation sweep and the admin panel all race each
// other by design; `transitioned` tells the winner it owns the side effects
// (SMS, stock) so they happen exactly once.
// ----------------------------------------------------------------

export interface LedgerTransition {
  transitioned: boolean;
  order?: Order;
}

export interface MarkPaidInput {
  amountPaid: number;
  paidAt?: string;
  channel?: string;
  transactionId?: string;
  gatewayResponse?: string;
  note?: string;
  source: PaymentVerificationSource;
}

export async function markDbOrderPaid(id: number, input: MarkPaidInput): Promise<LedgerTransition> {
  const paidAt = input.paidAt || new Date().toISOString();

  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (!order) return { transitioned: false };
    if (order.paymentStatus === 'paid') return { transitioned: false, order };

    order.paymentStatus = 'paid';
    order.paidAt = order.paidAt || paidAt;
    order.amountPaid = input.amountPaid;
    order.paymentChannel = input.channel || order.paymentChannel;
    order.paystackTransactionId = input.transactionId || order.paystackTransactionId;
    order.gatewayResponse = input.gatewayResponse || order.gatewayResponse;
    order.paymentNote = input.note || order.paymentNote;
    order.paymentVerifiedBy = input.source;
    order.lastVerifiedAt = new Date().toISOString();
    if (order.status === 'Awaiting Payment' || order.status === 'Payment Failed') order.status = 'Pending';
    numberSandboxOrder(order);
    return { transitioned: true, order };
  }

  await ensureOrdersSchema();
  const rows = await sql`
    SELECT * FROM confirm_order_payment(
      ${id}, ${paidAt}::timestamptz, ${input.amountPaid},
      ${input.channel || null}, ${input.transactionId || null},
      ${input.gatewayResponse || null}, ${input.note || null}, ${input.source}
    )
  `;

  if (rows.length > 0) {
    return { transitioned: true, order: mapOrderRow(rows[0]) };
  }
  return { transitioned: false, order: await getDbOrderById(id) };
}

export interface MarkUnsuccessfulInput {
  status: Extract<PaymentStatus, 'failed' | 'abandoned'>;
  gatewayResponse?: string;
  note?: string;
  source: PaymentVerificationSource;
}

/**
 * Records a non-payment. Paid and refunded orders are deliberately untouchable
 * here — a late "abandoned" event must never un-pay a settled order.
 */
export async function markDbOrderUnsuccessful(
  id: number,
  input: MarkUnsuccessfulInput
): Promise<LedgerTransition> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (!order || order.paymentStatus === 'paid' || order.paymentStatus === 'refunded') {
      return { transitioned: false, order };
    }
    const changed = order.paymentStatus !== input.status;
    order.paymentStatus = input.status;
    order.gatewayResponse = input.gatewayResponse || order.gatewayResponse;
    order.paymentNote = input.note || order.paymentNote;
    order.paymentVerifiedBy = input.source;
    order.lastVerifiedAt = new Date().toISOString();
    if (order.status === 'Awaiting Payment') order.status = 'Payment Failed';
    return { transitioned: changed, order };
  }

  await ensureOrdersSchema();
  const rows = await sql`
    UPDATE orders SET
      payment_status = ${input.status},
      status = CASE WHEN status = 'Awaiting Payment' THEN 'Payment Failed' ELSE status END,
      gateway_response = COALESCE(${input.gatewayResponse || null}, gateway_response),
      payment_note = COALESCE(${input.note || null}, payment_note),
      payment_verified_by = ${input.source},
      last_verified_at = NOW()
    WHERE id = ${id}
      AND payment_status NOT IN ('paid', 'refunded')
      AND payment_status <> ${input.status}
    RETURNING *;
  `;

  if (rows.length > 0) {
    return { transitioned: true, order: mapOrderRow(rows[0]) };
  }
  return { transitioned: false, order: await getDbOrderById(id) };
}

/** Records that the gateway (or the merchant) sent the money back. */
export async function markDbOrderRefunded(id: number, note?: string): Promise<LedgerTransition> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (!order || order.paymentStatus === 'refunded') return { transitioned: false, order };
    order.paymentStatus = 'refunded';
    order.paymentNote = note || order.paymentNote;
    order.lastVerifiedAt = new Date().toISOString();
    return { transitioned: true, order };
  }

  await ensureOrdersSchema();
  const rows = await sql`
    UPDATE orders SET
      payment_status = 'refunded',
      payment_note = COALESCE(${note || null}, payment_note),
      last_verified_at = NOW()
    WHERE id = ${id} AND payment_status <> 'refunded'
    RETURNING *;
  `;

  if (rows.length > 0) return { transitioned: true, order: mapOrderRow(rows[0]) };
  return { transitioned: false, order: await getDbOrderById(id) };
}

/** Marks an order unpaid again — the admin's undo for a manual confirmation. */
export async function revertDbOrderToUnpaid(id: number, note?: string): Promise<LedgerTransition> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (!order) return { transitioned: false };
    order.paymentStatus = 'unpaid';
    order.paidAt = undefined;
    order.amountPaid = undefined;
    order.stockReserved = false;
    order.stockReleased = false;
    order.paymentNote = note || order.paymentNote;
    order.paymentVerifiedBy = 'admin';
    return { transitioned: true, order };
  }

  await ensureOrdersSchema();
  const rows = await sql`SELECT * FROM undo_order_payment(${id}, ${note || null})`;

  if (rows.length > 0) return { transitioned: true, order: mapOrderRow(rows[0]) };
  return { transitioned: false, order: await getDbOrderById(id) };
}

/** Stamps a verification attempt that produced no state change, for the audit trail. */
export async function touchDbOrderVerification(id: number, gatewayResponse?: string): Promise<void> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (order) {
      order.lastVerifiedAt = new Date().toISOString();
      if (gatewayResponse) order.gatewayResponse = gatewayResponse;
    }
    return;
  }

  try {
    await sql`
      UPDATE orders
      SET last_verified_at = NOW(), gateway_response = COALESCE(${gatewayResponse || null}, gateway_response)
      WHERE id = ${id}
    `;
  } catch (error) {
    console.error(`Could not stamp verification on order #${id}:`, error);
  }
}

/**
 * Claims the right to hand this order's reserved stock back. Returns the order
 * only to the single caller that wins, so inventory can never be credited twice
 * — and never for an order that has been paid.
 */
export async function claimDbOrderStockRelease(id: number): Promise<Order | undefined> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (!order || !order.stockReserved || order.stockReleased || order.paymentStatus === 'paid') {
      return undefined;
    }
    order.stockReleased = true;
    return order;
  }

  await ensureOrdersSchema();
  const rows = await sql`
    UPDATE orders SET stock_released = TRUE
    WHERE id = ${id}
      AND stock_reserved = TRUE
      AND stock_released = FALSE
      AND payment_status <> 'paid'
    RETURNING *;
  `;
  return rows.length > 0 ? mapOrderRow(rows[0]) : undefined;
}

/** Undoes a stock-release claim when the inventory write itself failed. */
export async function unclaimDbOrderStockRelease(id: number): Promise<void> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (order) order.stockReleased = false;
    return;
  }

  try {
    await sql`UPDATE orders SET stock_released = FALSE WHERE id = ${id}`;
  } catch (error) {
    console.error(`Could not roll back the stock-release claim on order #${id}:`, error);
  }
}

/**
 * Flips a released reservation back to held, after a late payment forced us to
 * take the units out of inventory a second time.
 */
export async function reclaimDbOrderStockReservation(id: number): Promise<void> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (order) order.stockReleased = false;
    return;
  }

  try {
    await sql`UPDATE orders SET stock_reserved = TRUE, stock_released = FALSE WHERE id = ${id}`;
  } catch (error) {
    console.error(`Could not re-hold the stock reservation on order #${id}:`, error);
  }
}

/** Appends an operational note to an order without touching its payment state. */
export async function annotateDbOrderPayment(id: number, note: string): Promise<void> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (order) order.paymentNote = order.paymentNote ? `${order.paymentNote} | ${note}` : note;
    return;
  }

  try {
    await sql`
      UPDATE orders
      SET payment_note = CASE
        WHEN payment_note IS NULL OR payment_note = '' THEN ${note}
        WHEN payment_note LIKE ${'%' + note + '%'} THEN payment_note
        ELSE payment_note || ' | ' || ${note}
      END
      WHERE id = ${id}
    `;
  } catch (error) {
    console.error(`Could not annotate order #${id}:`, error);
  }
}

/** Claims the right to send this order's confirmation SMS, exactly once. */
export async function claimDbOrderSms(id: number): Promise<boolean> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (!order || order.smsSent || order.smsDeferred) return false;
    order.smsSent = true;
    return true;
  }

  try {
    await ensureOrdersSchema();
    const rows = await sql`
      UPDATE orders SET sms_sent = TRUE, sms_attempts = sms_attempts + 1
      WHERE id = ${id} AND sms_sent = FALSE AND sms_deferred = FALSE
      RETURNING id
    `;
    return rows.length > 0;
  } catch (error) {
    console.error(`Could not claim the SMS slot for order #${id}:`, error);
    return false;
  }
}

/**
 * Claims the admin's copy of an order's confirmation, which is sent at most
 * once per order however many times the customer's text is retried.
 */
export async function claimDbOrderAdminSms(id: number): Promise<boolean> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id) as (Order & { adminSmsSent?: boolean }) | undefined;
    if (!order || order.adminSmsSent) return false;
    order.adminSmsSent = true;
    return true;
  }

  try {
    await ensureOrdersSchema();
    const rows = await sql`
      UPDATE orders SET admin_sms_sent = TRUE
      WHERE id = ${id} AND admin_sms_sent = FALSE
      RETURNING id
    `;
    return rows.length > 0;
  } catch (error) {
    console.error(`Could not claim the admin SMS for order #${id}:`, error);
    return false;
  }
}

/** Releases the SMS claim so a later run can retry after a delivery failure. */
export async function releaseDbOrderSmsClaim(id: number): Promise<void> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (order) order.smsSent = false;
    return;
  }

  try {
    await sql`UPDATE orders SET sms_sent = FALSE WHERE id = ${id}`;
  } catch (error) {
    console.error(`Could not release the SMS claim on order #${id}:`, error);
  }
}

/** The shop has confirmation texts switched off: nothing was sent, and no sweep should try. */
export async function holdDbOrderSms(id: number): Promise<void> {
  if (!isDbConfigured) return;
  await sql`UPDATE orders SET sms_sent = FALSE, sms_deferred = TRUE WHERE id = ${id}`;
}

/** Today's text limit is reached. The try is given back, so tomorrow's sweep still sends it. */
export async function postponeDbOrderSms(id: number): Promise<void> {
  if (!isDbConfigured) return;
  await sql`UPDATE orders SET sms_sent = FALSE, sms_attempts = GREATEST(sms_attempts - 1, 0) WHERE id = ${id}`;
}

/** Save the SMS number and hold or release an in-person order's confirmation. */
export async function updateDbOrderSmsDetails(id: number, phone: string, sendNow: boolean): Promise<Order | undefined> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (!order) return undefined;
    const changed = order.customerPhone !== phone;
    if (changed) order.smsSent = false;
    order.smsDeferred = order.smsSent && !changed ? false : !sendNow;
    order.customerPhone = phone;
    return order;
  }

  await ensureOrdersSchema();
  const rows = await sql`
    UPDATE orders SET
      customer_phone = ${phone},
      sms_sent = CASE WHEN customer_phone = ${phone} THEN sms_sent ELSE FALSE END,
      sms_deferred = CASE WHEN customer_phone = ${phone} AND sms_sent = TRUE THEN FALSE ELSE ${!sendNow} END
    WHERE id = ${id}
    RETURNING *
  `;
  return rows[0] ? mapOrderRow(rows[0]) : undefined;
}

/**
 * Card orders still waiting on money, oldest first. `minAgeSeconds` keeps the
 * sweep away from customers who are mid-flow on a mobile-money OTP prompt.
 */
export async function listDbOrdersAwaitingPayment(options: {
  minAgeSeconds: number;
  limit: number;
}): Promise<Order[]> {
  const cutoff = Date.now() - options.minAgeSeconds * 1000;

  if (!isDbConfigured) {
    return sandboxOrders
      .filter(
        (order) =>
          order.paymentMethod === 'PAYSTACK' &&
          order.paymentStatus === 'unpaid' &&
          new Date(order.createdAt).getTime() <= cutoff
      )
      .slice(0, options.limit);
  }

  try {
    await ensureOrdersSchema();
    const rows = await sql`
      SELECT * FROM orders
      WHERE payment_method = 'PAYSTACK'
        AND payment_status = 'unpaid'
        AND created_at <= ${new Date(cutoff).toISOString()}
      ORDER BY created_at ASC
      LIMIT ${options.limit}
    `;
    return rows.map(mapOrderRow);
  } catch (error) {
    console.error('Failed to list orders awaiting payment:', error);
    return [];
  }
}

/** How long after payment the sweep keeps retrying a confirmation text. */
export const SMS_RETRY_WINDOW_HOURS = 24;
/** Sends tried per order (first try included) before the sweep gives up. */
export const SMS_MAX_ATTEMPTS = 3;

/**
 * Paid orders whose confirmation SMS never went out — because the gateway was
 * down, or the process died between the payment and the send. The sweep retries
 * these so a paying customer is never left without their tracking reference.
 *
 * Only recent orders, and only a few tries each: an old order, or a number that
 * keeps failing, is never texted on every sweep. The admin can still press
 * "Resend" on any order.
 */
export async function listDbOrdersMissingSms(limit: number): Promise<Order[]> {
  if (!isDbConfigured) {
    const since = Date.now() - SMS_RETRY_WINDOW_HOURS * 3_600_000;
    return sandboxOrders
      .filter((order) => order.paymentStatus === 'paid' && !order.smsSent && !order.smsDeferred)
      .filter((order) => Date.parse(order.paidAt || order.createdAt || '') >= since)
      .slice(0, limit);
  }

  try {
    await ensureOrdersSchema();
    const rows = await sql`
      SELECT * FROM orders
      WHERE payment_status = 'paid' AND sms_sent = FALSE AND sms_deferred = FALSE
        AND sms_attempts < ${SMS_MAX_ATTEMPTS}
        AND COALESCE(paid_at, created_at) > NOW() - make_interval(hours => ${SMS_RETRY_WINDOW_HOURS}::INTEGER)
      ORDER BY created_at ASC
      LIMIT ${limit}
    `;
    return rows.map(mapOrderRow);
  } catch (error) {
    console.error('Failed to list orders missing their confirmation SMS:', error);
    return [];
  }
}

/**
 * Updates fulfilment status only. Payment state is never touched from here.
 * Starts, keeps or stops the 24-hour auto-delivery clock to match.
 */
export async function setDbOrderStatus(id: number, status: string): Promise<Order | undefined> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (!order) return undefined;
    order.fulfilmentStartedAt = nextFulfilmentStartedAt(
      order.status,
      status,
      order.fulfilmentStartedAt,
      new Date().toISOString()
    );
    if (status !== 'Delivered') order.autoDeliveredAt = undefined;
    order.status = status;
    numberSandboxOrder(order);
    return order;
  }

  await ensureOrdersSchema();
  const rows = await sql`SELECT * FROM set_order_status(${id}::INTEGER, ${status}::TEXT)`;
  return rows.length > 0 ? mapOrderRow(rows[0]) : undefined;
}

/** Puts a cancelled order's pieces back on sale, or takes them out again. Says whether anything moved. */
export async function moveDbOrderStock(id: number, back: boolean): Promise<boolean> {
  if (!isDbConfigured) return false;
  await ensureOrdersSchema();
  const [row] = await sql`SELECT move_order_stock(${id}::INTEGER, ${back}::BOOLEAN) AS moved`;
  return row?.moved === true;
}

// ── Relay Dispatch ────────────────────────────────────────────────

export interface RelayUpdateGuard {
  /** Only apply while the order has no delivery yet, or this same one. */
  deliveryId?: string;
  /** Relay's `updated_at` for this change: anything newer already stored wins. */
  updatedAt?: string;
}

/**
 * Merges a change into an order's Relay record.
 *
 * Status updates can arrive out of order and more than once, so a change older
 * than the one already stored, or about a different delivery, is dropped and
 * `undefined` comes back. Without a guard the change always applies.
 */
export async function updateDbOrderRelay(
  id: number,
  patch: Partial<RelayOrderInfo>,
  guard: RelayUpdateGuard = {}
): Promise<Order | undefined> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (!order?.relay) return undefined;
    if (guard.deliveryId && order.relay.deliveryId && order.relay.deliveryId !== guard.deliveryId) return undefined;
    if (guard.updatedAt && order.relay.updatedAt && order.relay.updatedAt > guard.updatedAt) return undefined;
    order.relay = parseRelayInfo({ ...order.relay, ...patch }) || order.relay;
    return order;
  }

  await ensureOrdersSchema();
  const deliveryId = guard.deliveryId ?? null;
  const updatedAt = guard.updatedAt ?? null;
  const rows = await sql`
    UPDATE orders SET relay = COALESCE(relay, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb
    WHERE id = ${id}
      AND relay IS NOT NULL
      AND (${deliveryId}::TEXT IS NULL OR relay->>'deliveryId' IS NULL OR relay->>'deliveryId' = ${deliveryId}::TEXT)
      AND (${updatedAt}::TEXT IS NULL OR relay->>'updatedAt' IS NULL OR relay->>'updatedAt' <= ${updatedAt}::TEXT)
    RETURNING *
  `;
  return rows[0] ? mapOrderRow(rows[0]) : undefined;
}

/** Paid Relay orders whose rider was never booked (Relay was down, or auto-booking is off). */
export async function listDbRelayOrdersToDispatch(limit: number, lastAttemptBefore: string): Promise<Order[]> {
  if (!isDbConfigured) {
    return sandboxOrders.filter((order) =>
      usesRelay(order.deliveryMethod) && order.paymentStatus === 'paid' && order.relay && !order.relay.deliveryId &&
      ['Pending', 'Processing'].includes(order.status) &&
      (!order.relay.lastAttemptAt || order.relay.lastAttemptAt < lastAttemptBefore)
    ).slice(0, limit);
  }

  await ensureOrdersSchema();
  const rows = await sql`
    SELECT * FROM orders
    WHERE delivery_method IN ('relay', 'relay-pickup')
      AND payment_status = 'paid'
      AND status IN ('Pending', 'Processing')
      AND relay IS NOT NULL
      AND relay->>'deliveryId' IS NULL
      AND created_at > NOW() - INTERVAL '7 days'
      AND (relay->>'lastAttemptAt' IS NULL OR relay->>'lastAttemptAt' < ${lastAttemptBefore})
    ORDER BY created_at ASC
    LIMIT ${limit}
  `;
  return rows.map(mapOrderRow);
}

/** Nothing more will happen to it: handed over, collected, back at the shop or called off. */
function relayFinished(relay: RelayOrderInfo): boolean {
  const status = relay.pickup ? relay.pickup.status : relay.status;
  return ['delivered', 'collected', 'returned', 'cancelled'].includes(status || '');
}

export interface RelayOrderCounts {
  /** Riders booked and not yet finished. */
  onTheRoad: number;
  /** Paid Relay orders with no rider booked yet. */
  waiting: number;
  /** Relay orders handed over in the last 30 days. */
  delivered: number;
}

/** A quick health check for the admin: what Relay is carrying right now. */
export async function getDbRelayOrderCounts(): Promise<RelayOrderCounts> {
  if (!isDbConfigured) {
    const relayOrders = sandboxOrders.filter((order) => usesRelay(order.deliveryMethod) && order.relay);
    return {
      onTheRoad: relayOrders.filter((order) => order.relay?.deliveryId && !relayFinished(order.relay)).length,
      waiting: relayOrders.filter((order) => !order.relay?.deliveryId && order.paymentStatus === 'paid' && ['Pending', 'Processing'].includes(order.status)).length,
      delivered: relayOrders.filter((order) => order.relay?.status === 'delivered' || order.relay?.pickup?.status === 'collected').length
    };
  }

  await ensureOrdersSchema();
  const rows = await sql`
    SELECT
      COUNT(*) FILTER (
        WHERE relay->>'deliveryId' IS NOT NULL
          AND COALESCE(relay->'pickup'->>'status', relay->>'status', 'received') NOT IN ('delivered', 'collected', 'returned', 'cancelled')
      )::INTEGER AS on_the_road,
      COUNT(*) FILTER (
        WHERE relay->>'deliveryId' IS NULL AND payment_status = 'paid' AND status IN ('Pending', 'Processing')
      )::INTEGER AS waiting,
      COUNT(*) FILTER (
        WHERE relay->>'status' = 'delivered' OR relay->'pickup'->>'status' = 'collected'
      )::INTEGER AS delivered
    FROM orders
    WHERE delivery_method IN ('relay', 'relay-pickup') AND relay IS NOT NULL AND created_at > NOW() - INTERVAL '30 days'
  `;
  const row = rows[0] || {};
  return { onTheRoad: Number(row.on_the_road) || 0, waiting: Number(row.waiting) || 0, delivered: Number(row.delivered) || 0 };
}

/** Booked deliveries still on the road that have not heard from Relay recently. */
export async function listDbActiveRelayOrders(limit: number, syncedBefore: string): Promise<Order[]> {
  if (!isDbConfigured) {
    return sandboxOrders.filter((order) =>
      order.relay?.deliveryId && !relayFinished(order.relay) &&
      (!order.relay.syncedAt || order.relay.syncedAt < syncedBefore)
    ).slice(0, limit);
  }

  await ensureOrdersSchema();
  const rows = await sql`
    SELECT * FROM orders
    WHERE relay IS NOT NULL
      AND relay->>'deliveryId' IS NOT NULL
      AND COALESCE(relay->'pickup'->>'status', relay->>'status', 'received') NOT IN ('delivered', 'collected', 'returned', 'cancelled')
      AND (relay->>'syncedAt' IS NULL OR relay->>'syncedAt' < ${syncedBefore})
      AND created_at > NOW() - INTERVAL '30 days'
    ORDER BY relay->>'syncedAt' ASC NULLS FIRST
    LIMIT ${limit}
  `;
  return rows.map(mapOrderRow);
}

/** Atomically claims one shipping SMS while the order is still shipped. */
export async function claimDbOrderShippedSms(id: number): Promise<boolean> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (!order || order.status !== 'Shipped' || order.shippedSmsSent) return false;
    order.shippedSmsSent = true;
    return true;
  }

  await ensureOrdersSchema();
  const rows = await sql`
    UPDATE orders SET shipped_sms_sent = TRUE
    WHERE id = ${id} AND status = 'Shipped' AND shipped_sms_sent = FALSE
    RETURNING id
  `;
  return rows.length > 0;
}

export async function releaseDbOrderShippedSmsClaim(id: number): Promise<void> {
  if (!isDbConfigured) {
    const order = sandboxOrders.find((candidate) => candidate.id === id);
    if (order) order.shippedSmsSent = false;
    return;
  }

  await ensureOrdersSchema();
  await sql`UPDATE orders SET shipped_sms_sent = FALSE WHERE id = ${id}`;
}

// ── Clearing unconfirmed orders ────────────────────────────────────
// Checkouts that never became orders: no number, no money. See
// order-cleanup.ts for the checks made before anything is removed.

/** Unconfirmed orders of these payment states created before the cutoff, oldest first. */
export async function listDbUnconfirmedOrders(options: {
  kinds: readonly string[];
  createdBefore: string;
  limit: number;
  ids?: readonly number[];
}): Promise<Order[]> {
  const kinds = options.kinds.filter((kind) => ['failed', 'abandoned', 'unpaid'].includes(kind));
  if (kinds.length === 0 || (options.ids && options.ids.length === 0)) return [];

  if (!isDbConfigured) {
    return sandboxOrders
      .filter((order) =>
        !order.orderNumber &&
        kinds.includes(order.paymentStatus) &&
        order.createdAt <= options.createdBefore &&
        (!options.ids || options.ids.includes(order.id)))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, options.limit);
  }

  await ensureOrdersSchema();
  const kindsJson = JSON.stringify(kinds);
  const idsJson = options.ids ? JSON.stringify(options.ids) : null;
  const rows = await sql`
    SELECT * FROM orders
    WHERE order_number IS NULL
      AND payment_status IN (SELECT jsonb_array_elements_text(${kindsJson}::jsonb))
      AND created_at <= ${options.createdBefore}::timestamptz
      AND (${idsJson}::jsonb IS NULL OR id IN (SELECT (jsonb_array_elements_text(${idsJson}::jsonb))::INTEGER))
    ORDER BY created_at ASC
    LIMIT ${options.limit}
  `;
  return rows.map(mapOrderRow);
}

/**
 * Removes unconfirmed orders, and returns the ids actually removed.
 *
 * Every rule is checked again inside the DELETE, so an order whose payment was
 * confirmed a moment ago, or which was given a number, booked a rider or still
 * holds stock, simply stays.
 */
export async function deleteDbUnconfirmedOrders(ids: readonly number[]): Promise<number[]> {
  if (ids.length === 0) return [];

  if (!isDbConfigured) {
    const removed: number[] = [];
    sandboxOrders = sandboxOrders.filter((order) => {
      const clearable = ids.includes(order.id) && !order.orderNumber &&
        ['failed', 'abandoned', 'unpaid'].includes(order.paymentStatus) &&
        !order.relay?.deliveryId && !(order.stockReserved && !order.stockReleased);
      if (clearable) removed.push(order.id);
      return !clearable;
    });
    return removed;
  }

  await ensureOrdersSchema();
  const idsJson = JSON.stringify(ids);
  const rows = await sql`
    DELETE FROM orders
    WHERE id IN (SELECT (jsonb_array_elements_text(${idsJson}::jsonb))::INTEGER)
      AND order_number IS NULL
      AND payment_status IN ('failed', 'abandoned', 'unpaid')
      AND status NOT IN ('Processing', 'Shipped', 'Delivered')
      AND (relay IS NULL OR relay->>'deliveryId' IS NULL)
      AND NOT (stock_reserved AND NOT stock_released)
      -- A phone payment is kept until Paystack has said it was not paid.
      AND NOT (COALESCE(payment_reference, '') LIKE 'RDX-IP-%' AND payment_status = 'unpaid')
    RETURNING id
  `;
  return rows.map((row: { id: unknown }) => Number(row.id));
}

// ── Bot admin views ────────────────────────────────────────────────
// Small, targeted reads for the Telegram admin bot: the newest orders only, and
// sales as one aggregate, instead of loading every order.

export async function getDbRecentOrders(options: { limit?: number; status?: string; since?: number } = {}): Promise<Order[]> {
  const limit = Math.min(Math.max(Math.trunc(options.limit || 10), 1), 50);
  const since = new Date(Number.isFinite(options.since) ? Number(options.since) : 0).toISOString();
  if (!isDbConfigured) {
    return sandboxOrders
      .filter((o) => (!options.status || o.status === options.status) && o.createdAt >= since)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
  await ensureOrdersSchema();
  const rows = options.status
    ? await sql`SELECT * FROM orders WHERE status = ${options.status} AND created_at >= ${since}::timestamptz ORDER BY created_at DESC LIMIT ${limit}`
    : await sql`SELECT * FROM orders WHERE created_at >= ${since}::timestamptz ORDER BY created_at DESC LIMIT ${limit}`;
  return rows.map(mapOrderRow);
}

export interface OrderStats { orders: number; paidOrders: number; revenue: number; byStatus: Record<string, number> }

export async function getDbOrderStats(since: number): Promise<OrderStats> {
  const sinceIso = new Date(Number.isFinite(since) ? since : 0).toISOString();
  if (!isDbConfigured) {
    const created = sandboxOrders.filter((o) => o.createdAt >= sinceIso);
    const paid = sandboxOrders.filter((o) => o.paymentStatus === 'paid' && (o.paidAt || o.createdAt) >= sinceIso);
    const byStatus: Record<string, number> = {};
    for (const o of created) byStatus[o.status] = (byStatus[o.status] || 0) + 1;
    return { orders: created.length, paidOrders: paid.length, revenue: Math.round(paid.reduce((s, o) => s + Number(o.amountPaid ?? o.price), 0) * 100) / 100, byStatus };
  }
  await ensureOrdersSchema();
  const [paid] = await sql`SELECT COUNT(*)::INT AS n, COALESCE(SUM(COALESCE(amount_paid, price)), 0)::FLOAT AS amount
    FROM orders WHERE payment_status = 'paid' AND COALESCE(paid_at, created_at) >= ${sinceIso}::timestamptz`;
  const statuses = await sql`SELECT status, COUNT(*)::INT AS n FROM orders WHERE created_at >= ${sinceIso}::timestamptz GROUP BY status`;
  const byStatus: Record<string, number> = {};
  let orders = 0;
  for (const row of statuses) { byStatus[row.status] = Number(row.n); orders += Number(row.n); }
  return { orders, paidOrders: Number(paid?.n || 0), revenue: Math.round(Number(paid?.amount || 0) * 100) / 100, byStatus };
}

/** Set one variant's stock count. Returns false when the product or variant does not exist. */
export async function setDbVariantInventory(slug: string, color: string, size: string, inventory: number): Promise<boolean> {
  const count = Math.max(0, Math.trunc(inventory));
  if (!isDbConfigured) return false;
  const rows = await sql`
    UPDATE products AS p SET variants = (
      SELECT jsonb_agg(
        CASE WHEN lower(v.value->>'color') = lower(${color}) AND upper(v.value->>'size') = upper(${size}) THEN
          jsonb_set(jsonb_set(v.value, '{inventory}', to_jsonb(${count}::INTEGER)), '{stockStatus}',
            to_jsonb(CASE WHEN ${count}::INTEGER > 0 THEN 'in_stock' ELSE 'out_of_stock' END))
        ELSE v.value END ORDER BY v.position)
      FROM jsonb_array_elements(p.variants) WITH ORDINALITY AS v(value, position))
    WHERE p.slug = ${slug} AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(p.variants) AS v(value)
      WHERE lower(v.value->>'color') = lower(${color}) AND upper(v.value->>'size') = upper(${size}))
    RETURNING p.slug`;
  return rows.length > 0;
}
