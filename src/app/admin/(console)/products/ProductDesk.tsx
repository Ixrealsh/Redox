'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';
import { PlusIcon, TrashIcon, XIcon } from '@/components/ui/Icons';
import { cedis, sameValue, type ActivityRow } from '@/lib/activity';
import type { AdminProduct } from '@/lib/admin-products-db';
import { BADGES, coverOf, fieldsOf, productProblem, type ColourFields, type ProductFields } from '@/lib/product-form';
import type { Product } from '@/types/product';
import { swatchBackground } from '@/lib/product-display';
import { getProductStockSummary } from '@/lib/inventory';
import { buildProductSheetHtml } from '@/lib/product-sheet';
import { ActivityList } from '../../_ui/ActivityList';
import { call } from '../../_ui/call';
import { PrintIcon } from '../../_ui/icons';
import { Block, cx, Facts, Field, Status, ui, when } from '../../_ui/kit';
import { POPUP_BLOCKED, printHtml } from '../../_ui/print';
import { Sheet, useAsk } from '../../_ui/Sheet';
import { toast } from '../../_ui/toast';
import { Photos } from './Photos';
import styles from './Product.module.css';

type May = { edit: boolean; publish: boolean; remove: boolean; add: boolean; show: boolean };
const SIZE_SETS = [['S to XXL', ['S', 'M', 'L', 'XL', 'XXL']], ['One size', ['One size']]] as const;

/** One product: photos and colours, the price, the sizes. New and old products use this same page. */
export function ProductDesk({ item, saved, kinds, may, history = [], sentBack }: { item?: AdminProduct; saved: ProductFields; kinds: string[]; may: May; history?: ActivityRow[]; sentBack?: { by: string; reason: string } | null }) {
  const router = useRouter();
  const { ask, sheet } = useAsk();
  const [fields, setFields] = useState(saved);
  /** What this page opened with. Kept through quiet refreshes, so the stock check knows what this person really changed. */
  const [base, setBase] = useState({ fields: saved, variants: item?.product.variants ?? [] });
  const [sending, setSending] = useState(0);
  const [busy, setBusy] = useState('');
  const [declining, setDeclining] = useState(false);
  const changed = !sameValue(fields, base.fields);
  // Nothing typed yet and the product moved on (a sale, someone else's edit): show the newest.
  if (!changed && item && !sameValue(saved, base.fields)) {
    setFields(saved);
    setBase({ fields: saved, variants: item.product.variants });
  }
  const set = (values: Partial<ProductFields>) => setFields((current) => ({ ...current, ...values }));
  const setColour = (index: number, values: Partial<ColourFields>) => set({ colours: fields.colours.map((colour, at) => (at === index ? { ...colour, ...values } : colour)) });
  const cover = coverOf(fields);
  const problem = sending ? 'Photos are still going up' : productProblem(fields);
  const knownKinds = useMemo(() => {
    const seen = new Map<string, { label: string; count: number }>();
    for (const kind of kinds) {
      const label = kind.trim();
      const entry = seen.get(label.toLowerCase());
      if (entry) entry.count += 1; else if (label) seen.set(label.toLowerCase(), { label, count: 1 });
    }
    return [...seen.values()].sort((a, b) => b.count - a.count).map((entry) => entry.label);
  }, [kinds]);
  const url = item ? `/api/admin/products/${encodeURIComponent(item.product.id)}` : '/api/admin/products';

  const run = async (name: string, work: () => Promise<void>) => {
    if (busy) return;
    setBusy(name);
    try { await work(); } catch (error) { toast.bad(error); } finally { setBusy(''); }
  };
  const save = () => run('save', async () => {
    if (!item) {
      const made = await call<{ id: string; waiting: boolean }>(url, 'POST', fields);
      toast.ok(made.waiting ? 'Saved. It goes in the shop once it is approved.' : 'It is in the shop');
      router.push(`/admin/products/${made.id}`);
      return;
    }
    const { product } = await call<{ product: Product }>(url, 'PATCH', { fields, opened: base.variants.map(({ color, size, inventory, stockStatus }) => ({ color, size, inventory: inventory ?? null, stockStatus })) });
    // What the shop holds now, sales included, is the new starting point.
    const now = fieldsOf(product);
    setFields(now);
    setBase({ fields: now, variants: product.variants });
    toast.ok(item.approval === 'declined' ? 'Saved, and sent for approval again' : 'Saved');
    router.refresh();
  });
  const act = (action: string, extra: Record<string, unknown> = {}) => run(action, async () => {
    const { message } = await call(url, 'POST', { action, ...extra });
    toast.ok(message ?? 'Done');
    router.refresh();
  });
  const askRemove = () => ask({
    title: `Remove ${item!.product.name.trim()}?`, body: <p>It leaves the shop at once. Old orders keep it. You can bring it back for 30 days.</p>, yes: 'Remove it', no: 'Keep it', danger: true,
    run: async () => {
      try {
        const { activityId } = await call<{ activityId: string }>(url, 'DELETE');
        router.push('/admin/products');
        toast.ok('Removed', may.remove && item!.approval === 'ok' ? { label: 'Undo', run: () => void call(`/api/admin/activity/${activityId}`).then(() => { toast.ok('It is back'); router.refresh(); }, toast.bad) } : undefined);
      } catch (error) { toast.bad(error); }
    }
  });

  const approval = item?.approval ?? 'ok';
  const hidden = item?.product.visibility === 'hidden';
  const stock = item ? getProductStockSummary(item.product) : null;

  const review = item && approval !== 'ok' && may.publish;

  return (
    <>
      {review && (
        <section aria-label="Waiting for your OK" className={cx(ui.block, styles.review)}>
          <div>
            <h2>{approval === 'waiting' ? `${item.createdBy ?? 'Someone'} added this. Is it good?` : 'Sent back, waiting for a fix'}</h2>
            <p className={ui.blockHint}>{cedis(fields.price)} · {fields.colours.map((colour) => `${colour.name}: ${colour.sizes.map((size) => size.size).join(', ')}`).join(' · ')}</p>
          </div>
          <ul className={styles.strip}>{fields.colours.flatMap((colour) => colour.photos).slice(0, 12).map((photo) => <li className={styles.shot} key={photo}><Image alt="" fill sizes="110px" src={photo} /></li>)}</ul>
          <div className={ui.buttons}>
            <button className={cx(ui.btn, ui.main)} disabled={Boolean(busy) || changed} onClick={() => act('approve')} type="button">{busy === 'approve' ? 'One moment…' : 'Approve and show it'}</button>
            {approval === 'waiting' && <button className={cx(ui.btn, ui.quiet)} disabled={Boolean(busy)} onClick={() => setDeclining(true)} type="button">Send it back</button>}
          </div>
        </section>
      )}
      <div className={ui.two} data-unsaved={changed ? '' : undefined}>
        <fieldset className={ui.stack} disabled={!may.edit || busy === 'save'}>
          {approval === 'declined' && !review && <p className={cx(ui.note, ui.noteBad)}><span><b>{sentBack?.by ?? 'The team'} sent this back.</b> {sentBack?.reason || 'Check it again, then save.'}</span></p>}

          <Block title="The product">
            <div className={ui.form}>
              <Field id="name" label="Name"><input className={ui.input} id="name" maxLength={120} onChange={(event) => set({ name: event.target.value })} placeholder="230 GSM Plain T-Shirt" value={fields.name} /></Field>
              <Field id="price" label="Price (GH₵)"><MoneyInput id="price" onChange={(price) => set({ price })} value={fields.price} /></Field>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="kind">Kind</label>
                <input className={ui.input} id="kind" maxLength={80} onChange={(event) => set({ category: event.target.value })} placeholder="T-shirts, Caps, Hoodies…" value={fields.category} />
                <div className={cx(ui.rail, styles.kinds)}>{knownKinds.filter((kind) => kind.toLowerCase() !== fields.category.trim().toLowerCase()).slice(0, 10).map((kind) => <button className={cx(ui.chip, styles.smallChip)} key={kind} onClick={() => set({ category: kind })} type="button">{kind}</button>)}</div>
              </div>
              <Field id="about" label="About it (if you want)"><textarea className={ui.input} id="about" maxLength={4000} onChange={(event) => set({ description: event.target.value })} placeholder="Heavy cotton, roomy fit, good for printing." rows={3} value={fields.description} /></Field>
            </div>
          </Block>

          {fields.colours.map((colour, index) => (
            <Block
              tour={index === 0 ? 'colour' : undefined}
              action={fields.colours.length > 1 && may.edit && <button aria-label={`Take ${colour.name || 'this colour'} off`} className={ui.icon} onClick={() => set({ colours: fields.colours.filter((_, at) => at !== index) })} style={{ margin: '-10px -8px -10px 0' }} type="button"><TrashIcon size={19} /></button>}
              key={index}
              title={colour.name || `Colour ${index + 1}`}
            >
              <div className={ui.form}>
                <div className={ui.field}>
                  <label className={ui.label} htmlFor={`colour-${index}`}>Colour</label>
                  <div className={styles.colour}>
                    <input className={ui.input} id={`colour-${index}`} maxLength={60} onChange={(event) => setColour(index, { name: event.target.value })} placeholder="Black, Sea blue, Black/White…" value={colour.name} />
                    <label className={styles.dot} style={{ background: swatchBackground(colour.name, colour.hex ?? undefined) }} title="Change the dot customers see"><input aria-label="Colour of the dot" onChange={(event) => setColour(index, { hex: event.target.value })} type="color" value={colour.hex ?? '#888888'} /></label>
                  </div>
                </div>
                <div className={ui.field}>
                  <p className={ui.label}>Photos</p>
                  <Photos cover={cover} onBusy={(by) => setSending((count) => count + by)} onChange={(photos) => setFields((current) => ({ ...current, colours: current.colours.map((entry, at) => (at === index ? { ...entry, photos: photos(entry.photos) } : entry)) }))} onCover={(photo) => set({ cover: photo })} photos={colour.photos} />
                </div>
                <Sizes colour={colour} onChange={(sizes) => setColour(index, { sizes })} tour={index === 0} />
              </div>
            </Block>
          ))}
          {may.edit && <button className={cx(ui.btn, ui.quiet)} data-tour="add-colour" onClick={() => set({ colours: [...fields.colours, { name: '', hex: null, photos: [], sizes: (fields.colours.at(-1)?.sizes ?? []).map(({ size }) => ({ size, stock: null })) }] })} type="button"><PlusIcon size={16} />Add another colour</button>}

          <details className={ui.block}>
            <summary className={styles.summary}>More: bulk price, badge, material</summary>
            <div className={cx(ui.form, ui.mt)}>
              <div>
                <button aria-checked={Boolean(fields.wholesale)} className={ui.switchRow} onClick={() => set({ wholesale: fields.wholesale ? null : { minQuantity: 5, unitPrice: Math.max(1, Math.round(fields.price * 0.9)) } })} role="switch" type="button"><span className={ui.switchText}><b>Bulk price</b><small>Buy many, pay less for each</small></span><span aria-hidden="true" className={ui.switch} /></button>
                {fields.wholesale && (
                  <div className={ui.pair}>
                    <Field id="bulk-from" label="From how many?"><input className={ui.input} id="bulk-from" inputMode="numeric" onChange={(event) => set({ wholesale: { ...fields.wholesale!, minQuantity: Number(event.target.value.replace(/\D/g, '')) || 0 } })} value={fields.wholesale.minQuantity || ''} /></Field>
                    <Field help={fields.price > fields.wholesale.unitPrice && fields.wholesale.unitPrice > 0 ? `Customers see: buy ${fields.wholesale.minQuantity}+ and pay GH₵${fields.wholesale.unitPrice} each` : undefined} id="bulk-price" label="Each costs (GH₵)"><MoneyInput id="bulk-price" onChange={(unitPrice) => set({ wholesale: { ...fields.wholesale!, unitPrice } })} value={fields.wholesale.unitPrice} /></Field>
                  </div>
                )}
              </div>
              <div className={ui.field}><p className={ui.label}>Badge on the photo</p><div className={ui.chips}>{[null, ...BADGES].map((badge) => <button aria-pressed={fields.badge === badge} className={cx(ui.chip, fields.badge === badge && ui.chipOn)} key={badge ?? 'none'} onClick={() => set({ badge })} type="button">{badge ? badge.charAt(0) + badge.slice(1).toLowerCase() : 'None'}</button>)}</div></div>
              <div className={ui.pair}>
                <Field id="material" label="Material"><input className={ui.input} id="material" maxLength={200} onChange={(event) => set({ material: event.target.value })} value={fields.material} /></Field>
                <Field id="fit" label="Fit"><input className={ui.input} id="fit" maxLength={200} onChange={(event) => set({ fit: event.target.value })} value={fields.fit} /></Field>
              </div>
              <Field help="One on each line." id="details" label="Details"><textarea className={ui.input} id="details" onChange={(event) => set({ details: event.target.value.split('\n') })} rows={3} value={fields.details.join('\n')} /></Field>
              <Field help="One on each line." id="care" label="How to wash it"><textarea className={ui.input} id="care" onChange={(event) => set({ care: event.target.value.split('\n') })} rows={3} value={fields.care.join('\n')} /></Field>
            </div>
          </details>
        </fieldset>

        <div className={ui.stack}>
          {item ? (
            <>
              <Block action={<Status {...(approval === 'waiting' ? { label: 'To approve', tone: 'todo' as const } : approval === 'declined' ? { label: 'Sent back', tone: 'bad' as const } : hidden ? { label: 'Hidden', tone: 'off' as const } : { label: 'Showing', tone: 'good' as const })} />} title="In the shop" tour="showing">
                <div className={ui.grid1}>
                  {approval === 'waiting' && !may.publish && <p style={{ color: 'var(--ink-2)' }}>It waits for an OK. You can still change it.</p>}
                  {approval === 'ok' && may.show && (hidden
                    ? <button className={cx(ui.btn, ui.main)} disabled={Boolean(busy)} onClick={() => act('show')} type="button">Show in the shop</button>
                    : <button className={cx(ui.btn, ui.quiet)} disabled={Boolean(busy)} onClick={() => act('hide')} type="button">Hide from the shop</button>)}
                  <a className={cx(ui.btn, ui.quiet)} href={`/products/${encodeURIComponent(item.product.slug)}`} rel="noopener" target="_blank">See it{hidden ? ' (only the team can)' : ''}</a>
                </div>
              </Block>
              <Block title="About this one">
                <Facts rows={[
                  ['Added by', item.createdBy ?? 'Not recorded'], ['Added', when(item.createdAt)], ['Last changed', item.updatedAt ? `${when(item.updatedAt)}${item.updatedBy ? `, ${item.updatedBy}` : ''}` : null],
                  ['Left', stock!.isSoldOut ? 'Sold out' : stock!.hasUnlimitedStock ? 'Not counted' : `${stock!.totalKnownStock} pieces`]
                ]} />
                <div className={cx(ui.grid1, ui.mt)}>
                  {may.add && <Link className={cx(ui.btn, ui.quiet)} href={`/admin/products/new?like=${encodeURIComponent(item.product.id)}`}>Add another like this</Link>}
                  <button className={cx(ui.btn, ui.quiet)} onClick={() => { if (!printHtml(buildProductSheetHtml(item.product, window.location.origin))) toast.bad(POPUP_BLOCKED); }} type="button"><PrintIcon />Print product sheet</button>
                  {may.remove && <button className={cx(ui.btn, ui.quiet, ui.risky)} disabled={Boolean(busy)} onClick={askRemove} type="button">Remove product</button>}
                </div>
              </Block>
              <Block title="Who did what"><ActivityList empty="Nothing written down for this product yet." here rows={history} undo={may.show} /></Block>
            </>
          ) : (
            <Block hint={may.publish ? 'It shows in the shop as soon as you save.' : 'After you save, it waits for an OK before customers see it.'} title="Ready?" tour="ready">
              <button className={cx(ui.btn, ui.main, ui.wide)} disabled={Boolean(problem) || Boolean(busy)} onClick={save} type="button">{busy === 'save' ? 'Saving…' : problem ?? 'Save product'}</button>
            </Block>
          )}
        </div>
      </div>

      {item && may.edit && (changed || sending > 0) && (
        <div aria-label="Not saved yet" className={ui.saveBar} role="region">
          <div>
            <p>{problem ?? 'Not saved yet'}</p>
            <button className={cx(ui.btn, ui.quiet, ui.small)} disabled={Boolean(busy)} onClick={() => setFields(base.fields)} type="button">Undo</button>
            <button className={cx(ui.btn, ui.main, ui.small)} disabled={Boolean(problem) || Boolean(busy)} onClick={save} type="button">{busy === 'save' ? 'Saving…' : 'Save'}</button>
          </div>
        </div>
      )}
      {declining && <DeclineSheet name={item!.createdBy ?? 'They'} onClose={() => setDeclining(false)} onSend={(reason) => act('decline', { reason }).then(() => setDeclining(false))} />}
      {sheet}
    </>
  );
}

function MoneyInput({ id, value, onChange }: { id: string; value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(value ? String(value) : '');
  // The number can change from outside (Undo, a refresh); what is being typed ("12.") must not.
  if ((Number(text) || 0) !== value) setText(value ? String(value) : '');
  return <input className={ui.input} id={id} inputMode="decimal" onChange={(event) => { const next = event.target.value.replace(/[^\d.]/g, ''); setText(next); onChange(Number(next) || 0); }} placeholder="0" value={text} />;
}

/** Every size with how many are left. Empty means "we have it, we don't count it". */
function Sizes({ colour, onChange, tour }: { colour: ColourFields; onChange: (sizes: ColourFields['sizes']) => void; tour: boolean }) {
  const box = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState('');
  const { sizes } = colour;
  const add = () => {
    const names = adding.split(/[,\s]+/).map((name) => name.trim()).filter((name) => name && !sizes.some((entry) => entry.size.toLowerCase() === name.toLowerCase()));
    if (names.length) onChange([...sizes, ...names.map((size) => ({ size, stock: null }))]);
    setAdding('');
    box.current?.focus();
  };
  const put = (index: number, stock: number | null) => onChange(sizes.map((entry, at) => (at === index ? { ...entry, stock } : entry)));
  return (
    <div className={ui.field} data-tour={tour ? 'sizes' : undefined}>
      <p className={ui.label}>Sizes and how many are left</p>
      {!sizes.length && <div className={ui.chips}>{SIZE_SETS.map(([label, set]) => <button className={ui.chip} key={label} onClick={() => onChange(set.map((size) => ({ size, stock: null })))} type="button">{label}</button>)}</div>}
      <ul className={styles.sizes}>
        {sizes.map((entry, index) => (
          <li key={entry.size}>
            <b>{entry.size}</b>
            <input aria-label={`How many ${entry.size}`} className={cx(ui.input, entry.stock === 0 && styles.out)} inputMode="numeric" onChange={(event) => { const digits = event.target.value.replace(/\D/g, '').slice(0, 6); put(index, digits === '' ? null : Number(digits)); }} placeholder="In stock" value={entry.stock ?? ''} />
            <button aria-label={`Take size ${entry.size} off`} onClick={() => onChange(sizes.filter((_, at) => at !== index))} type="button"><XIcon size={15} /></button>
          </li>
        ))}
      </ul>
      <p className={ui.help}>Leave it empty if you don’t count them. 0 means sold out.</p>
      <div className={styles.addSize}>
        <input aria-label="Another size" className={ui.input} maxLength={30} onChange={(event) => setAdding(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); add(); } }} placeholder="Another size" ref={box} value={adding} />
        <button className={cx(ui.btn, ui.quiet)} disabled={!adding.trim()} onClick={add} type="button">Add</button>
      </div>
    </div>
  );
}

function DeclineSheet({ name, onSend, onClose }: { name: string; onSend: (reason: string) => Promise<void>; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Sheet footer={<button className={cx(ui.btn, ui.main)} disabled={busy || !reason.trim()} onClick={() => { setBusy(true); void onSend(reason).finally(() => setBusy(false)); }} type="button">{busy ? 'Sending…' : 'Send it back'}</button>} onClose={onClose} title="What should change?">
      <Field help={`${name} sees this and can fix it.`} id="reason" label="Tell them"><textarea className={ui.input} id="reason" maxLength={300} onChange={(event) => setReason(event.target.value)} placeholder="The photos are dark. Please take them again." value={reason} /></Field>
    </Sheet>
  );
}
