import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminSession } from '@/lib/admin-auth';
import { rateLimit, requestKey } from '@/lib/rate-limit';
import { getSmsStatus, sendBroadcastSms } from '@/lib/sms';
import { BROADCAST_BATCH_SIZE, MAX_BROADCAST_CHARS, personalizeSms, toGhanaMobile } from '@/lib/sms-broadcast';
import { listSmsCampaigns, recordSmsBatch } from '@/lib/sms-broadcast-db';

export const dynamic = 'force-dynamic';
// One batch is at most 25 texts, five at a time, each capped at 8 seconds.
export const maxDuration = 60;

/** Whether texts can go out, plus the recent sends. */
export async function GET() {
  const authError = await requireAdminSession();
  if (authError) return authError;

  const status = getSmsStatus();
  let campaigns: Awaited<ReturnType<typeof listSmsCampaigns>> = [];
  try {
    campaigns = await listSmsCampaigns();
  } catch (error) {
    console.error('[SMS] Could not read the send history:', error);
  }
  return NextResponse.json({ ...status, campaigns });
}

const batchSchema = z.object({
  campaignId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
  template: z.string().trim().min(1).max(MAX_BROADCAST_CHARS + 200),
  retry: z.boolean().optional().default(false),
  recipients: z
    .array(
      z.object({
        phone: z.string().trim().min(9).max(20),
        name: z.string().trim().max(60).optional()
      })
    )
    .min(1)
    .max(BROADCAST_BATCH_SIZE)
});

/**
 * Sends one batch of a bulk text. The browser splits a send into batches so a
 * long list never runs into a server timeout, shows progress as each comes
 * back, and can stop between them.
 */
export async function POST(request: Request) {
  const authError = await requireAdminSession();
  if (authError) return authError;

  if (!rateLimit(`admin-sms:${requestKey(request)}`, 240, 60_000).allowed) {
    return NextResponse.json({ error: 'Sending too fast. Wait a minute, then continue.' }, { status: 429 });
  }

  const parsed = batchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'That batch could not be read. Refresh the page and try again.' }, { status: 400 });
  }

  const { campaignId, template, retry, recipients } = parsed.data;
  if (!getSmsStatus().configured) {
    return NextResponse.json(
      { error: 'SMS is not set up: add the Hubtel client ID and secret to the server settings.' },
      { status: 503 }
    );
  }

  const longest = Math.max(...recipients.map((r) => personalizeSms(template, r.name).length));
  if (longest > MAX_BROADCAST_CHARS) {
    return NextResponse.json({ error: `The message is too long. Keep it under ${MAX_BROADCAST_CHARS} characters.` }, { status: 400 });
  }

  // Unreadable numbers fail on their own line instead of failing the batch.
  const prepared = recipients.map((recipient) => ({
    msisdn: toGhanaMobile(recipient.phone) ?? '',
    message: personalizeSms(template, recipient.name)
  }));
  const results = await sendBroadcastSms(prepared);
  const sent = results.filter((r) => r.ok).length;

  try {
    await recordSmsBatch({
      id: campaignId,
      message: template.slice(0, 1000),
      attempted: results.length,
      sent,
      failed: results.length - sent,
      retry
    });
  } catch (error) {
    // The texts went out; a missing history line must not report them as failed.
    console.error('[SMS] Could not record the send:', error);
  }

  console.log(`[SMS] Broadcast ${campaignId}: ${sent}/${results.length} accepted${retry ? ' (retry)' : ''}.`);
  return NextResponse.json({ results, sent, failed: results.length - sent });
}
