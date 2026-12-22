import { parseLegacyOrderItems } from '@/lib/catalog-db';
import { isDbConfigured, sql } from '@/lib/db';
import { buildShopInsights, type ShopInsights } from '@/lib/shop-insights';

/** Paid orders of the last `days` days, summarised. Never throws for an empty shop. */
export async function getShopInsights(days = 90): Promise<ShopInsights> {
  if (!isDbConfigured) return buildShopInsights([], days);
  const rows: any[] = await sql`
    SELECT items, price, delivery_method, selected_size, selected_color, product_name
    FROM orders
    WHERE payment_status = 'paid' AND created_at > NOW() - make_interval(days => ${days})
    ORDER BY created_at DESC
    LIMIT 3000`;
  return buildShopInsights(rows.map((row) => {
    const price = Number(row.price) || 0;
    const raw = typeof row.items === 'string' ? JSON.parse(row.items) : row.items;
    const items = Array.isArray(raw) && raw.length ? raw : parseLegacyOrderItems(row, price).map((item) => ({ ...item, productName: item.productName || row.product_name }));
    return { items, deliveryMethod: String(row.delivery_method || ''), price };
  }), days);
}
