import { listAdminProducts } from '@/lib/admin-products-db';
import { listDiscounts, shopHabits } from '@/lib/discounts-db';
import { coverImage, productKind, type ProductKind } from '@/lib/product-display';

export interface PickProduct { slug: string; name: string; kind: ProductKind; price: number; image: string | null; bulk: boolean }

/** What the form needs to know about the shop. */
export async function shopParts() {
  const [products, habits, discounts] = await Promise.all([listAdminProducts(), shopHabits(), listDiscounts()]);
  return {
    habits, discounts,
    products: products.filter(({ approval }) => approval === 'ok').map(({ product }): PickProduct => ({ slug: product.slug, name: product.name, kind: productKind(product), price: product.price, image: coverImage(product) || null, bulk: Boolean(product.wholesale) }))
  };
}
