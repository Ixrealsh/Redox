import { isDbConfigured, sql } from '@/lib/db';

/**
 * A record of each bulk text the admin sent: what it said, how many it went
 * to, how many got through. It stops the same promo going out twice by
 * accident, and shows what the SMS credits were spent on.
 */
export interface SmsCampaign {
  id: string;
  message: string;
  recipients: number;
  sent: number;
  failed: number;
  createdAt: string;
  updatedAt: string;
}

let schemaPromise: Promise<void> | null = null;

async function ensureSmsCampaignsTable() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS sms_campaigns (
          id TEXT PRIMARY KEY,
          message TEXT NOT NULL,
          recipients INTEGER NOT NULL DEFAULT 0,
          sent INTEGER NOT NULL DEFAULT 0,
          failed INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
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

function toCampaign(row: any): SmsCampaign {
  return {
    id: String(row.id),
    message: String(row.message ?? ''),
    recipients: Number(row.recipients) || 0,
    sent: Number(row.sent) || 0,
    failed: Number(row.failed) || 0,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString()
  };
}

export async function listSmsCampaigns(limit = 12): Promise<SmsCampaign[]> {
  if (!isDbConfigured) return [];
  await ensureSmsCampaignsTable();
  const rows = await sql`
    SELECT id, message, recipients, sent, failed, created_at, updated_at
    FROM sms_campaigns ORDER BY created_at DESC LIMIT ${limit}
  `;
  return rows.map(toCampaign);
}

/**
 * Adds one batch's outcome to its campaign. A send arrives in batches, so the
 * first creates the row and later ones add to it. A retry of numbers that
 * failed earlier moves them from failed to sent without counting them twice.
 */
export async function recordSmsBatch(input: {
  id: string;
  message: string;
  attempted: number;
  sent: number;
  failed: number;
  retry: boolean;
}): Promise<void> {
  if (!isDbConfigured) return;
  await ensureSmsCampaignsTable();
  const newRecipients = input.retry ? 0 : input.attempted;
  const failedChange = input.retry ? -input.sent : input.failed;
  await sql`
    INSERT INTO sms_campaigns (id, message, recipients, sent, failed)
    VALUES (${input.id}, ${input.message}, ${newRecipients}, ${input.sent}, ${Math.max(failedChange, 0)})
    ON CONFLICT (id) DO UPDATE SET
      recipients = sms_campaigns.recipients + ${newRecipients},
      sent = sms_campaigns.sent + ${input.sent},
      failed = GREATEST(sms_campaigns.failed + ${failedChange}, 0),
      updated_at = NOW()
  `;
}
