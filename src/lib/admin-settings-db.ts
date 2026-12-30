import { isDbConfigured, sql } from '@/lib/db';
import { cleanSettings, DEFAULT_SETTINGS, type ShopSettings, type SmsKind, type SmsUsage } from '@/lib/admin-settings';

/** The main admin's choices about texts and alerts, and a count of every text that was paid for. */

const SCHEMA = 'admin_settings_v1';
let schemaPromise: Promise<void> | null = null;

export function ensureSettingsTables(): Promise<void> {
  schemaPromise ??= (async () => {
    await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name VARCHAR(160) PRIMARY KEY, applied_at TIMESTAMP WITH TIME ZONE DEFAULT NOW())`;
    if ((await sql`SELECT 1 FROM schema_migrations WHERE name = ${SCHEMA}`).length > 0) return;
    await sql`CREATE TABLE IF NOT EXISTS admin_settings (key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW())`;
    await sql`
      CREATE TABLE IF NOT EXISTS sms_log (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
        kind TEXT NOT NULL,
        -- What Hubtel bills: a long text counts as two or three.
        credits INTEGER NOT NULL,
        ok BOOLEAN NOT NULL,
        phone TEXT NOT NULL,
        order_id INTEGER
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS sms_log_at_idx ON sms_log (at DESC)`;
    await sql`
      CREATE TABLE IF NOT EXISTS admin_push (
        endpoint TEXT PRIMARY KEY,
        member_id TEXT NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        device TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS admin_push_member_idx ON admin_push (member_id)`;
    await sql`INSERT INTO schema_migrations (name) VALUES (${SCHEMA}) ON CONFLICT DO NOTHING`;
  })().catch((error) => {
    schemaPromise = null;
    throw error;
  });
  return schemaPromise;
}

export async function getShopSettings(): Promise<ShopSettings> {
  if (!isDbConfigured) return DEFAULT_SETTINGS;
  await ensureSettingsTables();
  const [row] = await sql`SELECT value FROM admin_settings WHERE key = 'shop'`;
  return cleanSettings(row?.value);
}

export async function saveShopSettings(patch: unknown): Promise<{ before: ShopSettings; after: ShopSettings }> {
  const before = await getShopSettings();
  const after = cleanSettings(patch, before);
  await sql`
    INSERT INTO admin_settings (key, value) VALUES ('shop', ${JSON.stringify(after)}::jsonb)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
  `;
  return { before, after };
}

export async function logSms(entries: { kind: SmsKind; credits: number; ok: boolean; phone: string; orderId?: number }[]): Promise<void> {
  if (!isDbConfigured || !entries.length) return;
  try {
    await ensureSettingsTables();
    await sql`
      INSERT INTO sms_log (kind, credits, ok, phone, order_id)
      SELECT x.kind, x.credits, x.ok, x.phone, x."orderId" FROM jsonb_to_recordset(${JSON.stringify(entries)}::jsonb)
        AS x(kind TEXT, credits INTEGER, ok BOOLEAN, phone TEXT, "orderId" INTEGER)
    `;
  } catch (error) {
    console.error('[SMS] Could not count a text:', error);
  }
}

/** Texts paid for today (Ghana keeps UTC all year). */
export async function smsUsedToday(): Promise<number> {
  await ensureSettingsTables();
  const [row] = await sql`SELECT COALESCE(SUM(credits), 0)::INT AS n FROM sms_log WHERE ok AND at >= date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;
  return Number(row?.n) || 0;
}

export async function getSmsUsage(): Promise<SmsUsage> {
  if (!isDbConfigured) return { today: 0, month: 0, byKind: {} };
  await ensureSettingsTables();
  const [today, rows] = await Promise.all([
    smsUsedToday(),
    sql`SELECT kind, SUM(credits)::INT AS n FROM sms_log WHERE ok AND at >= date_trunc('month', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' GROUP BY kind`
  ]);
  const byKind = Object.fromEntries(rows.map((row: any) => [row.kind, Number(row.n) || 0])) as SmsUsage['byKind'];
  return { today, month: Object.values(byKind).reduce((sum, n) => sum + (n ?? 0), 0), byKind };
}
