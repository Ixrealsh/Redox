/**
 * What the shop's real orders say: what sells, in which sizes and colours, and
 * how people collect. The WhatsApp bot reads this once a day and keeps it as
 * notes, so its recommendations follow what customers actually buy.
 */
export interface InsightItem {
  productName: string;
  color: string;
  size: string;
  quantity: number;
}

export interface InsightOrder {
  items: InsightItem[];
  deliveryMethod: string;
  price: number;
}

export interface ShopInsights {
  days: number;
  orders: number;
  bestSellers: { name: string; count: number }[];
  topSizes: { name: string; count: number }[];
  topColours: { name: string; count: number }[];
  /** Share of orders collected at the store (0–1). */
  pickupShare: number;
  averageOrder: number;
  averageItems: number;
}

const top = (counts: Map<string, number>, limit: number) =>
  [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));

const tidy = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();

export function buildShopInsights(orders: InsightOrder[], days = 90): ShopInsights {
  const products = new Map<string, number>();
  const sizes = new Map<string, number>();
  const colours = new Map<string, number>();
  let pickups = 0;
  let money = 0;
  let pieces = 0;
  for (const order of orders) {
    if (order.deliveryMethod === 'store-pickup') pickups++;
    money += Number(order.price) || 0;
    for (const item of order.items) {
      const quantity = Math.max(0, Math.round(Number(item.quantity) || 0));
      if (!quantity) continue;
      pieces += quantity;
      const name = tidy(item.productName);
      const size = tidy(item.size).toUpperCase();
      // "Black" and "BLACK" are one colour to a customer.
      const colour = tidy(item.color).toLowerCase().replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
      if (name) products.set(name, (products.get(name) || 0) + quantity);
      if (size && size !== 'QTY' && size !== 'ONE SIZE') sizes.set(size, (sizes.get(size) || 0) + quantity);
      if (colour) colours.set(colour, (colours.get(colour) || 0) + quantity);
    }
  }
  const count = orders.length;
  return {
    days,
    orders: count,
    bestSellers: top(products, 5),
    topSizes: top(sizes, 4),
    topColours: top(colours, 4),
    pickupShare: count ? Math.round((pickups / count) * 100) / 100 : 0,
    averageOrder: count ? Math.round((money / count) * 100) / 100 : 0,
    averageItems: count ? Math.max(1, Math.round(pieces / count)) : 0
  };
}
