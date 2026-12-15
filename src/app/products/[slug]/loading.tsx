'use client';

import { useParams } from 'next/navigation';
import { useState } from 'react';
import { ProductDetail } from '@/components/product/ProductDetail';
import { getRememberedProduct, markPreviewShown } from '@/lib/product-preview';
import styles from '@/components/product/ProductDetail.module.css';

/**
 * Shown the instant a product link is tapped, while the server renders the page.
 *
 * When the shopper came from a product card, the card's own copy of the product
 * is drawn right away, so the page opens with no wait; the server's copy then
 * replaces it with the latest stock. Otherwise a skeleton holds the layout.
 */
export default function ProductLoading() {
  const params = useParams<{ slug: string }>();
  const [product] = useState(() => {
    const remembered = getRememberedProduct(params?.slug);
    if (remembered) markPreviewShown(remembered);
    return remembered;
  });

  if (product) return <ProductDetail preview product={product} />;

  return (
    <section aria-busy="true" aria-label="Loading product" className={styles.pdp}>
      <div className={styles.galleryCol}>
        <div className={`skeleton ${styles.skeletonPhoto}`} />
      </div>
      <div className={styles.panel}>
        <div className={`skeleton ${styles.skeletonLine}`} style={{ width: '18%' }} />
        <div className={`skeleton ${styles.skeletonTitle}`} />
        <div className={`skeleton ${styles.skeletonLine}`} style={{ width: '25%', height: '1.75rem' }} />
        <div className={`skeleton ${styles.skeletonLine}`} />
        <div className={`skeleton ${styles.skeletonLine}`} style={{ width: '80%' }} />
        <div className={`skeleton ${styles.skeletonBlock}`} />
      </div>
    </section>
  );
}
