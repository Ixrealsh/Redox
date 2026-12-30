import type { Metadata } from 'next';
import { staffPage } from '@/lib/admin-page';
import { discountIdeas } from '@/lib/discount-ideas';
import type { DiscountFields } from '@/lib/discounts';
import { PageTop, ui } from '../../../_ui/kit';
import { DiscountForm } from '../DiscountForm';
import { Ideas } from '../Ideas';
import { shopParts } from '../shop-parts';

export const metadata: Metadata = { title: 'New discount' };

export default async function NewDiscountPage({ searchParams }: PageProps<'/admin/discounts/new'>) {
  await staffPage('/admin/discounts/new', 'discounts');
  const { idea, from } = await searchParams;
  const { products, habits, discounts } = await shopParts();
  const ideas = discountIdeas(habits, discounts.flatMap(({ code }) => code ?? []));
  const copied = typeof from === 'string' ? discounts.find(({ id }) => String(id) === from) : undefined;
  // A copy starts today, and never with the same code.
  const start: DiscountFields | undefined = copied ? { name: copied.name, rule: copied.rule, code: copied.code && '', startsAt: null, endsAt: null, maxUses: copied.maxUses, once: copied.once, newOnly: copied.newOnly } : ideas.find(({ key }) => key === idea)?.fields;
  if (!start) {
    return (
      <div className={ui.page}>
        <PageTop back={{ href: '/admin/discounts', label: 'Discounts' }} title="New discount" />
        <p className={ui.hint}>Pick one to start. You can change everything on the next page.</p>
        <Ideas ideas={ideas} />
      </div>
    );
  }
  return (
    <div className={ui.page}>
      <PageTop back={{ href: '/admin/discounts/new', label: 'the ideas' }} title={ideas.find(({ key }) => key === idea && key !== 'blank')?.title ?? 'New discount'} />
      <DiscountForm key={`${idea}-${from}`} others={discounts.filter(({ state, code }) => !code && (state === 'running' || state === 'soon')).map(({ name }) => name)} products={products} start={start} usual={habits.spend} />
    </div>
  );
}
