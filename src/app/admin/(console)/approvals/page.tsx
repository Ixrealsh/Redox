import type { Metadata } from 'next';
import { staffPage } from '@/lib/admin-page';
import { getApprovals } from '@/lib/approvals';
import { PageTitle, ui } from '../../_ui/kit';
import { ApprovalList } from './ApprovalList';

export const metadata: Metadata = { title: 'Approvals' };

export default async function ApprovalsPage() {
  const staff = await staffPage('/admin/approvals', ['products_publish']);
  const approvals = await getApprovals(staff);
  return (
    <div className={ui.page}>
      <PageTitle hint="What waits for your OK. Nothing here is in the shop, booked or used until you say so.">Approvals</PageTitle>
      <ApprovalList {...approvals} now={new Date().toISOString()} />
    </div>
  );
}
