import { isDbConfigured, sql } from '@/lib/db';
import { parseHeroPicks, type HeroPick } from '@/lib/hero-product';

let schemaPromise: Promise<void> | null = null;

async function ensureHomepageSettingsTable() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS homepage_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          hero JSONB NOT NULL DEFAULT '[]'::jsonb,
          updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
        )
      `;
    })().catch((error: unknown) => {
      schemaPromise = null;
      throw error;
    });
  }
  await schemaPromise;
}

/** What the admin put in the homepage picture. Empty means the site chooses. */
export async function getHeroPicks(): Promise<HeroPick[]> {
  if (!isDbConfigured) return [];
  await ensureHomepageSettingsTable();
  const rows = await sql`SELECT hero FROM homepage_settings WHERE id = 1`;
  const stored: unknown = rows[0]?.hero;
  if (typeof stored !== 'string') return parseHeroPicks(stored) ?? [];
  try {
    return parseHeroPicks(JSON.parse(stored)) ?? [];
  } catch {
    return [];
  }
}

/**
 * The same, for pages that must always load. The homepage is worth more than
 * the setting: if it cannot be read, the site chooses the picture.
 */
export async function getHeroPicksOrAutomatic(): Promise<HeroPick[]> {
  try {
    return await getHeroPicks();
  } catch (error) {
    console.error('Could not read the homepage picture setting:', error);
    return [];
  }
}

export async function saveHeroPicks(picks: HeroPick[]): Promise<HeroPick[]> {
  if (!isDbConfigured) throw new Error('Database is unavailable. The homepage was not changed.');
  await ensureHomepageSettingsTable();
  await sql`
    INSERT INTO homepage_settings (id, hero, updated_at)
    VALUES (1, ${JSON.stringify(picks)}::jsonb, NOW())
    ON CONFLICT (id) DO UPDATE SET hero = EXCLUDED.hero, updated_at = NOW()
  `;
  return picks;
}
