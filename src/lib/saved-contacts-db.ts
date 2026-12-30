import { isDbConfigured, sql } from '@/lib/db';
import type { ParsedContact } from '@/lib/sms-broadcast';

/** Phone numbers the team brought in themselves, kept so they can be texted any time. */

const SCHEMA = 'sms_contacts_v1';
let schemaPromise: Promise<void> | null = null;

function ensureTable(): Promise<void> {
  schemaPromise ??= (async () => {
    await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name VARCHAR(160) PRIMARY KEY, applied_at TIMESTAMP WITH TIME ZONE DEFAULT NOW())`;
    if ((await sql`SELECT 1 FROM schema_migrations WHERE name = ${SCHEMA}`).length > 0) return;
    // One row for each number, whatever file it came in with first.
    await sql`
      CREATE TABLE IF NOT EXISTS sms_contacts (
        msisdn TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        batch TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT '',
        added_by TEXT NOT NULL DEFAULT '',
        added_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS sms_contacts_batch_idx ON sms_contacts (batch)`;
    await sql`INSERT INTO schema_migrations (name) VALUES (${SCHEMA}) ON CONFLICT DO NOTHING`;
  })().catch((error: unknown) => {
    schemaPromise = null;
    throw error;
  });
  return schemaPromise;
}

/** Everyone saved: numbers a send can reach at once (MAX_BROADCAST_RECIPIENTS). */
export const MAX_SAVED = 20_000;

export async function listSavedNumbers(): Promise<ParsedContact[]> {
  if (!isDbConfigured) return [];
  await ensureTable();
  return (await sql`SELECT msisdn, name FROM sms_contacts ORDER BY msisdn`).map((row: any) => ({ msisdn: row.msisdn, name: row.name || undefined }));
}

export interface SavedBatch {
  id: string;
  source: string;
  addedBy: string;
  addedAt: string;
  count: number;
}

/** The files they came from, newest first. */
export async function listSavedBatches(): Promise<SavedBatch[]> {
  if (!isDbConfigured) return [];
  await ensureTable();
  const rows = await sql`SELECT batch, MIN(source) AS source, MIN(added_by) AS added_by, MAX(added_at) AS added_at, COUNT(*)::INT AS count FROM sms_contacts GROUP BY batch ORDER BY MAX(added_at) DESC`;
  return rows.map((row: any) => ({ id: row.batch, source: row.source, addedBy: row.added_by, addedAt: new Date(row.added_at).toISOString(), count: row.count }));
}

export interface SavedContact {
  msisdn: string;
  name: string;
  source: string;
}

/** For looking someone up: part of a name, or of a number written any way. */
export async function searchSaved(text: string, limit = 50): Promise<{ people: SavedContact[]; total: number }> {
  if (!isDbConfigured) return { people: [], total: 0 };
  await ensureTable();
  const words = text.trim().slice(0, 60);
  const digits = /^[\d\s+()-]+$/.test(words) ? words.replace(/\D/g, '').replace(/^(?:00233|233|0)/, '') : '';
  const like = `%${words.replace(/[%_\\]/g, '\\$&')}%`;
  const rows = await sql`
    SELECT msisdn, name, source, COUNT(*) OVER ()::INT AS total FROM sms_contacts
    WHERE ${words === ''} OR (${digits !== ''} AND msisdn LIKE ${`%${digits}%`}) OR (${digits === ''} AND name ILIKE ${like})
    ORDER BY name = '', lower(name), msisdn LIMIT ${limit}
  `;
  return { people: rows.map((row: any) => ({ msisdn: row.msisdn, name: row.name, source: row.source })), total: rows[0]?.total ?? 0 };
}

/** How many of these are saved already, and how many there are in all. */
export async function countKnown(numbers: string[]): Promise<{ known: number; saved: number }> {
  await ensureTable();
  const [row] = await sql`SELECT COUNT(*)::INT AS saved, COUNT(*) FILTER (WHERE msisdn = ANY(${numbers}::text[]))::INT AS known FROM sms_contacts`;
  return { known: row!.known, saved: row!.saved };
}

/** Saves the new ones. A number that is there already only gets a name it did not have. */
export async function saveNumbers(people: ParsedContact[], from: { batch: string; source: string; addedBy: string }): Promise<{ added: number; named: number }> {
  await ensureTable();
  const rows = await sql`
    INSERT INTO sms_contacts (msisdn, name, batch, source, added_by)
    SELECT x.msisdn, COALESCE(x.name, ''), ${from.batch}, ${from.source}, ${from.addedBy} FROM jsonb_to_recordset(${JSON.stringify(people)}::jsonb) AS x(msisdn TEXT, name TEXT)
    ON CONFLICT (msisdn) DO UPDATE SET name = EXCLUDED.name WHERE sms_contacts.name = '' AND EXCLUDED.name <> ''
    RETURNING batch = ${from.batch} AS fresh
  `;
  const added = rows.filter((row: any) => row.fresh).length;
  return { added, named: rows.length - added };
}

export async function removeSaved(what: { msisdn: string } | { batch: string }): Promise<{ count: number; source: string }> {
  await ensureTable();
  const rows = 'msisdn' in what ? await sql`DELETE FROM sms_contacts WHERE msisdn = ${what.msisdn} RETURNING source` : await sql`DELETE FROM sms_contacts WHERE batch = ${what.batch} RETURNING source`;
  return { count: rows.length, source: rows[0]?.source ?? '' };
}
