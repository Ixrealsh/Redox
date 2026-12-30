import type { Metadata } from 'next';
import { staffPage } from '@/lib/admin-page';
import { getAdminProduct, listAdminProducts } from '@/lib/admin-products-db';
import { EMPTY_PRODUCT, fieldsOf } from '@/lib/product-form';
import { can } from '@/lib/staff-permissions';
import { PageTop, ui } from '../../../_ui/kit';
import { ProductDesk } from '../ProductDesk';

export const metadata: Metadata = { title: 'Add product' };

export default async function NewProductPage({ searchParams }: PageProps<'/admin/products/new'>) {
  const staff = await staffPage('/admin/products/new', 'products_add');
  const { like } = await searchParams;
  const [all, model] = await Promise.all([listAdminProducts(), typeof like === 'string' ? getAdminProduct(like) : null]);
  const start = model ? { ...fieldsOf(model.product), name: '', cover: null, colours: fieldsOf(model.product).colours.map((colour) => ({ ...colour, photos: [] })) } : EMPTY_PRODUCT;
  return (
    <div className={ui.page}>
      <PageTop back={{ href: '/admin/products', label: 'Products' }} title="Add product" />
      <ProductDesk
        kinds={all.map((item) => item.product.category)}
        may={{ edit: true, publish: can(staff, 'products_publish'), remove: false, add: true, show: false }}
        saved={start}
      />
    </div>
  );
}
