'use client';

import Image from 'next/image';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Product } from '@/types/product';
import { getProductStockSummary, isProductVisible } from '@/lib/inventory';
import {
  canLeadHomepage,
  MAX_HERO_PRODUCTS,
  resolveHero,
  sameHeroPicks,
  stockedColors,
  type HeroPick
} from '@/lib/hero-product';
import { colorImage, colorsWithPhotos, coverImage, displayColorName, displayProductName } from '@/lib/product-display';
import { moveItem } from '@/lib/product-order';
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, XIcon } from '@/components/ui/Icons';
import styles from './HomepagePicturePanel.module.css';

interface HomepagePicturePanelProps {
  /** The catalogue in its current shop order, hidden products included. */
  products: Product[];
  /** What the homepage uses now. Empty means the site chooses. */
  picks: HeroPick[];
  saving: boolean;
  onCancel: () => void;
  onSave: (picks: HeroPick[]) => void;
}

/** The colours a product shows until someone changes them: everything with a photo that can be bought. */
function usualColors(product: Product): string[] {
  const stocked = stockedColors(product);
  return stocked.length > 0 ? stocked : colorsWithPhotos(product);
}

/**
 * Choose the big picture at the top of the homepage. Tap a product to put it
 * there, tap again to take it out. The strip at the top is worked out by the
 * same code the homepage runs, so it is exactly what customers get. Nothing
 * changes on the site until Save.
 */
export function HomepagePicturePanel({ products, picks, saving, onCancel, onSave }: HomepagePicturePanelProps) {
  const choosable = useMemo(() => products.filter((product) => isProductVisible(product) && canLeadHomepage(product)), [products]);
  const byId = useMemo(() => new Map(choosable.map((product) => [product.id, product])), [choosable]);
  const [draft, setDraft] = useState<HeroPick[]>(picks);
  const [announcement, setAnnouncement] = useState('');
  const chosenRef = useRef<HTMLOListElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  // The admin page is long and this opens from a link or a tag far from here, so come to it.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      titleRef.current?.focus({ preventScroll: true });
      titleRef.current?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  // A product hidden or deleted since it was chosen is already off the homepage, so it leaves the list too.
  const chosen = useMemo(() => draft.filter((pick) => byId.has(pick.productId)), [draft, byId]);
  const hero = useMemo(() => resolveHero(choosable, chosen), [choosable, chosen]);
  const changed = !sameHeroPicks(chosen, picks);
  const full = chosen.length >= MAX_HERO_PRODUCTS;

  const toggleProduct = (product: Product) => {
    const name = displayProductName(product.name);
    if (chosen.some((pick) => pick.productId === product.id)) {
      setDraft(chosen.filter((pick) => pick.productId !== product.id));
      setAnnouncement(`${name} taken off the homepage picture.`);
      return;
    }
    if (full) return;
    setDraft([...chosen, { productId: product.id, colors: [] }]);
    setAnnouncement(`${name} added to the homepage picture.`);
  };

  const move = (from: number, to: number) => {
    if (to < 0 || to >= chosen.length) return;
    const id = chosen[from].productId;
    setDraft(moveItem(chosen, from, to));
    setAnnouncement(`Now number ${to + 1} of ${chosen.length}.`);
    // Keep the keyboard on the same product; the arrow just used may now be switched off.
    requestAnimationFrame(() => {
      const buttons = chosenRef.current?.querySelectorAll<HTMLButtonElement>(`[data-row="${CSS.escape(id)}"] [data-move]`);
      const used = Array.from(buttons ?? []).find((button) => button.dataset.move === (to < from ? 'up' : 'down'));
      (used && !used.disabled ? used : Array.from(buttons ?? []).find((button) => !button.disabled))?.focus();
    });
  };

  const shownColors = (product: Product, pick: HeroPick) => {
    const ticked = colorsWithPhotos(product).filter((color) => pick.colors.includes(color));
    return ticked.length > 0 ? ticked : usualColors(product);
  };

  const setColors = (product: Product, colors: string[]) => {
    const usual = usualColors(product);
    const isUsual = colors.length === usual.length && usual.every((color) => colors.includes(color));
    // Back to the usual set is stored as "all", so a colour added later joins in by itself.
    setDraft(chosen.map((pick) => (pick.productId === product.id ? { ...pick, colors: isUsual ? [] : colors } : pick)));
  };

  const cancel = () => {
    if (changed && !window.confirm('Leave without saving your new homepage picture?')) return;
    onCancel();
  };

  return (
    <section aria-labelledby="homepage-picture-title" className={styles.panel}>
      <header className={styles.head}>
        <h3 className={styles.title} id="homepage-picture-title" ref={titleRef} tabIndex={-1}>Homepage picture</h3>
        <p className={styles.hint}>The big picture at the top of your homepage. Tap the products you want there, then Save.</p>
      </header>

      <div className={styles.block}>
        <h4 className={styles.label}>
          Customers will see
          {hero.automatic && <span className={styles.auto}>Automatic</span>}
        </h4>
        {hero.slides.length > 0 ? (
          <ul className={styles.strip}>
            {hero.slides.map((slide) => (
              <li className={styles.slide} key={`${slide.product.id}:${slide.color}`}>
                <span className={styles.slidePhoto}>
                  <Image alt="" fill sizes="96px" src={slide.image} />
                </span>
                <span className={styles.slideName}>{displayProductName(slide.product.name)}</span>
                {slide.color && <span className={styles.slideColor}>{displayColorName(slide.color)}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.note}>No picture yet. Add a product with a photo first.</p>
        )}
        {hero.automatic && hero.products[0] && (
          <p className={styles.note}>
            You have not chosen, so the site picked {displayProductName(hero.products[0].name)} for you.
          </p>
        )}
      </div>

      {chosen.length > 0 && (
        <div className={styles.block}>
          <h4 className={styles.label}>Your choice{chosen.length > 1 ? ', in order' : ''}</h4>
          <ol className={styles.chosen} ref={chosenRef}>
            {chosen.map((pick, index) => {
              const product = byId.get(pick.productId)!;
              const name = displayProductName(product.name);
              const colors = colorsWithPhotos(product);
              const shown = shownColors(product, pick);
              const placed = hero.slides.filter((slide) => slide.product.id === product.id).length;
              const soldOut = getProductStockSummary(product).isSoldOut;
              return (
                <li className={styles.row} data-row={product.id} key={product.id}>
                  <div className={styles.rowTop}>
                    <span aria-hidden="true" className={styles.position}>{index + 1}</span>
                    <span className={styles.name}>
                      {name}
                      {soldOut && <em>Sold out: customers will see “Sold out” instead of the price</em>}
                    </span>
                    <span className={styles.controls}>
                      {chosen.length > 1 && (
                        <>
                          <button aria-label={`Show ${name} earlier`} className={styles.control} data-move="up" disabled={saving || index === 0} onClick={() => move(index, index - 1)} type="button">
                            <ArrowUpIcon size={16} />
                          </button>
                          <button aria-label={`Show ${name} later`} className={styles.control} data-move="down" disabled={saving || index === chosen.length - 1} onClick={() => move(index, index + 1)} type="button">
                            <ArrowDownIcon size={16} />
                          </button>
                        </>
                      )}
                      <button aria-label={`Take ${name} off the homepage`} className={styles.control} disabled={saving} onClick={() => toggleProduct(product)} type="button">
                        <XIcon size={16} />
                      </button>
                    </span>
                  </div>

                  {colors.length > 1 && (
                    <div className={styles.colorsWrap}>
                      <div className={styles.colorsHead}>
                        <span>Colours to show: {shown.length} of {colors.length}</span>
                        {shown.length > 1 && (
                          <button disabled={saving} onClick={() => setColors(product, [shown[0]])} type="button">Just one</button>
                        )}
                        {shown.length < colors.length && (
                          <button disabled={saving} onClick={() => setColors(product, colors)} type="button">All colours</button>
                        )}
                      </div>
                      <div className={styles.colors}>
                        {colors.map((color) => {
                          const on = shown.includes(color);
                          const only = on && shown.length === 1;
                          return (
                            <button
                              aria-pressed={on}
                              className={`${styles.color} ${on ? styles.colorOn : ''}`}
                              disabled={saving}
                              key={color}
                              onClick={() => {
                                if (only) return;
                                setColors(product, on ? shown.filter((item) => item !== color) : colors.filter((item) => item === color || shown.includes(item)));
                              }}
                              title={only ? 'At least one colour has to show' : undefined}
                              type="button"
                            >
                              <span className={styles.colorPhoto}>
                                <Image alt="" fill sizes="56px" src={colorImage(product, color)} />
                                {on && <span className={styles.tick}><CheckIcon size={11} /></span>}
                              </span>
                              <span>{displayColorName(color)}</span>
                            </button>
                          );
                        })}
                      </div>
                      {placed < shown.length && (
                        <p className={styles.note}>The first {placed} show, to leave room for your other products.</p>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}

      <div className={styles.block}>
        <h4 className={styles.label}>Your products</h4>
        {full && <p className={styles.note}>That is the most you can have ({MAX_HERO_PRODUCTS}). Take one off to add another.</p>}
        <div className={styles.grid}>
          {choosable.map((product) => {
            const position = chosen.findIndex((pick) => pick.productId === product.id);
            const on = position > -1;
            return (
              <button
                aria-pressed={on}
                className={`${styles.card} ${on ? styles.cardOn : ''}`}
                disabled={saving || (full && !on)}
                key={product.id}
                onClick={() => toggleProduct(product)}
                type="button"
              >
                <span className={styles.cardPhoto}>
                  <Image alt="" fill sizes="(min-width: 700px) 150px, 30vw" src={coverImage(product) || colorImage(product, colorsWithPhotos(product)[0])} />
                  {on && <span className={styles.cardNumber}>{position + 1}</span>}
                </span>
                <span className={styles.cardName}>{displayProductName(product.name)}</span>
                {getProductStockSummary(product).isSoldOut && <span className={styles.soldOut}>Sold out</span>}
              </button>
            );
          })}
        </div>
        {choosable.length < products.length && (
          <p className={styles.note}>Products that are hidden or have no photo are not listed.</p>
        )}
      </div>

      <div className={styles.bar}>
        {chosen.length > 0 && (
          <button className={styles.reset} disabled={saving} onClick={() => { setDraft([]); setAnnouncement('The site will choose the homepage picture.'); }} type="button">
            Let the site choose
          </button>
        )}
        <button className={styles.cancel} disabled={saving} onClick={cancel} type="button">Cancel</button>
        <button className={styles.save} disabled={!changed || saving} onClick={() => onSave(chosen)} type="button">
          {saving ? 'Saving…' : changed ? 'Save homepage' : 'No changes'}
        </button>
      </div>

      <p aria-live="polite" className="srOnly">{announcement}</p>
    </section>
  );
}
