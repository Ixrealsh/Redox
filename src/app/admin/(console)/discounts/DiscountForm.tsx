'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { CheckIcon, PlusIcon, SearchIcon, TrashIcon, TruckIcon } from '@/components/ui/Icons';
import { applyRule, cleanCode, discountLabel, discountProblem, discountWarnings, discountWords, isOn, kindWords, MAX_STEPS, money, type DiscountFields, type DiscountGive, type DiscountRule } from '@/lib/discounts';
import type { PastCheck } from '@/lib/discounts-db';
import { KIND_LABELS, type ProductKind } from '@/lib/product-display';
import { call } from '../../_ui/call';
import { GiftIcon, PercentIcon } from '../../_ui/icons';
import { Block, cx, Field, Thumb, ui, until, when } from '../../_ui/kit';
import { Sheet } from '../../_ui/Sheet';
import { toast } from '../../_ui/toast';
import type { PickProduct } from './shop-parts';
import styles from './Discounts.module.css';

const KINDS: Array<[give: DiscountGive, label: string, icon: typeof GiftIcon | typeof TruckIcon | null]> = [['percent', 'Percent off', PercentIcon], ['amount', 'Cedis off', null], ['gift', 'Free pieces', GiftIcon], ['delivery', 'Free delivery', TruckIcon]];

type Need = 'nothing' | 'spend' | 'pieces';
/** What is typed, as it is typed. It becomes a discount only when it is read. */
interface Draft {
  name: string; named: boolean; give: DiscountGive; need: Need; steps: Array<{ min: string; value: string }>; buy: string; free: string;
  on: DiscountRule['on']; types: ProductKind[]; products: string[]; most: string; wholesaleToo: boolean;
  withCode: boolean; code: string; starts: string; ends: string; uses: string; once: boolean; newOnly: boolean;
}

const text = (value: number | null | undefined) => (value ? String(value) : '');
const number = (value: string) => (value.trim() ? Number(value) : 0);
/** Ghana keeps UTC all year, so what the clock on the wall says is what is saved. */
const local = (iso: string | null) => (iso ? iso.slice(0, 16) : '');
const iso = (value: string) => (value ? `${value}:00.000Z` : null);
const digits = (value: string) => value.replace(/\D/g, '').slice(0, 7);
const cash = (value: string) => value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 9);

const toDraft = ({ name, rule, code, startsAt, endsAt, maxUses, once, newOnly }: DiscountFields): Draft => ({
  name, named: Boolean(name), give: rule.give, need: !rule.steps.some((step) => step.min > 0) ? 'nothing' : rule.by, steps: rule.steps.length ? rule.steps.map((step) => ({ min: text(step.min), value: text(step.value) })) : [{ min: '', value: '10' }],
  buy: text(rule.buy), free: text(rule.free), on: rule.on, types: rule.types, products: rule.products, most: text(rule.most), wholesaleToo: rule.wholesaleToo,
  withCode: code !== null, code: code ?? '', starts: local(startsAt), ends: local(endsAt), uses: text(maxUses), once, newOnly
});

function toFields(draft: Draft): DiscountFields {
  const rule: DiscountRule = {
    give: draft.give, by: draft.need === 'pieces' ? 'pieces' : 'spend',
    steps: draft.give === 'gift' ? [] : (draft.need === 'nothing' ? draft.steps.slice(0, 1) : draft.steps).map((step) => ({ min: draft.need === 'nothing' ? 0 : number(step.min), value: number(step.value) })),
    buy: number(draft.buy), free: number(draft.free), on: draft.on, types: draft.on === 'types' ? draft.types : [], products: draft.on === 'products' ? draft.products : [],
    most: draft.most.trim() && (draft.give === 'percent' || draft.give === 'gift') ? number(draft.most) : null, wholesaleToo: draft.wholesaleToo
  };
  return { name: (draft.named ? draft.name : discountLabel(rule)).trim(), rule, code: draft.withCode ? cleanCode(draft.code) : null, startsAt: iso(draft.starts), endsAt: iso(draft.ends), maxUses: draft.uses.trim() ? number(draft.uses) : null, once: draft.once, newOnly: draft.newOnly };
}

const endOf = (from: string, days: number | 'month') => {
  const day = from ? new Date(`${from}:00.000Z`) : new Date();
  if (days === 'month') day.setUTCMonth(day.getUTCMonth() + 1, 0);
  else day.setUTCDate(day.getUTCDate() + days);
  return `${day.toISOString().slice(0, 10)}T23:59`;
};
const ENDS: Array<[label: string, days: number | 'month']> = [['3 days', 3], ['1 week', 7], ['2 weeks', 14], ['End of the month', 'month']];

const newCode = () => { const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; return `REDOX${Array.from({ length: 3 }, () => letters[Math.floor(Math.random() * letters.length)]).join('')}`; };

/** One order of the kind this discount is for, with and without it. */
function example(rule: DiscountRule, products: PickProduct[], usual: number): string | null {
  const mine = products.filter((product) => isOn(rule, product));
  if (!mine.length) return null;
  const price = [...mine].sort((a, b) => a.price - b.price)[Math.floor(mine.length / 2)]!.price;
  const piece = { slug: mine[0]!.slug, kind: mine[0]!.kind };
  const min = rule.steps[0]?.min ?? 0;
  const quantity = rule.give === 'gift' ? rule.buy + rule.free : rule.by === 'pieces' ? Math.max(1, min) : 1;
  const each = rule.give === 'gift' || rule.by === 'pieces' ? price : Math.max(min, usual || price);
  const total = each * quantity;
  const applied = applyRule(rule, [{ ...piece, price: each, unitPrice: each, quantity }], 40);
  if (!applied.off) return null;
  const what = quantity > 1 ? `${quantity} pieces of ${money(each)}` : `An order of ${money(total)}`;
  return rule.give === 'delivery' ? `${what} with GH₵40 delivery: they pay ${money(40 - applied.off)} for the delivery.` : `${what}: they pay ${money(Math.round((total - applied.off) * 100) / 100)} instead of ${money(total)}.`;
}

export function DiscountForm({ id, start, products, usual, others }: { /** None while it is new. */ id?: number; start: DiscountFields; products: PickProduct[]; /** What the shop's usual order is worth. */ usual: number; /** Others that come off by themselves, now or soon. */ others: string[] }) {
  const router = useRouter();
  const [draft, setDraft] = useState(() => toDraft(start));
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [asked, setAsked] = useState(false);
  const [past, setPast] = useState<{ key: string; check: PastCheck | null } | null>(null);
  const set = (changes: Partial<Draft>) => setDraft((now) => ({ ...now, ...changes }));
  const setStep = (index: number, changes: Partial<Draft['steps'][number]>) => set({ steps: draft.steps.map((step, at) => (at === index ? { ...step, ...changes } : step)) });

  const fields = useMemo(() => toFields(draft), [draft]);
  const { rule } = fields;
  const problem = discountProblem(fields);
  const ruleGood = !discountProblem({ ...fields, name: 'Any name', code: null, startsAt: null, endsAt: null, maxUses: null });
  const types = (Object.keys(KIND_LABELS) as ProductKind[]).map((type) => [type, products.filter((product) => product.kind === type).length] as const).filter(([, count]) => count > 0);
  const bulk = products.some((product) => product.bulk);
  const warnings = ruleGood ? discountWarnings(fields) : [];
  const shown = ruleGood ? example(rule, products, usual) : null;

  // Tried on real orders while it is being made, a moment after the last change.
  const key = ruleGood ? JSON.stringify(rule) : '';
  useEffect(() => {
    if (!key) return;
    let gone = false;
    const timer = window.setTimeout(() => {
      call<{ past: PastCheck }>('/api/admin/discounts', 'POST', { action: 'try', rule: JSON.parse(key) }).then(({ past: check }) => { if (!gone) setPast({ key, check }); }, () => { if (!gone) setPast({ key, check: null }); });
    }, 450);
    return () => { gone = true; window.clearTimeout(timer); };
  }, [key]);

  const kind = (give: DiscountGive) => {
    if (give === draft.give) return;
    const first = draft.steps[0]!;
    const need: Need = give === 'amount' && draft.need === 'nothing' ? 'spend' : draft.need;
    const min = first.min || String(Math.ceil((usual || 200) / 10) * 10);
    set({ give, need, steps: give === 'gift' ? draft.steps : [{ min: need === 'nothing' ? '' : min, value: give === 'percent' ? '10' : give === 'amount' ? '30' : '' }] });
  };
  const needs = (need: Need) => {
    if (need === draft.need) return;
    const first = { min: need === 'pieces' ? '3' : need === 'spend' ? String(Math.ceil((usual || 200) / 10) * 10) : '', value: draft.steps[0]!.value };
    set({ need, steps: [first] });
  };
  const addStep = () => {
    const last = draft.steps.at(-1)!;
    const min = number(last.min);
    set({ steps: [...draft.steps, { min: String(draft.need === 'pieces' ? min + 3 : Math.ceil((min * 1.5) / 10) * 10), value: String(draft.give === 'percent' ? Math.min(90, number(last.value) + 5) : number(last.value) * 2) }] });
  };

  const save = async () => {
    setAsked(true);
    if (problem) return toast.bad(problem);
    setSaving(true);
    try {
      const { discount } = await call<{ discount: { id: number } }>('/api/admin/discounts', 'POST', { action: 'save', id: id ?? null, fields });
      toast.ok(id ? 'Saved' : fields.startsAt && new Date(fields.startsAt) > new Date() ? 'Saved. It starts by itself' : 'Your discount is on');
      router.push(id ? '/admin/discounts' : `/admin/discounts?share=${discount.id}`);
      router.refresh();
    } catch (error) {
      toast.bad(error);
      setSaving(false);
    }
  };

  const check = past?.check;
  const share = check?.orders ? check.got / check.orders : 0;
  const gets = draft.give === 'percent' ? 'They get off' : draft.give === 'amount' ? 'They get off' : 'It pays at most';

  return (
    <>
      <div className={ui.two}>
        <div className={ui.stack}>
          <Block title="What do they get?" tour="discount-kind">
            <div aria-label="What do they get" className={styles.kinds} role="radiogroup">
              {KINDS.map(([give, label, Icon]) => <button aria-checked={draft.give === give} className={cx(styles.kind, draft.give === give && styles.kindOn)} key={give} onClick={() => kind(give)} role="radio" type="button">{Icon ? <Icon size={22} /> : <span style={{ fontSize: 19, lineHeight: '22px' }}>₵</span>}{label}</button>)}
            </div>
          </Block>

          <Block title={draft.give === 'gift' ? 'How many?' : 'What do they have to buy?'} tour="discount-need">
            {draft.give === 'gift' ? (
              <div className={cx(styles.step, styles.stepTwo)}>
                <Field id="buy" label="They buy"><span className={styles.unit}><input className={ui.input} id="buy" inputMode="numeric" onChange={(event) => set({ buy: digits(event.target.value) })} value={draft.buy} /><i>pieces</i></span></Field>
                <Field id="free" label="They get free"><span className={styles.unit}><input className={ui.input} id="free" inputMode="numeric" onChange={(event) => set({ free: digits(event.target.value) })} value={draft.free} /><i>free</i></span></Field>
              </div>
            ) : (
              <>
                <div aria-label="What do they have to buy" className={ui.segments} role="radiogroup">
                  {([['nothing', 'Anything'], ['spend', 'Spend an amount'], ['pieces', 'Buy some pieces']] as const).filter(([need]) => need !== 'nothing' || draft.give !== 'amount').map(([need, label]) => <button aria-checked={draft.need === need} className={cx(ui.segment, draft.need === need && ui.segmentOn)} key={need} onClick={() => needs(need)} role="radio" type="button">{label}</button>)}
                </div>
                <div className={styles.steps}>
                  {(draft.need === 'nothing' ? draft.steps.slice(0, 1) : draft.steps).map((step, index) => (
                    <div className={cx(styles.step, draft.need === 'nothing' ? styles.stepAlone : draft.steps.length === 1 && styles.stepTwo)} key={index}>
                      {draft.need !== 'nothing' && (
                        <Field id={`min-${index}`} label={index ? 'Or, from' : draft.need === 'spend' ? 'They spend at least' : 'They buy at least'}>
                          <span className={cx(styles.unit, draft.need === 'spend' && styles.unitBefore)}><input className={ui.input} id={`min-${index}`} inputMode={draft.need === 'spend' ? 'decimal' : 'numeric'} onChange={(event) => setStep(index, { min: draft.need === 'spend' ? cash(event.target.value) : digits(event.target.value) })} value={step.min} /><i>{draft.need === 'spend' ? 'GH₵' : 'pcs'}</i></span>
                        </Field>
                      )}
                      <Field id={`value-${index}`} label={index ? 'they get off' : gets}>
                        <span className={cx(styles.unit, draft.give !== 'percent' && styles.unitBefore)}><input className={ui.input} id={`value-${index}`} inputMode="decimal" onChange={(event) => setStep(index, { value: cash(event.target.value) })} placeholder={draft.give === 'delivery' ? 'All of it' : '0'} value={step.value} /><i>{draft.give === 'percent' ? '%' : 'GH₵'}</i></span>
                      </Field>
                      {draft.need !== 'nothing' && draft.steps.length > 1 && <button aria-label="Take this step off" className={ui.icon} onClick={() => set({ steps: draft.steps.filter((_, at) => at !== index) })} type="button"><TrashIcon size={19} /></button>}
                    </div>
                  ))}
                </div>
                {draft.need !== 'nothing' && (draft.give === 'percent' || draft.give === 'amount') && draft.steps.length < MAX_STEPS && <button className={cx(ui.btn, ui.quiet, ui.small, styles.under)} onClick={addStep} type="button"><PlusIcon size={17} />Add a step: buy more, save more</button>}
                {draft.give === 'delivery' && <p className={cx(ui.help, styles.under)}>Leave the most empty to pay for any delivery, also the far ones.</p>}
              </>
            )}
          </Block>

          <Block title="On which products?">
            <div aria-label="On which products" className={ui.segments} role="radiogroup">
              {([['all', 'Everything'], ['types', 'Some kinds'], ['products', 'I choose']] as const).map(([on, label]) => <button aria-checked={draft.on === on} className={cx(ui.segment, draft.on === on && ui.segmentOn)} key={on} onClick={() => { set({ on }); if (on === 'products' && !draft.products.length) setPicking(true); }} role="radio" type="button">{label}</button>)}
            </div>
            {draft.on === 'types' && <div className={cx(ui.chips, styles.under)}>{types.map(([type, count]) => { const on = draft.types.includes(type); return <button aria-pressed={on} className={cx(ui.chip, on && ui.chipOn)} key={type} onClick={() => set({ types: on ? draft.types.filter((entry) => entry !== type) : [...draft.types, type] })} type="button">{kindWords(type)}<small>{count}</small></button>; })}</div>}
            {draft.on === 'products' && <div className={cx(styles.chosen, styles.under)}><span>{draft.products.length ? `${draft.products.length} product${draft.products.length === 1 ? '' : 's'} chosen` : 'None chosen yet'}</span><button className={cx(ui.btn, ui.quiet, ui.small)} onClick={() => setPicking(true)} type="button">{draft.products.length ? 'Change' : 'Choose'}</button></div>}
            {bulk && <button aria-checked={draft.wholesaleToo} className={cx(ui.switchRow, styles.under)} onClick={() => set({ wholesaleToo: !draft.wholesaleToo })} role="switch" type="button"><span className={ui.switchText}><b>Also on wholesale prices</b><small>Off: pieces that are cheaper in bulk already don’t get a second discount.</small></span><span className={ui.switch} /></button>}
          </Block>

          <Block title="How do they get it?">
            <div aria-label="How do they get it" className={ui.segments} role="radiogroup">
              <button aria-checked={!draft.withCode} className={cx(ui.segment, !draft.withCode && ui.segmentOn)} onClick={() => set({ withCode: false })} role="radio" type="button">By itself</button>
              <button aria-checked={draft.withCode} className={cx(ui.segment, draft.withCode && ui.segmentOn)} onClick={() => set({ withCode: true, code: draft.code || newCode() })} role="radio" type="button">With a code</button>
            </div>
            {draft.withCode ? (
              <div className={styles.under}>
                <Field help="Letters and numbers. Only people who know it get the discount; the shop never shows it." id="code" label="The code">
                  <div className={styles.codeRow}><input autoCapitalize="characters" autoComplete="off" className={ui.input} id="code" onChange={(event) => set({ code: cleanCode(event.target.value) })} spellCheck={false} value={draft.code} /><button className={cx(ui.btn, ui.quiet)} onClick={() => set({ code: newCode() })} type="button">New one</button></div>
                </Field>
              </div>
            ) : <p className={cx(ui.help, styles.under)}>The shop shows it, and it comes off as soon as the bag is big enough.</p>}
          </Block>

          <Block title="Until when, and for whom?" tour="discount-limits">
            <div className={ui.form}>
              <div className={ui.pair}>
                <Field help={draft.starts ? when(iso(draft.starts)!) : 'Empty: as soon as you save.'} id="starts" label="Starts"><input className={ui.input} id="starts" onChange={(event) => set({ starts: event.target.value })} type="datetime-local" value={draft.starts} /></Field>
                <Field help={draft.ends ? when(iso(draft.ends)!) : 'Empty: until you switch it off.'} id="ends" label="Ends"><input className={ui.input} id="ends" onChange={(event) => set({ ends: event.target.value })} type="datetime-local" value={draft.ends} /></Field>
              </div>
              <div className={ui.chips}>
                {ENDS.map(([label, days]) => { const end = endOf(draft.starts, days); return <button aria-pressed={draft.ends === end} className={cx(ui.chip, draft.ends === end && ui.chipOn)} key={label} onClick={() => set({ ends: end })} type="button">{label}</button>; })}
                {(draft.starts || draft.ends) && <button className={ui.chip} onClick={() => set({ starts: '', ends: '' })} type="button">Clear</button>}
              </div>
              <div className={ui.pair}>
                <Field help="Empty: no limit." id="uses" label="How many orders can use it"><input className={ui.input} id="uses" inputMode="numeric" onChange={(event) => set({ uses: digits(event.target.value) })} placeholder="No limit" value={draft.uses} /></Field>
                {(draft.give === 'percent' || draft.give === 'gift') && <Field help="Keeps one very big order from costing too much." id="most" label="Most it takes off one order"><span className={cx(styles.unit, styles.unitBefore)}><input className={ui.input} id="most" inputMode="decimal" onChange={(event) => set({ most: cash(event.target.value) })} placeholder="No limit" value={draft.most} /><i>GH₵</i></span></Field>}
              </div>
              <div>
                <button aria-checked={draft.once} className={ui.switchRow} onClick={() => set({ once: !draft.once })} role="switch" type="button"><span className={ui.switchText}><b>Once for each customer</b><small>Goes by their phone number.</small></span><span className={ui.switch} /></button>
                <button aria-checked={draft.newOnly} className={ui.switchRow} onClick={() => set({ newOnly: !draft.newOnly })} role="switch" type="button"><span className={ui.switchText}><b>First orders only</b><small>For people who never bought from you.</small></span><span className={ui.switch} /></button>
              </div>
            </div>
          </Block>

          <Block title="Its name">
            <Field help={draft.named ? 'Customers see it on their bag and receipt.' : 'We wrote one for you. Customers see it on their bag and receipt.'} id="name" label="Name"><input className={ui.input} id="name" maxLength={60} onChange={(event) => set({ name: event.target.value, named: event.target.value.trim() !== '' })} placeholder={ruleGood ? discountLabel(rule) : 'December sale'} value={draft.named ? draft.name : ruleGood ? discountLabel(rule) : ''} /></Field>
          </Block>
        </div>

        <div className={cx(ui.stack, styles.side)} data-tour="discount-check">
          <Block title="What customers read">
            {ruleGood ? (
              <>
                <div className={styles.ticket}>
                  <strong>{fields.name}</strong>
                  {discountWords(rule).replace(',', '') !== fields.name && <p>{discountWords(rule)}</p>}
                  <div className={styles.meta}>
                    {fields.code && <span className={styles.code}>{fields.code}</span>}
                    {fields.startsAt && new Date(fields.startsAt) > new Date() && <span>Starts {when(fields.startsAt)}</span>}
                    {fields.endsAt && <span>Ends {until(fields.endsAt)}</span>}
                    {fields.maxUses !== null && <span>First {fields.maxUses.toLocaleString('en-GH')} orders</span>}
                    {fields.newOnly && <span>First order only</span>}
                    {fields.once && !fields.newOnly && <span>Once each</span>}
                  </div>
                </div>
                {shown && <p className={styles.example}><b>For example.</b> {shown}</p>}
              </>
            ) : <p className={ui.blockHint}>{discountProblem({ ...fields, name: 'Any name' })}</p>}
          </Block>

          {ruleGood && (
            <Block hint="Your paid orders of the last 60 days, if this had been on." title="Would it have worked?">
              {past?.key !== key && !check ? <p className={ui.blockHint}>Looking at your orders…</p> : !check ? <p className={ui.blockHint}>Could not look at past orders right now.</p> : !check.orders ? <p className={ui.blockHint}>No paid orders to look at yet.</p> : (
                <div className={styles.past} style={{ opacity: past?.key === key ? 1 : 0.5 }}>
                  <div aria-hidden="true" className={styles.bar}><span style={{ width: `${share * 100}%` }} /><span style={{ width: `${(check.close / check.orders) * 100}%` }} /></div>
                  <p className={styles.pastLine}><span><b>{check.got.toLocaleString('en-GH')} of {check.orders.toLocaleString('en-GH')}</b> orders get it{check.cost !== null && check.got > 0 && <>, and it costs you <b>{money(check.cost)}</b></>}.</span></p>
                  {check.close > 0 && <p className={cx(styles.pastLine, styles.pastClose)}><span><b>{check.close.toLocaleString('en-GH')} more</b> were close, about {check.by === 'spend' ? money(check.closeBy) : `${check.closeBy} piece${check.closeBy === 1 ? '' : 's'}`} away. These are the ones who buy a little more to get it.</span></p>}
                  {check.got === 0 && !check.close && <p className={cx(ui.note, ui.noteWarn)}>Nobody was even close. Ask for less, or put it on more products.</p>}
                  {share > 0.6 && !draft.withCode && !draft.newOnly && rule.steps[0]?.min !== 0 && <p className={cx(ui.note, ui.noteWarn)}>Most people spend this much already. Ask for a little more, so it brings you bigger orders.</p>}
                </div>
              )}
            </Block>
          )}

          {(warnings.length > 0 || (others.length > 0 && !draft.withCode)) && (
            <div className={ui.stack} style={{ gap: 8 }}>
              {warnings.map((warning) => <p className={cx(ui.note, ui.noteWarn)} key={warning}>{warning}</p>)}
              {others.length > 0 && !draft.withCode && <p className={ui.note}>{others.length === 1 ? `“${others[0]}” is on too.` : `${others.length} others are on too.`} Each order gets only the one that saves the customer more.</p>}
            </div>
          )}
        </div>
      </div>

      <div className={ui.saveBar} data-bar>
        <div>
          <p>{asked && problem ? <span className={ui.wrong}>{problem}</span> : ruleGood ? fields.name : 'Almost there'}</p>
          <button className={cx(ui.btn, ui.main)} disabled={saving} onClick={() => void save()} type="button">{saving ? 'Saving…' : id ? 'Save' : draft.starts && new Date(iso(draft.starts)!) > new Date() ? 'Save' : 'Start it'}</button>
        </div>
      </div>

      {picking && <ProductPicker chosen={draft.products} onClose={() => setPicking(false)} onDone={(list) => { set({ products: list }); setPicking(false); }} products={products} />}
    </>
  );
}

function ProductPicker({ products, chosen, onDone, onClose }: { products: PickProduct[]; chosen: string[]; onDone: (slugs: string[]) => void; onClose: () => void }) {
  const [picked, setPicked] = useState(() => new Set(chosen.filter((slug) => products.some((product) => product.slug === slug))));
  // Chosen ones first, and they stay where they are while you tap.
  const [ordered] = useState(() => [...products].sort((a, b) => Number(chosen.includes(b.slug)) - Number(chosen.includes(a.slug))));
  const [search, setSearch] = useState('');
  const words = search.trim().toLowerCase();
  const found = ordered.filter((product) => `${product.name} ${kindWords(product.kind)}`.toLowerCase().includes(words));
  const all = found.length > 0 && found.every((product) => picked.has(product.slug));
  const flip = (slugs: string[], on: boolean) => setPicked((now) => { const next = new Set(now); for (const slug of slugs) if (on) next.add(slug); else next.delete(slug); return next; });
  return (
    <Sheet footer={<button className={cx(ui.btn, ui.main)} onClick={() => onDone([...picked])} type="button">{picked.size ? `Use ${picked.size} product${picked.size === 1 ? '' : 's'}` : 'Done'}</button>} onClose={onClose} title="Choose products" wide>
      <div className={ui.search}><SearchIcon size={19} /><input aria-label="Find a product" autoComplete="off" className={ui.input} onChange={(event) => setSearch(event.target.value)} placeholder="Find a product" type="search" value={search} /></div>
      {found.length > 1 && <button className={cx(ui.btn, ui.quiet, ui.small, styles.under)} onClick={() => flip(found.map(({ slug }) => slug), !all)} type="button">{all ? 'Take all off' : words ? `Choose all ${found.length} found` : `Choose all ${found.length}`}</button>}
      <div className={cx(ui.rows, styles.picks)}>
        {found.map((product) => { const on = picked.has(product.slug); return <button aria-checked={on} className={cx(ui.row, styles.pick)} key={product.slug} onClick={() => flip([product.slug], !on)} role="checkbox" type="button"><Thumb size={50} src={product.image} /><span className={ui.rowMain}><span className={ui.rowTitle}>{product.name}</span><span className={ui.rowText}>{KIND_LABELS[product.kind].one}, {money(product.price)}</span></span><span className={styles.tick}><CheckIcon size={16} /></span></button>; })}
        {!found.length && <p className={ui.empty}>Nothing found for “{search}”.</p>}
      </div>
    </Sheet>
  );
}
