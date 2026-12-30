import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { recordActivity } from '@/lib/activity-db';
import { requireStaff } from '@/lib/admin-auth';
import { MAX_CONTACT_FILE, readContactFile } from '@/lib/contact-file';
import { countKnown, MAX_SAVED, removeSaved, saveNumbers, searchSaved } from '@/lib/saved-contacts-db';
import { formatLocalPhone, parseNumberList, type ParsedContact } from '@/lib/sms-broadcast';
import type { Staff } from '@/lib/staff-permissions';

export const dynamic = 'force-dynamic';

const no = (error: string, status: number) => NextResponse.json({ error }, { status });
const yes = (body: Record<string, unknown>) => NextResponse.json({ success: true, ...body }, { headers: { 'Cache-Control': 'no-store' } });
const numbers = (count: number) => `${count.toLocaleString('en-GH')} number${count === 1 ? '' : 's'}`;

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), numbers: z.string().max(100_000) }),
  z.object({ action: z.literal('remove'), msisdn: z.string().regex(/^233\d{9}$/) }),
  z.object({ action: z.literal('removeFile'), batch: z.string().min(1).max(80) })
]);

/** Someone saved, by name or number. */
export async function GET(request: Request) {
  const auth = await requireStaff('texts');
  if ('response' in auth) return auth.response;
  try {
    return yes(await searchSaved(new URL(request.url).searchParams.get('q') ?? ''));
  } catch (error) {
    console.error('[contacts] Looking up failed:', error);
    return no('Could not look that up. Try again.', 503);
  }
}

async function save(staff: Staff, people: ParsedContact[], from: { batch: string; source: string }) {
  const { saved, known } = await countKnown(people.map((person) => person.msisdn));
  if (saved - known + people.length > MAX_SAVED) return no(`There is room for ${MAX_SAVED.toLocaleString('en-GH')} saved numbers. Remove some first.`, 409);
  const { added, named } = await saveNumbers(people, { ...from, addedBy: staff.name });
  if (added) await recordActivity(staff, { action: 'numbers_saved', kind: 'text', targetId: from.batch, targetName: from.source, after: { count: added } });
  const again = people.length - added;
  return yes({ added, message: added ? `${numbers(added)} saved${again ? `. ${again.toLocaleString('en-GH')} ${again === 1 ? 'was' : 'were'} there already` : ''}` : `They were all saved already${named ? `. ${named} got a name` : ''}` });
}

/**
 * A file: first only read, so the person sees what is in it; with `save` it is
 * read again and kept. The browser never decides what a number is. Or a few
 * typed numbers, or taking some out.
 */
export async function POST(request: Request) {
  const auth = await requireStaff('texts');
  if ('response' in auth) return auth.response;
  try {
    if (request.headers.get('content-type')?.startsWith('multipart/form-data')) {
      if (Number(request.headers.get('content-length')) > MAX_CONTACT_FILE + 10_000) return no('That file is too big. Keep it under 4 MB.', 413);
      const form = await request.formData().catch(() => null);
      const file = form?.get('file');
      if (!(file instanceof File)) return no('Choose a file first.', 400);
      if (file.size > MAX_CONTACT_FILE) return no('That file is too big. Keep it under 4 MB.', 413);
      const result = readContactFile(file.name, new Uint8Array(await file.arrayBuffer()));
      if (!result.ok) return no(result.error, 422);
      if (form!.get('save') === 'yes') return await save(auth.staff, result.contacts, { batch: randomUUID(), source: file.name.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 120) || 'A file' });
      const { known } = await countKnown(result.contacts.map((person) => person.msisdn));
      return yes({
        total: result.contacts.length, fresh: result.contacts.length - known, known, named: result.contacts.filter((person) => person.name).length, duplicates: result.duplicates,
        invalid: result.invalid.length, wrong: result.invalid.slice(0, 5), first: result.contacts.slice(0, 5).map((person) => ({ name: person.name ?? '', phone: formatLocalPhone(person.msisdn) }))
      });
    }

    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return no('Check the numbers.', 400);
    const body = parsed.data;
    if (body.action === 'add') {
      const { contacts } = parseNumberList(body.numbers);
      return contacts.length ? await save(auth.staff, contacts, { batch: 'typed', source: 'Typed by hand' }) : no('Type a Ghana mobile number, like 024 123 4567.', 400);
    }
    const { count, source } = await removeSaved(body.action === 'remove' ? { msisdn: body.msisdn } : { batch: body.batch });
    if (!count) return no('That is not saved any more.', 404);
    await recordActivity(auth.staff, { action: 'numbers_removed', kind: 'text', targetName: source, after: { count } });
    return yes({ message: `${numbers(count)} removed` });
  } catch (error) {
    console.error('[contacts] Saving numbers failed:', error);
    return no('That did not work. Nothing was changed; try again.', 500);
  }
}
