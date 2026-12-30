import { isDbConfigured, sql } from '@/lib/db';
import { collectCustomerContacts, matchesAudience, type BroadcastAudience, type CustomerContact, type ParsedContact } from '@/lib/sms-broadcast';

/**
 * Texts to many customers at once. Who gets one is written down before the first
 * goes out, and each person is ticked off as it is sent. So a closed browser, a
 * lost connection or a second press can never text (or bill) anyone twice.
 */

const SCHEMA = 'sms_campaigns_v2';
let schemaPromise: Promise<void> | null = null;

async function ensureTables() {
  schemaPromise ??= (async () => {
    await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name VARCHAR(160) PRIMARY KEY, applied_at TIMESTAMP WITH TIME ZONE DEFAULT NOW())`;
    if ((await sql`SELECT 1 FROM schema_migrations WHERE name = ${SCHEMA}`).length > 0) return;
    await sql`
      CREATE TABLE IF NOT EXISTS sms_campaigns (
        id TEXT PRIMARY KEY,
        message TEXT NOT NULL,
        audience TEXT NOT NULL DEFAULT '',
        made_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
      )
    `;
    // A database that made the older, never-used version of this table.
    await sql`ALTER TABLE sms_campaigns ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS made_by TEXT NOT NULL DEFAULT ''`;
    await sql`
      CREATE TABLE IF NOT EXISTS sms_campaign_people (
        campaign_id TEXT NOT NULL REFERENCES sms_campaigns (id) ON DELETE CASCADE,
        msisdn TEXT NOT NULL,
        name TEXT,
        state TEXT NOT NULL DEFAULT 'waiting',
        PRIMARY KEY (campaign_id, msisdn)
      )
    `;
    await sql`INSERT INTO schema_migrations (name) VALUES (${SCHEMA}) ON CONFLICT DO NOTHING`;
  })().catch((error: unknown) => {
    schemaPromise = null;
    throw error;
  });
  await schemaPromise;
}

export async function listContacts(): Promise<CustomerContact[]> {
  if (!isDbConfigured) return [];
  const rows = await sql`SELECT customer_name, customer_phone, payment_status, price, created_at, source FROM orders`;
  return collectCustomerContacts(rows.map((row: any) => ({
    customerName: row.customer_name, customerPhone: row.customer_phone, paymentStatus: row.payment_status, price: Number(row.price), createdAt: new Date(row.created_at).toISOString(), source: row.source
  })));
}

export const contactsIn = (contacts: CustomerContact[], audience: BroadcastAudience): ParsedContact[] =>
  contacts.filter((contact) => matchesAudience(contact, audience)).map(({ msisdn, name }) => ({ msisdn, name }));

/** Who a group is right now: customers, saved numbers or both, each number once. A customer's own name counts first. */
export function peopleIn(contacts: CustomerContact[], saved: ParsedContact[], audience: BroadcastAudience): ParsedContact[] {
  const byNumber = new Map<string, ParsedContact>(audience === 'saved' || audience === 'everyone' ? saved.map((person) => [person.msisdn, person]) : []);
  for (const contact of contactsIn(contacts, audience)) byNumber.set(contact.msisdn, contact.name ? contact : { ...contact, name: byNumber.get(contact.msisdn)?.name });
  return [...byNumber.values()];
}

export interface SmsCampaign {
  id: string;
  message: string;
  audience: string;
  madeBy: string;
  createdAt: string;
  total: number;
  sent: number;
  failed: number;
  waiting: number;
}

export async function listSmsCampaigns(limit = 10): Promise<SmsCampaign[]> {
  if (!isDbConfigured) return [];
  await ensureTables();
  const rows = await sql`
    SELECT c.*, COUNT(p.*)::INT AS total, COUNT(p.*) FILTER (WHERE p.state = 'sent')::INT AS sent,
      COUNT(p.*) FILTER (WHERE p.state = 'failed')::INT AS failed, COUNT(p.*) FILTER (WHERE p.state IN ('waiting', 'sending'))::INT AS waiting
    FROM sms_campaigns c LEFT JOIN sms_campaign_people p ON p.campaign_id = c.id
    GROUP BY c.id ORDER BY c.created_at DESC LIMIT ${limit}
  `;
  return rows.map((row: any) => ({
    id: row.id, message: row.message, audience: row.audience, madeBy: row.made_by, createdAt: new Date(row.created_at).toISOString(),
    total: row.total, sent: row.sent, failed: row.failed, waiting: row.waiting
  }));
}

/** Whether these very words already went out in the last day. */
export async function sentToday(message: string): Promise<boolean> {
  await ensureTables();
  return (await sql`SELECT 1 FROM sms_campaigns WHERE message = ${message} AND created_at > NOW() - INTERVAL '1 day' LIMIT 1`).length > 0;
}

/** Writes down who will get it. Pressing twice with the same id changes nothing. */
export async function startCampaign(input: { id: string; message: string; audience: string; madeBy: string; people: ParsedContact[] }): Promise<void> {
  await ensureTables();
  await (sql as any).transaction([
    sql`INSERT INTO sms_campaigns (id, message, audience, made_by) VALUES (${input.id}, ${input.message}, ${input.audience}, ${input.madeBy}) ON CONFLICT DO NOTHING`,
    sql`
      INSERT INTO sms_campaign_people (campaign_id, msisdn, name)
      SELECT ${input.id}, x.msisdn, x.name FROM jsonb_to_recordset(${JSON.stringify(input.people)}::jsonb) AS x(msisdn TEXT, name TEXT) ON CONFLICT DO NOTHING
    `
  ]);
}

/** Takes the next people off the waiting list, for this caller only. */
export async function takeBatch(id: string, size: number): Promise<{ message: string; people: ParsedContact[] } | null> {
  await ensureTables();
  const [campaign] = await sql`SELECT message FROM sms_campaigns WHERE id = ${id}`;
  if (!campaign) return null;
  const rows = await sql`
    UPDATE sms_campaign_people SET state = 'sending' WHERE (campaign_id, msisdn) IN (
      SELECT campaign_id, msisdn FROM sms_campaign_people WHERE campaign_id = ${id} AND state = 'waiting' ORDER BY msisdn LIMIT ${size} FOR UPDATE SKIP LOCKED
    ) RETURNING msisdn, name
  `;
  return { message: campaign.message, people: rows.map((row: any) => ({ msisdn: row.msisdn, name: row.name ?? undefined })) };
}

export async function markPeople(id: string, msisdns: string[], state: 'waiting' | 'sent' | 'failed'): Promise<void> {
  if (msisdns.length) await sql`UPDATE sms_campaign_people SET state = ${state} WHERE campaign_id = ${id} AND msisdn = ANY(${msisdns}::text[])`;
}

/** Whoever has not got it yet never will. */
export async function stopCampaign(id: string): Promise<number> {
  await ensureTables();
  return (await sql`UPDATE sms_campaign_people SET state = 'stopped' WHERE campaign_id = ${id} AND state = 'waiting' RETURNING msisdn`).length;
}

export async function campaignCounts(id: string): Promise<{ sent: number; failed: number; waiting: number }> {
  const [row] = await sql`
    SELECT COUNT(*) FILTER (WHERE state = 'sent')::INT AS sent, COUNT(*) FILTER (WHERE state = 'failed')::INT AS failed, COUNT(*) FILTER (WHERE state = 'waiting')::INT AS waiting
    FROM sms_campaign_people WHERE campaign_id = ${id}
  `;
  return row as { sent: number; failed: number; waiting: number };
}
