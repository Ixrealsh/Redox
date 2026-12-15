import pageStyles from '@/app/pages.module.css';
import gridStyles from './ShopGrid.module.css';

/** Placeholder product grid shown the moment the shop or search is opened. */
export function CatalogSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading products" className={pageStyles.storePage}>
      <section className={gridStyles.shop}>
        <div className={gridStyles.head}>
          <div className="skeleton" style={{ height: 40, width: 180, borderRadius: 6 }} />
        </div>
        <div className={gridStyles.grid}>
          {Array.from({ length: 8 }, (_, index) => (
            <div key={index}>
              <div className="skeleton" style={{ aspectRatio: '4 / 5', borderRadius: 8 }} />
              <div className="skeleton" style={{ height: 14, width: '65%', marginTop: 12, borderRadius: 4 }} />
              <div className="skeleton" style={{ height: 14, width: '35%', marginTop: 8, borderRadius: 4 }} />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
