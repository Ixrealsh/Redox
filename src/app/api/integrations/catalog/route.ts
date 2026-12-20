import { timingSafeEqual } from 'node:crypto';
import { getVisibleDbProducts } from '@/lib/catalog-db';
import { isDbConfigured } from '@/lib/db';
import { isVariantInStock } from '@/lib/inventory';
import { resolveSiteUrl } from '@/lib/site-url';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const secret = process.env.STORE_INTEGRATION_SECRET;
  const respond = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  if (!secret || secret.length < 32) return respond({ error: 'Integration unavailable' }, 503);
  const actual = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from(`Bearer ${secret}`);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return respond({ error: 'Unauthorized' }, 401);
  if (!isDbConfigured) return respond({ error: 'Live inventory unavailable' }, 503);
  const params = new URL(request.url).searchParams;
  const query = params.get('query') || '';
  // The shelf feeds the bot's overview of every product; it never reads the long texts.
  const shelf = params.get('shelf') === '1';
  const limit = shelf ? 40 : 10;
  const offset = Number(params.get('offset') || 0);
  if (query.length > 150 || !Number.isInteger(offset) || offset < 0 || offset > 10000) return respond({ error: 'Invalid search' }, 400);
  try {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const catalogue = (await getVisibleDbProducts()).filter(p => p.visibility !== 'hidden');
    const matches = terms.length ? catalogue.map((product, index) => ({ product, index, score: terms.reduce((score, term) => score + (`${product.name} ${product.category} ${product.description} ${product.colors.join(' ')} ${product.variants.map(v => v.size).join(' ')}`.toLowerCase().includes(term) ? 1 : 0), 0) })).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index).map(item => item.product) : catalogue;
    const products = matches;
    return respond({ total: products.length, nextOffset: offset + limit < products.length ? offset + limit : null, checkedAt: new Date().toISOString(), products: products.slice(offset, offset + limit).map(p => ({
      slug: p.slug, name: p.name, url: `${resolveSiteUrl()}/products/${encodeURIComponent(p.slug)}`, price: p.price, currency: 'GHS', wholesale: p.wholesale, ...(shelf ? {} : { description: p.description, care: p.care }), material: p.material, fit: p.fit, badge: p.badge,
      variants: p.variants.map(v => ({ size: v.size, color: v.color, available: isVariantInStock(v), quantity: v.inventory ?? null })),
    })) });
  } catch { return respond({ error: 'Live inventory unavailable' }, 503); }
}
