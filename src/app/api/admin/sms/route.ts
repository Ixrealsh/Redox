import { NextResponse } from 'next/server';
import { z } from 'zod';
import { recordActivity } from '@/lib/activity-db';
import { getShopSettings, smsUsedToday } from '@/lib/admin-settings-db';
import { requireStaff } from '@/lib/admin-auth';
import { getSmsStatus, sendBroadcastSms, SMS_HELD_TEXT } from '@/lib/sms';
import { AUDIENCES, BROADCAST_BATCH_SIZE, estimateBroadcast, MAX_BROADCAST_CHARS, MAX_BROADCAST_RECIPIENTS, parseNumberList, personalizeSms, type BroadcastAudience, type ParsedContact } from '@/lib/sms-broadcast';
import { listSavedNumbers } from '@/lib/saved-contacts-db';
import { campaignCounts, listContacts, markPeople, peopleIn, sentToday, startCampaign, stopCampaign, takeBatch } from '@/lib/sms-broadcast-db';

export const dynamic = 'force-dynamic';
// One batch is at most 25 texts, five at a time, each given 8 seconds.
export const maxDuration = 60;

const id = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), id, message: z.string().trim().min(1, 'Write the message first.').max(1000), audience: z.string().max(20), numbers: z.string().max(100_000).default(''), again: z.boolean().default(false) }),
  z.object({ action: z.literal('next'), id }),
  z.object({ action: z.literal('stop'), id })
]);

const no = (error: string, status: number, extra: Record<string, unknown> = {}) => NextResponse.json({ error, ...extra }, { status });

/**
 * Texts to many customers. `start` works out who they are here on the server
 * (their numbers never go to the browser), `next` sends to the following 25,
 * `stop` ends it.
 */
export async function POST(request: Request) {
  const auth = await requireStaff('texts');
  if ('response' in auth) return auth.response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return no(parsed.error.issues[0]?.message ?? 'Check the message.', 400);
  const body = parsed.data;
  try {
    if (body.action === 'stop') return NextResponse.json({ success: true, stopped: await stopCampaign(body.id) });

    const settings = await getShopSettings();
    if (!getSmsStatus().configured) return no('Texts are not set up on the server (Hubtel).', 503);
    if (!settings.smsMaster) return no('All texts are switched off in Settings.', 409);

    if (body.action === 'start') {
      if (!AUDIENCES.some((entry) => entry.id === body.audience)) return no('Choose who gets it.', 400);
      const typed = parseNumberList(body.numbers);
      const byNumber = new Map<string, ParsedContact>(typed.contacts.map((contact) => [contact.msisdn, contact]));
      if (body.audience !== 'none') {
        const [contacts, saved] = await Promise.all([listContacts(), listSavedNumbers()]);
        for (const person of peopleIn(contacts, saved, body.audience as BroadcastAudience)) byNumber.set(person.msisdn, person);
      }
      const people = [...byNumber.values()];
      if (!people.length) return no('Nobody matches, so there is no one to text.', 400);
      if (people.length > MAX_BROADCAST_RECIPIENTS) return no(`At most ${MAX_BROADCAST_RECIPIENTS} people at once.`, 400);
      const estimate = estimateBroadcast(body.message, people.map((person) => person.name));
      if (estimate.maxLength > MAX_BROADCAST_CHARS) return no(`The message is too long. Keep it under ${MAX_BROADCAST_CHARS} letters.`, 400);
      if (settings.smsDailyLimit > 0) {
        const left = Math.max(0, settings.smsDailyLimit - (await smsUsedToday()));
        if (estimate.credits > left) return no(`This needs ${estimate.credits} texts, and today’s limit leaves ${left}.`, 409);
      }
      if (!body.again && (await sentToday(body.message))) return no('You already sent these same words today.', 409, { again: true });
      await startCampaign({ id: body.id, message: body.message, audience: AUDIENCES.find((entry) => entry.id === body.audience)!.label, madeBy: auth.staff.name, people });
      await recordActivity(auth.staff, { action: 'customers_texted', kind: 'text', targetId: body.id, targetName: AUDIENCES.find((entry) => entry.id === body.audience)!.label, after: { people: people.length, message: body.message } });
      return NextResponse.json({ success: true, total: people.length, credits: estimate.credits });
    }

    const batch = await takeBatch(body.id, BROADCAST_BATCH_SIZE);
    if (!batch) return no('That text was not found.', 404);
    if (batch.people.length) {
      const results = await sendBroadcastSms(batch.people.map((person) => ({ msisdn: person.msisdn, message: personalizeSms(batch.message, person.name) }))).catch(() => null);
      const held = results?.length && results.every((result) => result.reason === results[0]!.reason) ? SMS_HELD_TEXT[results[0]!.reason ?? ''] : undefined;
      if (held) {
        // Stopped by the shop's own settings: nobody was texted, so they stay on the list.
        await markPeople(body.id, batch.people.map((person) => person.msisdn), 'waiting');
        return no(held, 409);
      }
      // No answer at all may still mean it went out, so those are never tried again by themselves.
      await markPeople(body.id, batch.people.filter((_, index) => results?.[index]?.ok).map((person) => person.msisdn), 'sent');
      await markPeople(body.id, batch.people.filter((_, index) => !results?.[index]?.ok).map((person) => person.msisdn), 'failed');
    }
    return NextResponse.json({ success: true, ...(await campaignCounts(body.id)) });
  } catch (error) {
    console.error('[SMS] Texting customers failed:', error);
    return no('That did not work. Nobody is texted twice, so you can try again.', 503);
  }
}
