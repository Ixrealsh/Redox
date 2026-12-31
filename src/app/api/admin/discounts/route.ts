import { NextResponse } from 'next/server';
import { z } from 'zod';
import { onlyChanged } from '@/lib/activity';
import { recordActivity } from '@/lib/activity-db';
import { requireStaff } from '@/lib/admin-auth';
import { can } from '@/lib/staff-permissions';
import { cleanCode, discountProblem, discountWords, perPiece, type Discount, type DiscountFields } from '@/lib/discounts';
import { CodeTaken, getDiscount, removeDiscount, saveDiscount, switchDiscount, tryOnPast } from '@/lib/discounts-db';

export const dynamic = 'force-dynamic';

const no = (error: string, status: number) => NextResponse.json({ error }, { status });
const yes = (body: Record<string, unknown>) => NextResponse.json({ success: true, ...body }, { headers: { 'Cache-Control': 'no-store' } });

const amount = z.number().finite();
const day = z.iso.datetime({ offset: true }).nullable();
const ruleSchema = z.object({
  give: z.enum(['percent', 'amount', 'gift', 'delivery']),
  each: z.boolean().optional(),
  by: z.enum(['spend', 'pieces']),
  steps: z.array(z.object({ min: amount, value: amount })).max(5),
  buy: amount, free: amount,
  on: z.enum(['all', 'types', 'products']),
  types: z.array(z.enum(['tees', 'raglans', 'long-sleeve', 'caps', 'other'])).max(5),
  products: z.array(z.string().trim().min(1).max(255)).max(500),
  most: amount.nullable(),
  wholesaleToo: z.boolean()
});
const fieldsSchema = z.object({
  name: z.string().trim().max(60, 'Keep the name under 60 letters.'),
  code: z.string().max(40).nullable().transform((code) => (code === null ? null : cleanCode(code))),
  rule: ruleSchema, startsAt: day, endsAt: day, maxUses: amount.nullable(), once: z.boolean(), newOnly: z.boolean()
});
const id = z.number().int().positive();
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('save'), id: id.nullable(), fields: fieldsSchema }),
  z.object({ action: z.literal('switch'), id, on: z.boolean() }),
  z.object({ action: z.literal('remove'), id }),
  z.object({ action: z.literal('try'), rule: ruleSchema })
]);

/** Only what the chosen kind uses is kept, so an old choice left in the form can never count. */
function tidy(fields: DiscountFields): DiscountFields {
  const { rule } = fields;
  return {
    ...fields,
    rule: { ...rule, each: perPiece(rule), steps: rule.give === 'gift' ? [] : rule.steps, types: rule.on === 'types' ? rule.types : [], products: rule.on === 'products' ? rule.products : [], most: rule.give === 'delivery' || (rule.give === 'amount' && !rule.each) ? null : rule.most }
  };
}

/** How it reads in the record of who did what. */
const shape = (discount: Discount) => ({
  name: discount.name, deal: discountWords(discount.rule), code: discount.code ?? 'None', starts: discount.startsAt?.slice(0, 16).replace('T', ' ') ?? 'At once', ends: discount.endsAt?.slice(0, 16).replace('T', ' ') ?? 'Never',
  most: discount.rule.most === null ? 'No limit' : `GH₵${discount.rule.most}`, bulk: discount.rule.wholesaleToo, chosen: discount.rule.products,
  limit: discount.maxUses === null ? 'No limit' : `${discount.maxUses} times`, who: [discount.newOnly && 'First orders', discount.once && 'Once each'].filter(Boolean).join(', ') || 'Everyone'
});

export async function POST(request: Request) {
  const auth = await requireStaff('discounts');
  if ('response' in auth) return auth.response;
  const { staff } = auth;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return no(parsed.error.issues[0]?.code === 'too_big' ? parsed.error.issues[0].message : 'Check the discount and try again.', 400);
  const input = parsed.data;
  const about = (discount: Discount) => ({ kind: 'setup' as const, targetId: discount.id, targetName: discount.name });
  try {
    if (input.action === 'try') {
      const past = await tryOnPast(input.rule);
      // What the shop earns is only for people who may see the report.
      return yes({ past: can(staff, 'figures') ? past : { ...past, cost: null, sold: null } });
    }

    if (input.action === 'save') {
      const fields = tidy(input.fields);
      const problem = discountProblem(fields);
      if (problem) return no(problem, 400);
      const before = input.id === null ? null : await getDiscount(input.id);
      if (input.id !== null && !before) return no('That discount was removed.', 404);
      const saved = await saveDiscount(input.id, fields, staff.name);
      if (!saved) return no('That discount was removed.', 404);
      if (!before) await recordActivity(staff, { action: 'discount_added', ...about(saved), after: shape(saved) });
      else {
        const changed = onlyChanged(shape(before), shape(saved));
        if (Object.keys(changed.after).length) await recordActivity(staff, { action: 'discount_edited', ...about(saved), ...changed });
      }
      return yes({ discount: saved, message: 'Saved' });
    }

    if (input.action === 'switch') {
      const before = await getDiscount(input.id);
      if (!before) return no('That discount was removed.', 404);
      if (input.on && before.endsAt && new Date(before.endsAt) <= new Date()) return no('Its end is over. Open it and choose a later day.', 409);
      const saved = await switchDiscount(input.id, input.on);
      if (saved && before.isOn !== input.on) await recordActivity(staff, { action: input.on ? 'discount_on' : 'discount_off', ...about(saved) });
      return yes({ message: input.on ? 'It is on' : 'It is off' });
    }

    const gone = await removeDiscount(input.id);
    if (gone) await recordActivity(staff, { action: 'discount_removed', ...about(gone), before: shape(gone) });
    return yes({ message: 'Removed' });
  } catch (error) {
    if (error instanceof CodeTaken) return no('Another discount already has that code. Choose a different one.', 409);
    console.error('[discounts] Failed:', error);
    return no('That did not work. Try again.', 503);
  }
}
