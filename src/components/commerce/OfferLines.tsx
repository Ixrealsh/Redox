'use client';

import { TagIcon } from '@/components/ui/Icons';
import { isOn, type ShopOffer } from '@/lib/discounts';
import { productKind } from '@/lib/product-display';
import type { Product } from '@/types/product';
import { useShopOffers } from '@/lib/use-offers';
import styles from './OfferLines.module.css';

const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Accra', day: 'numeric', month: 'short' });

export const offerIsOn = (offer: ShopOffer, product: Product) => isOn(offer, { slug: product.slug, kind: productKind(product) });

/** One quiet line for each running discount: all of them, or only those on one product. */
export function OfferLines({ offers: given, product }: { /** From the server when it has them, so the page does not move. */ offers?: ShopOffer[]; product?: Product }) {
  const { offers } = useShopOffers();
  const shown = (given ?? offers).filter((offer) => !product || offerIsOn(offer, product)).slice(0, product ? 2 : 3);
  if (!shown.length) return null;
  return (
    <ul className={`${styles.lines} ${product ? styles.under : ''}`}>
      {shown.map((offer) => <li key={offer.id}><TagIcon size={16} /><span>{offer.words}{offer.newOnly && ', on your first order'}{offer.endsAt && <small> Until {day.format(new Date(offer.endsAt))}</small>}</span></li>)}
    </ul>
  );
}
