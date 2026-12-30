import { escapeHtml } from '@/lib/order-slip';
import { formatAdminDateTime } from '@/lib/admin-metrics';
import { getProductStockSummary } from '@/lib/inventory';
import type { Product } from '@/types/product';

/** One product on paper: photo, price and what is left in every size. Every word is escaped: products are typed by many people. */
export function buildProductSheetHtml(product: Product, origin: string): string {
  const e = escapeHtml;
  const stock = getProductStockSummary(product);
  const colours = [...new Set(product.variants.map((variant) => variant.color))];
  const fact = (label: string, value: string) => (value ? `<div><small>${e(label)}</small><b>${e(value)}</b></div>` : '');
  const list = (title: string, items: string[]) => (items.length ? `<h3>${e(title)}</h3><ul>${items.map((item) => `<li>${e(item)}</li>`).join('')}</ul>` : '');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><title>${e(product.name)}</title><style>
    *{box-sizing:border-box}body{margin:0;padding:20px;background:#f3f3f1;color:#161514;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
    .sheet{max-width:700px;margin:0 auto;padding:26px;border-radius:12px;background:#fff}.head{display:flex;align-items:center;gap:12px;margin-bottom:20px}.head img{height:30px;filter:brightness(0)}
    .top{display:flex;gap:22px}.top>img{width:210px;border-radius:10px;object-fit:cover}h1{margin:0;font-size:23px;line-height:1.2}.price{margin:4px 0 14px;font-size:20px;font-weight:700}
    .facts{display:grid;grid-template-columns:1fr 1fr;gap:10px}.facts small{display:block;color:#77726a}h3{margin:20px 0 6px;font-size:14px}ul{margin:0;padding-left:18px}
    table{width:100%;border-collapse:collapse}td{padding:8px 0;border-top:1px solid #e6e3dc;vertical-align:top}td:first-child{width:150px;font-weight:600}span{display:inline-block;margin:0 12px 2px 0}.out{color:#b91c2c}
    footer{margin-top:22px;color:#77726a;font-size:12px}@media print{body{padding:0;background:#fff}}</style></head><body><div class="sheet">
    <div class="head"><img src="${e(origin)}/assets/icons/redoxlogo.png" alt="REDOXDESIGNX"/></div>
    <div class="top"><img src="${e(product.image)}" alt=""/><div><h1>${e(product.name)}</h1><p class="price">GH₵${Number(product.price).toFixed(2)}</p><div class="facts">
      ${fact('Kind', product.category)}${fact('Material', product.material)}${fact('Fit', product.fit)}${fact('Stock', stock.isSoldOut ? 'Sold out' : stock.hasUnlimitedStock ? 'In stock' : `${stock.totalKnownStock} left`)}
      ${product.wholesale ? fact('Bulk price', `${product.wholesale.minQuantity}+ at GH₵${Number(product.wholesale.unitPrice).toFixed(2)}`) : ''}</div></div></div>
    ${product.description ? `<h3>About</h3><p>${e(product.description)}</p>` : ''}${list('Details', product.details)}${list('Care', product.care)}
    <h3>Colours and sizes</h3><table>${colours.map((colour) => `<tr><td>${e(colour)}</td><td>${product.variants.filter((variant) => variant.color === colour).map((variant) => {
      const out = variant.stockStatus === 'out_of_stock' || variant.inventory === 0;
      return `<span class="${out ? 'out' : ''}">${e(variant.size)}${out ? ' sold out' : variant.inventory == null ? '' : `: ${e(variant.inventory)}`}</span>`;
    }).join('')}</td></tr>`).join('')}</table>
    <footer>${e(formatAdminDateTime(new Date()))} · redoxdesignx.com</footer></div></body></html>`;
}
