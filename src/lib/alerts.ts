import { after } from 'next/server';
import { ensureSettingsTables, getShopSettings } from '@/lib/admin-settings-db';
import type { Audience, ShopSettings } from '@/lib/admin-settings';
import { isDbConfigured, sql } from '@/lib/db';
import { resolveSiteUrl } from '@/lib/site-url';
import { cleanPermissions, type Permission } from '@/lib/staff-permissions';
import { createPushKey, pushPublicKey, sendPush, type PushKey, type PushTarget } from '@/lib/web-push';

/** Free alerts on the team's phones. The main admin chooses in Settings who gets which. */

export type AlertKind = 'paid' | 'approve' | 'team';
export interface Alert {
  title: string;
  body: string;
  /** Opens when the alert is tapped. */
  url: string;
}

const SETTING: Record<AlertKind, keyof Pick<ShopSettings, 'alertPaid' | 'alertApprove' | 'alertTeam'>> = { paid: 'alertPaid', approve: 'alertApprove', team: 'alertTeam' };
/** With "Team" chosen, only the people whose job it is. */
const JOB: Record<AlertKind, Permission | null> = { paid: 'orders_view', approve: 'products_publish', team: null };

/** The shop's own signing key: made once, on first use, and kept in the database. */
async function pushKey(): Promise<PushKey> {
  await ensureSettingsTables();
  const [found] = await sql`SELECT value FROM admin_settings WHERE key = 'push_key'`;
  if (found) return found.value;
  await sql`INSERT INTO admin_settings (key, value) VALUES ('push_key', ${JSON.stringify(createPushKey())}::jsonb) ON CONFLICT DO NOTHING`;
  const [made] = await sql`SELECT value FROM admin_settings WHERE key = 'push_key'`;
  return made.value;
}

export const getPushPublicKey = async (): Promise<string> => pushPublicKey(await pushKey());

async function phonesFor(audience: Audience, job: Permission | null): Promise<PushTarget[]> {
  const rows = await sql`
    SELECT p.endpoint, p.p256dh, p.auth, m.is_owner, m.permissions FROM admin_push p JOIN admin_members m ON m.id = p.member_id WHERE m.active
  `;
  return rows
    .filter((row: any) => row.is_owner || (audience === 'team' && job !== null && cleanPermissions(row.permissions).includes(job)))
    .map((row: any) => ({ endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth }));
}

async function deliver(targets: PushTarget[], alert: Alert): Promise<number> {
  if (!targets.length) return 0;
  const key = await pushKey();
  const message = JSON.stringify(alert);
  const results = await Promise.allSettled(targets.map((target) => sendPush(target, message, key, resolveSiteUrl())));
  const gone = targets.filter((_, index) => { const result = results[index]; return result.status === 'fulfilled' && result.value === 'gone'; });
  if (gone.length) await sql`DELETE FROM admin_push WHERE endpoint = ANY(${gone.map((target) => target.endpoint)}::text[])`;
  return results.filter((result) => result.status === 'fulfilled' && result.value === 'sent').length;
}

/** Tells the right people once the page has answered, so nobody waits for it. Never stops the work it is about. */
export function alertTeam(kind: AlertKind, alert: Alert): void {
  if (!isDbConfigured) return;
  const run = async () => {
    try {
      const audience = (await getShopSettings())[SETTING[kind]];
      if (audience !== 'off') await deliver(await phonesFor(audience, JOB[kind]), alert);
    } catch (error) {
      console.error(`[alerts] Could not send "${kind}":`, error);
    }
  };
  try {
    after(run);
  } catch {
    // Not inside a request (a script or a test): just do it.
    void run();
  }
}

export async function savePhone(memberId: string, target: PushTarget, device: string): Promise<void> {
  await ensureSettingsTables();
  // A phone belongs to whoever turned alerts on last, so a shared phone never shows someone else's.
  await sql`
    INSERT INTO admin_push (endpoint, member_id, p256dh, auth, device) VALUES (${target.endpoint}, ${memberId}, ${target.p256dh}, ${target.auth}, ${device})
    ON CONFLICT (endpoint) DO UPDATE SET member_id = EXCLUDED.member_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, device = EXCLUDED.device
  `;
}

export async function forgetPhone(memberId: string, endpoint: string): Promise<void> {
  await ensureSettingsTables();
  await sql`DELETE FROM admin_push WHERE endpoint = ${endpoint} AND member_id = ${memberId}`;
}

/** "Send me a test", to this one phone. */
export async function testPhone(memberId: string, endpoint: string): Promise<boolean> {
  await ensureSettingsTables();
  const rows = await sql`SELECT endpoint, p256dh, auth FROM admin_push WHERE endpoint = ${endpoint} AND member_id = ${memberId}`;
  return (await deliver(rows as PushTarget[], { title: 'Alerts are on', body: 'This is how the shop will tell you.', url: '/admin' })) > 0;
}
