import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { listActivity } from '@/lib/activity-db';
import { staffPage } from '@/lib/admin-page';
import { getAdminProduct, lastDecline, listAdminProducts } from '@/lib/admin-products-db';
import { fieldsOf } from '@/lib/product-form';
import { can } from '@/lib/staff-permissions';
import { PageTop, ui } from '../../../_ui/kit';
import { PRODUCT_PEOPLE } from '../../../_ui/places';
import { ProductDesk } from '../ProductDesk';

export const metadata: Metadata = { title: 'Product' };

export default async function ProductPage({ params }: PageProps<'/admin/products/[id]'>) {
  const id = decodeURIComponent((await params).id);
  const staff = await staffPage(`/admin/products/${encodeURIComponent(id)}`, PRODUCT_PEOPLE);
  const item = await getAdminProduct(id);
  if (!item) notFound();
  const [all, history, declined] = await Promise.all([
    listAdminProducts(), listActivity({ about: { kind: 'product', id }, limit: 20 }), item.approval === 'declined' ? lastDecline(id) : null
  ]);
  const own = item.approval !== 'ok' && item.createdById === staff.id;
  return (
    <div className={ui.page}>
      <PageTop back={{ href: '/admin/products', label: 'Products' }} title={item.product.name.trim() || 'Product'} />
      <ProductDesk
        history={history.rows}
        item={item}
        kinds={all.map((entry) => entry.product.category)}
        may={{ edit: can(staff, 'products_edit') || (own && can(staff, 'products_add')), publish: can(staff, 'products_publish'), remove: can(staff, 'products_remove') || own, add: can(staff, 'products_add'), show: can(staff, 'products_edit') }}
        sentBack={declined}
        saved={fieldsOf(item.product)}
      />
    </div>
  );
}
