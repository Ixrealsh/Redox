import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { isDbConfigured } from '@/lib/db';
import { getVisibleDbProducts } from '@/lib/catalog-db';
import { requireStaff } from '@/lib/admin-auth';
import { recordActivity } from '@/lib/activity-db';
import { canLeadHomepage, MAX_HERO_PRODUCTS, parseHeroPicks } from '@/lib/hero-product';
import { getHeroPicks, saveHeroPicks } from '@/lib/homepage-settings-db';

export const dynamic = 'force-dynamic';

export async function GET() {
  const auth = await requireStaff('shop_look');
  if ('response' in auth) return auth.response;

  try {
    return NextResponse.json({ hero: await getHeroPicks() }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('API homepage GET error:', error);
    return NextResponse.json({ error: 'Could not read the homepage picture.' }, { status: 500 });
  }
}

/**
 * Saves which products show in the big homepage picture.
 *
 * Body: `{ hero: [{ productId, colors: string[] }] }`, first one shows first.
 * No colours means all of them; an empty list lets the site choose.
 */
export async function PUT(request: Request) {
  const auth = await requireStaff('shop_look');
  if ('response' in auth) return auth.response;

  if (!isDbConfigured) {
    return NextResponse.json(
      { error: 'Database is not configured yet. Set DATABASE_URL in your .env file.' },
      { status: 400 }
    );
  }

  const body = await request.json().catch(() => null);
  const picks = parseHeroPicks(body?.hero);
  if (!picks) {
    return NextResponse.json(
      { error: `Choose up to ${MAX_HERO_PRODUCTS} products for the homepage, each one once.` },
      { status: 400 }
    );
  }

  try {
    if (picks.length > 0) {
      const showable = new Set((await getVisibleDbProducts()).filter(canLeadHomepage).map((product) => product.id));
      if (picks.some((pick) => !showable.has(pick.productId))) {
        return NextResponse.json(
          { error: 'One of those products is hidden, deleted or has no photo. Refresh the page and choose again.' },
          { status: 409 }
        );
      }
    }

    const hero = await saveHeroPicks(picks);
    await recordActivity(auth.staff, { action: 'homepage_picture', kind: 'setup' });
    revalidatePath('/');
    return NextResponse.json({ success: true, message: 'Homepage picture saved.', hero });
  } catch (error) {
    console.error('API homepage PUT error:', error);
    return NextResponse.json({ error: 'Could not save the homepage picture. Please try again.' }, { status: 500 });
  }
}
