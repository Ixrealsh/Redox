import { isDbConfigured, sql } from '@/lib/db';
import { ensureStaffTables } from '@/lib/staff-db';
import { actionText, changesOf, UNDO_DAYS, type ActivityKind, type ActivityRow, type Actor } from '@/lib/activity';

/** Who did what in the admin, and when. Rows are only ever added, never changed or deleted by the site. */

const SCHEMA = 'admin_activity_v1';
let schemaPromise: Promise<void> | null = null;

export function ensureActivityTable(): Promise<void> {
  schemaPromise ??= (async () => {
    await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name VARCHAR(160) PRIMARY KEY, applied_at TIMESTAMP WITH TIME ZONE DEFAULT NOW())`;
    if ((await sql`SELECT 1 FROM schema_migrations WHERE name = ${SCHEMA}`).length > 0) return;
    await sql`
      CREATE TABLE IF NOT EXISTS admin_activity (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
        actor_id TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        action TEXT NOT NULL,
        kind TEXT NOT NULL,
        target_id TEXT,
        target_name TEXT,
        before JSONB,
        after JSONB,
        -- The whole row of something that was removed, so it can come back exactly.
        kept JSONB,
        undone_at TIMESTAMP WITH TIME ZONE,
        undone_by TEXT
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS admin_activity_at_idx ON admin_activity (at DESC)`;
    await sql`CREATE INDEX IF NOT EXISTS admin_activity_target_idx ON admin_activity (kind, target_id, at DESC)`;
    await sql`CREATE INDEX IF NOT EXISTS admin_activity_actor_idx ON admin_activity (actor_id, at DESC)`;
    await sql`INSERT INTO schema_migrations (name) VALUES (${SCHEMA}) ON CONFLICT DO NOTHING`;
  })().catch((error) => {
    schemaPromise = null;
    throw error;
  });
  return schemaPromise;
}

export interface ActivityInput {
  action: string;
  kind: ActivityKind;
  targetId?: string | number | null;
  targetName?: string | null;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  kept?: unknown;
}

/** The INSERT itself, for putting in the same transaction as the change it describes. */
export function activityQuery(actor: Actor, entry: ActivityInput) {
  return sql`
    INSERT INTO admin_activity (actor_id, actor_name, action, kind, target_id, target_name, before, after, kept)
    VALUES (${actor.id}, ${actor.name}, ${entry.action}, ${entry.kind}, ${entry.targetId == null ? null : String(entry.targetId)}, ${entry.targetName?.slice(0, 200) ?? null},
      ${entry.before ? JSON.stringify(entry.before) : null}::jsonb, ${entry.after ? JSON.stringify(entry.after) : null}::jsonb,
      ${entry.kept === undefined ? null : JSON.stringify(entry.kept)}::jsonb)
    RETURNING id
  `;
}

/** Writes one line. The work it describes is already done, so a failure here is logged and never stops anyone. */
export async function recordActivity(actor: Actor, entry: ActivityInput): Promise<void> {
  if (!isDbConfigured) return;
  try {
    await ensureActivityTable();
    await activityQuery(actor, entry);
  } catch (error) {
    console.error(`[activity] Could not record "${entry.action}":`, error);
  }
}

const HREF: Partial<Record<ActivityKind, (id: string) => string>> = {
  product: (id) => `/admin/products/${encodeURIComponent(id)}`,
  order: (id) => `/admin/orders/${id}`,
  team: () => '/admin/team',
  text: () => '/admin/texts',
  chat: () => '/admin/chats'
};
const REMOVED = new Set(['product_removed', 'order_removed']);
/** What Undo knows how to put back. */
export const UNDOABLE = new Set(['product_edited', 'product_hidden', 'product_shown', 'product_removed', 'order_removed']);

export const ACTIVITY_PAGE = 40;

export async function listActivity(options: {
  page?: number;
  limit?: number;
  kinds?: ActivityKind[];
  who?: string;
  about?: { kind: ActivityKind; id: string };
  /** Only these, like "product_approved". */
  actions?: string[];
  /** Leaves out the sign-ins, for the short list on Home. */
  quiet?: boolean;
} = {}): Promise<{ rows: ActivityRow[]; page: number; pages: number }> {
  if (!isDbConfigured) return { rows: [], page: 1, pages: 1 };
  await Promise.all([ensureActivityTable(), ensureStaffTables()]);
  const page = Math.max(1, Math.trunc(options.page ?? 1));
  const limit = options.limit ?? ACTIVITY_PAGE;
  const kinds = options.about ? [options.about.kind] : options.kinds?.length ? options.kinds : null;
  const target = options.about?.id ?? null;
  const who = options.who || null;
  const quiet = options.quiet === true;
  const actions = options.actions?.length ? options.actions : null;
  const [rows, [counted]] = await Promise.all([
    sql`
      SELECT a.id, a.at, a.actor_id, COALESCE(m.name, a.actor_name) AS who, a.action, a.kind, a.target_id, a.target_name, a.before, a.after, a.undone_at
      FROM admin_activity a LEFT JOIN admin_members m ON m.id = a.actor_id
      WHERE (${kinds}::text[] IS NULL OR a.kind = ANY(${kinds}::text[])) AND (${target}::text IS NULL OR a.target_id = ${target})
        AND (${who}::text IS NULL OR a.actor_id = ${who}) AND (NOT ${quiet}::boolean OR a.action <> 'signed_in') AND (${actions}::text[] IS NULL OR a.action = ANY(${actions}::text[]))
      ORDER BY a.at DESC, a.id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}
    `,
    sql`
      SELECT COUNT(*)::INT AS total FROM admin_activity a
      WHERE (${kinds}::text[] IS NULL OR a.kind = ANY(${kinds}::text[])) AND (${target}::text IS NULL OR a.target_id = ${target})
        AND (${who}::text IS NULL OR a.actor_id = ${who}) AND (NOT ${quiet}::boolean OR a.action <> 'signed_in') AND (${actions}::text[] IS NULL OR a.action = ANY(${actions}::text[]))
    `
  ]);
  const oldest = Date.now() - UNDO_DAYS * 86_400_000;
  return {
    rows: rows.map((row: any): ActivityRow => ({
      id: String(row.id),
      at: new Date(row.at).toISOString(),
      who: row.who,
      whoId: row.actor_id,
      what: actionText(row.action),
      action: row.action,
      name: row.target_name,
      href: row.target_id && !REMOVED.has(row.action) ? (HREF[row.kind as ActivityKind]?.(row.target_id) ?? null) : null,
      changes: changesOf(row.before, row.after),
      canUndo: UNDOABLE.has(row.action) && !row.undone_at && new Date(row.at).getTime() > oldest,
      undone: Boolean(row.undone_at)
    })),
    page,
    pages: Math.max(1, Math.ceil(Number(counted?.total ?? 0) / limit))
  };
}

export interface StoredActivity {
  id: string;
  at: string;
  action: string;
  kind: ActivityKind;
  targetId: string;
  targetName: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  kept: Record<string, unknown> | null;
  undone: boolean;
}

export async function getActivity(id: string): Promise<StoredActivity | null> {
  if (!/^\d{1,18}$/.test(id)) return null;
  await ensureActivityTable();
  const [row] = await sql`SELECT * FROM admin_activity WHERE id = ${id}::bigint`;
  return row
    ? { id: String(row.id), at: new Date(row.at).toISOString(), action: row.action, kind: row.kind, targetId: row.target_id ?? '', targetName: row.target_name, before: row.before, after: row.after, kept: row.kept, undone: Boolean(row.undone_at) }
    : null;
}

/** Claims an undo: true for the one caller that gets it. */
export async function claimUndo(id: string, actor: Actor): Promise<boolean> {
  return (await sql`UPDATE admin_activity SET undone_at = NOW(), undone_by = ${actor.id} WHERE id = ${id}::bigint AND undone_at IS NULL RETURNING id`).length > 0;
}

export async function releaseUndo(id: string): Promise<void> {
  await sql`UPDATE admin_activity SET undone_at = NULL, undone_by = NULL WHERE id = ${id}::bigint`;
}

/** Things removed and not brought back yet, newest first. */
export async function listRemoved(kind: 'product' | 'order'): Promise<{ id: string; at: string; who: string; name: string; kept: Record<string, any> }[]> {
  if (!isDbConfigured) return [];
  await ensureActivityTable();
  const rows = await sql`
    SELECT id, at, actor_name, target_name, kept FROM admin_activity
    WHERE kind = ${kind} AND action = ${`${kind}_removed`} AND undone_at IS NULL AND kept IS NOT NULL AND at > NOW() - make_interval(days => ${UNDO_DAYS}::INTEGER)
    ORDER BY at DESC LIMIT 100
  `;
  return rows.map((row: any) => ({ id: String(row.id), at: new Date(row.at).toISOString(), who: row.actor_name, name: row.target_name ?? '', kept: row.kept }));
}
