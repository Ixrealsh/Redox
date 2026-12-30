import crypto from 'node:crypto';
import { onlyChanged, type Actor } from '@/lib/activity';
import { activityQuery, claimUndo, ensureActivityTable, releaseUndo, type StoredActivity } from '@/lib/activity-db';
import { ensureProductsSchema, mapProductRow } from '@/lib/catalog-db';
import { isDbConfigured, sql } from '@/lib/db';
import { columnsOf, mergeStock, slugOf, type ProductColumns, type ProductFields } from '@/lib/product-form';
import type { Product, Variant } from '@/types/product';

/**
 * Products as the team sees them: with who added each one and whether it still
 * waits for an OK. The shop reads products through catalog-db.ts, which knows
 * nothing about people, so a worker's name can never end up on a public page.
 *
 * A product that waits, or was sent back, is always hidden. That is the same
 * switch every part of the shop already obeys: lists, search, checkout, the bot.
 */

export type Approval = 'ok' | 'waiting' | 'declined';

export interface AdminProduct {
  product: Product;
  approval: Approval;
  createdAt: string;
  createdById: string | null;
  createdBy: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

function toAdminProduct(row: any): AdminProduct {
  return {
    product: mapProductRow(row),
    approval: row.approval === 'waiting' || row.approval === 'declined' ? row.approval : 'ok',
    createdAt: new Date(row.created_at).toISOString(),
    createdById: row.created_by_id ?? null,
    createdBy: row.created_by_name ?? null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    updatedBy: row.updated_by_name ?? null
  };
}

const ready = () => Promise.all([ensureProductsSchema(), ensureActivityTable()]);
const inOneGo = (queries: unknown[]): Promise<any[][]> => (sql as any).transaction(queries);

/** In shop order: the first one shows first on the site. */
export async function listAdminProducts(): Promise<AdminProduct[]> {
  if (!isDbConfigured) return [];
  await ensureProductsSchema();
  return (await sql`SELECT * FROM products ORDER BY sort_order ASC NULLS LAST, created_at DESC`).map(toAdminProduct);
}

export async function getAdminProduct(id: string): Promise<AdminProduct | null> {
  if (!isDbConfigured) return null;
  await ensureProductsSchema();
  const [row] = await sql`SELECT * FROM products WHERE id = ${id}`;
  return row ? toAdminProduct(row) : null;
}

/** A link nobody else uses: "heavy-tee", then "heavy-tee-2". */
async function freeSlug(name: string, id: string): Promise<string> {
  const base = slugOf(name) || id;
  const rows = await sql`SELECT slug FROM products WHERE slug LIKE ${base.replace(/[%_\\]/g, '\\$&') + '%'} AND id <> ${id}`;
  const taken = new Set(rows.map((row: any) => row.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

export async function createProduct(actor: Actor, fields: ProductFields, options: { publish: boolean }): Promise<AdminProduct> {
  await ready();
  const id = `prod-${crypto.randomBytes(5).toString('hex')}`;
  const c = columnsOf(id, fields);
  const slug = await freeSlug(fields.name, id);
  const [rows] = await inOneGo([
    // A new product takes the front of the shop.
    sql`
      INSERT INTO products (
        id, slug, name, collection_slug, collection_name, category, price, badge, image, secondary_image, image_alt, colors, color_hex, variants,
        description, story, details, care, material, fit, rating, review_count, color_images, visibility, wholesale_min_quantity, wholesale_price, sort_order,
        created_by_id, created_by_name, approval
      ) VALUES (
        ${id}, ${slug}, ${c.name}, '', '', ${c.category}, ${c.price}, ${c.badge}, ${c.image}, ${c.secondaryImage}, ${c.imageAlt}, ${c.colors},
        ${JSON.stringify(c.colorHex)}::jsonb, ${JSON.stringify(c.variants)}::jsonb, ${c.description}, '', ${c.details}, ${c.care}, ${c.material}, ${c.fit}, 0, 0,
        ${JSON.stringify(c.colorImages)}::jsonb, ${options.publish ? 'visible' : 'hidden'}, ${c.wholesale?.minQuantity ?? null}, ${c.wholesale?.unitPrice ?? null},
        (SELECT COALESCE(MIN(sort_order), 1) - 1 FROM products), ${actor.id}, ${actor.name}, ${options.publish ? 'ok' : 'waiting'}
      ) RETURNING *
    `,
    activityQuery(actor, { action: 'product_added', kind: 'product', targetId: id, targetName: c.name, after: { price: c.price } })
  ]);
  return toAdminProduct(rows[0]);
}

/** What the record keeps of an edit: enough to read it, and to put it back. */
const forRecord = (c: Partial<ProductColumns> & { variants?: Variant[] }): Record<string, unknown> => ({ ...c });
const columnsNow = (product: Product): ProductColumns => ({
  name: product.name, price: product.price, category: product.category, description: product.description, badge: product.badge ?? null,
  image: product.image, secondaryImage: product.secondaryImage, imageAlt: product.imageAlt, colors: product.colors, colorHex: product.colorHex,
  colorImages: product.colorImages ?? {}, variants: product.variants, wholesale: product.wholesale ?? null, material: product.material, fit: product.fit, details: product.details, care: product.care
});

const writeColumns = (id: string, c: ProductColumns, variantsNow: Variant[], actor: Actor) => sql`
  UPDATE products SET
    name = ${c.name}, price = ${c.price}, category = ${c.category}, description = ${c.description}, badge = ${c.badge ?? null},
    image = ${c.image}, secondary_image = ${c.secondaryImage || c.image}, image_alt = ${c.imageAlt}, colors = ${c.colors}, color_hex = ${JSON.stringify(c.colorHex)}::jsonb,
    color_images = ${JSON.stringify(c.colorImages)}::jsonb, variants = ${JSON.stringify(c.variants)}::jsonb,
    wholesale_min_quantity = ${c.wholesale?.minQuantity ?? null}, wholesale_price = ${c.wholesale?.unitPrice ?? null},
    material = ${c.material}, fit = ${c.fit}, details = ${c.details}, care = ${c.care}, updated_at = NOW(), updated_by_name = ${actor.name}
  WHERE id = ${id} AND variants = ${JSON.stringify(variantsNow)}::jsonb RETURNING *
`;

export type SaveResult = { ok: true; product: AdminProduct } | { ok: false; error: string; status: number };
const gone: SaveResult = { ok: false, error: 'That product is not here any more.', status: 404 };

/** The stored sizes exactly as they are, for "only if nothing was sold in between". */
async function readRow(id: string): Promise<{ row: any; stored: Variant[] } | null> {
  const [row] = await sql`SELECT * FROM products WHERE id = ${id}`;
  return row ? { row, stored: typeof row.variants === 'string' ? JSON.parse(row.variants) : row.variants } : null;
}

export async function saveProduct(actor: Actor, id: string, fields: ProductFields, opened: Variant[]): Promise<SaveResult> {
  await ready();
  // A sale can land between reading and writing. Then the write finds other stock, changes nothing, and we read again.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const found = await readRow(id);
    if (!found) return gone;
    const current = mapProductRow(found.row);
    const next = columnsOf(id, fields, current.variants);
    next.variants = mergeStock(next.variants, opened, current.variants);
    const { before, after } = onlyChanged(forRecord(columnsNow(current)), forRecord(next));
    // The alternative text and second photo follow the name and the first colour.
    for (const key of ['imageAlt', 'secondaryImage', 'colors']) { delete before[key]; delete after[key]; }
    if (!Object.keys(after).length) return { ok: true, product: toAdminProduct(found.row) };
    const [row] = await writeColumns(id, next, found.stored, actor);
    if (!row) continue;
    await activityQuery(actor, { action: 'product_edited', kind: 'product', targetId: id, targetName: next.name, before, after });
    return { ok: true, product: toAdminProduct(row) };
  }
  return { ok: false, error: 'This product is selling right now. Try again in a moment.', status: 409 };
}

/** New numbers for some sizes and nothing else. Every size that is not named keeps what the shop says now. */
export async function saveStock(actor: Actor, id: string, sizes: { color: string; size: string; stock: number | null }[]): Promise<SaveResult> {
  await ready();
  const wanted = new Map(sizes.map((entry) => [`${entry.color}\n${entry.size}`, entry.stock]));
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const found = await readRow(id);
    if (!found) return gone;
    const next = found.stored.map((variant): Variant => {
      const stock = wanted.get(`${variant.color}\n${variant.size}`);
      return stock === undefined ? variant : { ...variant, inventory: stock, stockStatus: stock === 0 ? 'out_of_stock' : 'in_stock' };
    });
    // A sale in between makes this change nothing, and we read again.
    const [row] = await sql`
      UPDATE products SET variants = ${JSON.stringify(next)}::jsonb, updated_at = NOW(), updated_by_name = ${actor.name}
      WHERE id = ${id} AND variants = ${JSON.stringify(found.stored)}::jsonb RETURNING *
    `;
    if (!row) continue;
    const { before, after } = onlyChanged(forRecord(columnsNow(mapProductRow(found.row))), forRecord(columnsNow(mapProductRow(row))));
    if (Object.keys(after).length) await activityQuery(actor, { action: 'product_edited', kind: 'product', targetId: id, targetName: row.name, before, after });
    return { ok: true, product: toAdminProduct(row) };
  }
  return { ok: false, error: 'This product is selling right now. Try again in a moment.', status: 409 };
}

/** Shows or hides a product. One that still waits for an OK stays hidden. */
export async function setProductVisible(actor: Actor, id: string, visible: boolean): Promise<SaveResult> {
  await ready();
  const [row] = await sql`
    UPDATE products SET visibility = ${visible ? 'visible' : 'hidden'}, updated_at = NOW(), updated_by_name = ${actor.name}
    WHERE id = ${id} AND (approval = 'ok' OR NOT ${visible}::boolean) RETURNING *
  `;
  if (!row) return (await getAdminProduct(id)) ? { ok: false, error: 'It has to be approved first.', status: 409 } : gone;
  await activityQuery(actor, {
    action: visible ? 'product_shown' : 'product_hidden', kind: 'product', targetId: id, targetName: row.name,
    before: { visibility: visible ? 'hidden' : 'visible' }, after: { visibility: visible ? 'visible' : 'hidden' }
  });
  return { ok: true, product: toAdminProduct(row) };
}

/** Yes: it goes in the shop. No: it goes back to whoever added it, with the reason. */
export async function decideProduct(actor: Actor, id: string, approve: boolean, reason = ''): Promise<SaveResult> {
  await ready();
  const [row] = await sql`
    UPDATE products SET approval = ${approve ? 'ok' : 'declined'}, visibility = ${approve ? 'visible' : 'hidden'}, updated_at = NOW(), updated_by_name = ${actor.name}
    WHERE id = ${id} AND approval <> 'ok' RETURNING *
  `;
  if (!row) return (await getAdminProduct(id)) ? { ok: false, error: 'It was already approved.', status: 409 } : gone;
  await activityQuery(actor, { action: approve ? 'product_approved' : 'product_declined', kind: 'product', targetId: id, targetName: row.name, ...(reason ? { after: { reason } } : {}) });
  return { ok: true, product: toAdminProduct(row) };
}

/** After fixing what was wrong, back to "To approve". */
export async function askAgain(id: string): Promise<void> {
  await sql`UPDATE products SET approval = 'waiting' WHERE id = ${id} AND approval = 'declined'`;
}

/** Why it was sent back, for the person who has to fix it. */
export async function lastDecline(id: string): Promise<{ by: string; reason: string } | null> {
  await ensureActivityTable();
  const [row] = await sql`SELECT actor_name, after FROM admin_activity WHERE kind = 'product' AND target_id = ${id} AND action = 'product_declined' ORDER BY at DESC LIMIT 1`;
  return row ? { by: row.actor_name, reason: row.after?.reason ?? '' } : null;
}

/** Takes a product out, and keeps all of it in the record so it can come back as it was. */
export async function removeProduct(actor: Actor, id: string): Promise<{ name: string; activityId: string } | null> {
  await ready();
  // One statement: it is never gone from the shop without being in the record.
  const [row] = await sql`
    WITH gone AS (DELETE FROM products WHERE id = ${id} RETURNING *)
    INSERT INTO admin_activity (actor_id, actor_name, action, kind, target_id, target_name, kept)
    SELECT ${actor.id}, ${actor.name}, 'product_removed', 'product', gone.id, gone.name, to_jsonb(gone) FROM gone RETURNING id, target_name
  `;
  return row ? { name: row.target_name, activityId: String(row.id) } : null;
}

/** Puts back what an entry changed. Refuses, rather than guesses, when it was changed again since. */
export async function undoProduct(actor: Actor, entry: StoredActivity): Promise<{ ok: true } | { ok: false; error: string }> {
  await ready();
  if (!(await claimUndo(entry.id, actor))) return { ok: false, error: 'That was already undone.' };
  const stop = async (error: string) => {
    await releaseUndo(entry.id);
    return { ok: false as const, error };
  };
  try {
    if (entry.action === 'product_removed') {
      const [row] = await sql`
        INSERT INTO products SELECT * FROM jsonb_populate_record(NULL::products, ${JSON.stringify(entry.kept)}::jsonb) ON CONFLICT DO NOTHING RETURNING id
      `;
      if (!row) return stop('Another product uses the same link now, so it can’t come back.');
      await activityQuery(actor, { action: 'product_restored', kind: 'product', targetId: entry.targetId, targetName: entry.targetName });
      return { ok: true };
    }
    if (entry.action === 'product_hidden' || entry.action === 'product_shown') {
      const result = await setProductVisible(actor, entry.targetId, entry.action === 'product_hidden');
      return result.ok ? { ok: true } : stop(result.error);
    }
    const found = await readRow(entry.targetId);
    if (!found) return stop('That product was removed. Bring it back first.');
    const now = columnsNow(mapProductRow(found.row));
    const { after: moved } = onlyChanged(entry.after ?? {}, Object.fromEntries(Object.keys(entry.after ?? {}).map((key) => [key, (now as Record<string, unknown>)[key]])));
    if (Object.keys(moved).length) {
      return stop('variants' in moved ? 'Some of it has been sold or restocked since, so change the stock by hand.' : 'It was changed again since. Undo the newest change first.');
    }
    const back = { ...now, ...entry.before } as ProductColumns;
    back.colors = [...new Set(back.variants.map((variant) => variant.color))];
    back.imageAlt = back.name;
    const [row] = await writeColumns(entry.targetId, back, found.stored, actor);
    if (!row) return stop('This product is selling right now. Try again in a moment.');
    await activityQuery(actor, { action: 'product_undo', kind: 'product', targetId: entry.targetId, targetName: back.name, before: entry.after ?? {}, after: entry.before ?? {} });
    return { ok: true };
  } catch (error) {
    await releaseUndo(entry.id).catch(() => undefined);
    throw error;
  }
}
