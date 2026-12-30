import type { Metadata } from 'next';
import Link from 'next/link';
import { staffPage } from '@/lib/admin-page';
import { cx, PageTitle, ui } from '../../_ui/kit';

export const metadata: Metadata = { title: 'Not for you yet' };

export default async function NoAccessPage() {
  await staffPage('/admin');
  return (
    <div className={cx(ui.page, ui.narrow)}>
      <PageTitle hint="The main admin has not opened this part for you. If you need it for your work, ask them to switch it on.">You can’t open this</PageTitle>
      <Link className={cx(ui.btn, ui.main, ui.mt2)} href="/admin">Back to Home</Link>
    </div>
  );
}
