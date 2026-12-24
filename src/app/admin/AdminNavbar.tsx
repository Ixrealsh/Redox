'use client';

import Image from 'next/image';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Order, Product } from '@/types/product';
import { formatCurrency } from '@/lib/format';
import {
  ArrowUpRightIcon,
  DashboardIcon,
  LightningIcon,
  PlusIcon,
  ReceiptIcon,
  SearchIcon,
  SignOutIcon,
  StorefrontIcon,
  TruckIcon,
  TShirtIcon,
  WhatsappIcon,
  XIcon
} from '@/components/ui/Icons';
import { AdminInstallButton } from './AdminInstall';
import styles from './AdminNavbar.module.css';

export type AdminSection = 'overview' | 'products' | 'orders' | 'bot' | 'delivery';

/** Something the admin can do straight from search: "new order", "sync"… */
export interface AdminCommand {
  id: string;
  label: string;
  hint?: string;
  /** Extra words that should find it ("sale", "paystack"…). */
  keywords?: string;
  run: () => void;
}

interface AdminNavbarProps {
  activeSection: AdminSection;
  onSection: (section: AdminSection) => void;
  products: Product[];
  orders: Order[];
  /** Orders that want a look now (e.g. unpaid card orders left hanging). */
  isAttention: (order: Order) => boolean;
  commands: AdminCommand[];
  onNewOrder: () => void;
  onOpenProduct: (product: Product) => void;
  onOpenOrder: (order: Order) => void;
  onSignOut: () => void;
}

interface Result {
  key: string;
  label: string;
  meta?: string;
  aside?: string;
  tone?: 'alert' | 'ok' | 'muted';
  icon: ReactNode;
  run: () => void;
}

interface ResultGroup {
  title: string;
  items: Result[];
}

const SECTIONS: { id: AdminSection; label: string; keywords: string; Icon: typeof DashboardIcon }[] = [
  { id: 'overview', label: 'Overview', keywords: 'dashboard home revenue stats summary', Icon: DashboardIcon },
  { id: 'products', label: 'Products', keywords: 'catalog catalogue stock items shirts inventory', Icon: TShirtIcon },
  { id: 'orders', label: 'Orders', keywords: 'sales customers payments receipts', Icon: ReceiptIcon },
  { id: 'bot', label: 'Bot', keywords: 'whatsapp inbox chat messages teach learn payment number questions', Icon: WhatsappIcon },
  { id: 'delivery', label: 'Delivery', keywords: 'shipping relay towns places riders fees', Icon: TruckIcon }
];

const MAX_PER_GROUP = 6;

function normalize(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

/** Phone digits without country code or leading zero, so 055… finds +23355…. */
function phoneCore(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (digits.startsWith('233')) return digits.slice(3);
  if (digits.startsWith('0')) return digits.slice(1);
  return digits;
}

/** 0 = no match; higher = better. Every word of the query must appear. */
function score(haystack: string, query: string): number {
  const words = query.split(/\s+/).filter(Boolean);
  if (!words.length) return 0;
  let total = 0;
  for (const word of words) {
    const at = haystack.indexOf(word);
    if (at === -1) return 0;
    total += at === 0 ? 3 : haystack[at - 1] === ' ' ? 2 : 1;
  }
  return total;
}

function orderTone(order: Order, attention: boolean): Result['tone'] {
  if (attention) return 'alert';
  if (order.paymentStatus === 'paid') return 'ok';
  return 'muted';
}

function orderAside(order: Order): string {
  const paid = order.paymentStatus === 'paid' ? 'Paid' : order.paymentStatus === 'unpaid' ? 'Unpaid' : order.paymentStatus;
  return `${formatCurrency(order.price)} · ${paid}`;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}

export function AdminNavbar({
  activeSection,
  onSection,
  products,
  orders,
  isAttention,
  commands,
  onNewOrder,
  onOpenProduct,
  onOpenOrder,
  onSignOut
}: AdminNavbarProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [scrolled, setScrolled] = useState(false);
  const [isMac, setIsMac] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const attentionOrders = useMemo(() => orders.filter(isAttention), [orders, isAttention]);
  const botWaiting = useBotWaiting();

  useEffect(() => {
    setIsMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent));
    const onScroll = () => setScrolled(window.scrollY > 8);
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const close = () => {
    setOpen(false);
    inputRef.current?.blur();
  };

  // Ctrl/⌘+K from anywhere, or "/" when not already typing, opens search.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const combo = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k';
      const slash = event.key === '/' && !isTypingTarget(event.target);
      if (!combo && !slash) return;
      event.preventDefault();
      setOpen(true);
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Desktop: a click outside the search closes its results.
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (searchRef.current && !searchRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open]);

  // Phone: search fills the screen, so the page behind must not scroll.
  useEffect(() => {
    if (!open || !window.matchMedia('(max-width: 900px)').matches) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  const groups = useMemo<ResultGroup[]>(() => {
    const q = normalize(query.trim());
    const finish = (run: () => void) => () => {
      run();
      setQuery('');
      close();
    };

    const sectionResult = (section: (typeof SECTIONS)[number]): Result => ({
      key: `section-${section.id}`,
      label: section.label,
      meta: section.id === activeSection ? 'You are here' : 'Go to section',
      icon: <section.Icon size={18} />,
      run: finish(() => onSection(section.id))
    });

    const commandResult = (command: AdminCommand): Result => ({
      key: `command-${command.id}`,
      label: command.label,
      meta: command.hint,
      icon: <LightningIcon size={16} />,
      run: finish(command.run)
    });

    const orderResult = (order: Order): Result => {
      const attention = isAttention(order);
      const items = order.items?.length ? order.items.map((item) => item.productName).join(', ') : order.productName;
      return {
        key: `order-${order.id}`,
        label: `${order.orderNumber ? `#${order.orderNumber}` : 'Unconfirmed'} · ${order.customerName || 'No name'}`,
        meta: [order.customerPhone, items].filter(Boolean).join(' · '),
        aside: attention ? 'Needs checking' : orderAside(order),
        tone: orderTone(order, attention),
        icon: <ReceiptIcon size={18} />,
        run: finish(() => onOpenOrder(order))
      };
    };

    const productResult = (product: Product): Result => ({
      key: `product-${product.id}`,
      label: product.name,
      meta: [product.category, product.collectionName, product.visibility === 'hidden' ? 'Hidden' : ''].filter(Boolean).join(' · '),
      aside: formatCurrency(product.price),
      icon: product.image ? (
        <Image alt="" className={styles.thumb} height={34} sizes="34px" src={product.image} width={34} />
      ) : (
        <TShirtIcon size={18} />
      ),
      run: finish(() => onOpenProduct(product))
    });

    // Nothing typed: the places and jobs that matter most, plus anything urgent.
    if (!q) {
      const result: ResultGroup[] = [];
      if (attentionOrders.length) {
        result.push({ title: `Needs checking · ${attentionOrders.length}`, items: attentionOrders.slice(0, 3).map(orderResult) });
      }
      result.push({ title: 'Jump to', items: SECTIONS.map(sectionResult) });
      result.push({ title: 'Quick actions', items: commands.map(commandResult) });
      return result;
    }

    const sections = SECTIONS.filter((s) => score(normalize(`${s.label} ${s.keywords}`), q) > 0).map(sectionResult);
    const actions = commands
      .map((c) => ({ c, s: score(normalize(`${c.label} ${c.keywords ?? ''} ${c.hint ?? ''}`), q) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => commandResult(x.c));

    // "#RD-12", "rd12" or "12" goes straight to that order.
    const idMatch = /^#?\s*(?:rd\s*-?\s*)?(\d+)$/.exec(q);
    const exactId = idMatch ? Number(idMatch[1]) : null;
    const qPhone = phoneCore(q);
    const phoneQuery = /^[\d\s+()-]+$/.test(q) && qPhone.length >= 3;

    const orderHits = orders
      .map((order) => {
        if (exactId !== null && order.orderNumber === `RD-${exactId}`) return { order, s: 100 };
        const items = order.items?.map((item) => `${item.productName} ${item.color ?? ''} ${item.size ?? ''}`).join(' ') ?? '';
        let s = score(
          normalize(`${order.orderNumber || 'unconfirmed'} ${order.paymentReference || ''} ${order.customerName} ${order.customerEmail} ${order.shippingCity} ${order.productName} ${items} ${order.status} ${order.paymentStatus}`),
          q
        );
        if (phoneQuery && phoneCore(order.customerPhone ?? '').includes(qPhone)) s = Math.max(s, 50);
        return { order, s };
      })
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || b.order.id - a.order.id)
      .slice(0, MAX_PER_GROUP)
      .map((x) => orderResult(x.order));

    const productHits = products
      .map((product) => ({
        product,
        s: score(normalize(`${product.name} ${product.category} ${product.collectionName} ${product.slug} ${product.badge ?? ''} ${product.colors?.join(' ') ?? ''}`), q)
      }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, MAX_PER_GROUP)
      .map((x) => productResult(x.product));

    // Most specific first: a typed order number puts orders on top.
    const result: ResultGroup[] = [];
    const ordersGroup = { title: 'Orders', items: orderHits };
    const productsGroup = { title: 'Products', items: productHits };
    if (exactId !== null || phoneQuery) result.push(ordersGroup, productsGroup);
    else result.push(productsGroup, ordersGroup);
    result.push({ title: 'Actions', items: actions }, { title: 'Sections', items: sections });
    return result.filter((group) => group.items.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, products, orders, commands, attentionOrders, activeSection]);

  const flat = useMemo(() => groups.flatMap((group) => group.items), [groups]);

  // A new query starts at the top result.
  const [lastQuery, setLastQuery] = useState(query);
  if (lastQuery !== query) {
    setLastQuery(query);
    setCursor(0);
  }
  const activeIndex = Math.min(cursor, Math.max(flat.length - 1, 0));

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const onInputKey = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
      setCursor((activeIndex + 1) % Math.max(flat.length, 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setCursor((activeIndex - 1 + flat.length) % Math.max(flat.length, 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      flat[activeIndex]?.run();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (query) setQuery('');
      else close();
    }
  };

  const attention = attentionOrders.length;
  const counts: Partial<Record<AdminSection, number>> = { products: products.length, orders: orders.length };
  const shortcut = isMac ? '⌘K' : 'Ctrl K';
  let runningIndex = -1;

  return (
    <>
      <nav aria-label="Admin navigation" className={`${styles.nav} ${scrolled ? styles.navScrolled : ''}`}>
        <div className={styles.bar}>
          <button aria-label="Back to overview" className={styles.brand} onClick={() => onSection('overview')} type="button">
            <Image alt="" className={styles.logo} height={38} src="/icon1?brand=2" unoptimized width={38} />
            <span className={styles.brandText}>
              <span className={styles.brandName}>REDOX</span>
              <span className={styles.brandTag}>Admin</span>
            </span>
          </button>

          <div className={styles.links}>
            {SECTIONS.map(({ id, label, Icon }) => (
              <button
                aria-current={activeSection === id ? 'page' : undefined}
                className={`${styles.link} ${activeSection === id ? styles.linkActive : ''}`}
                key={id}
                onClick={() => onSection(id)}
                type="button"
              >
                <Icon className={styles.linkIcon} size={17} />
                {label}
                {counts[id] !== undefined && <span className={styles.count}>{counts[id]}</span>}
                {id === 'orders' && attention > 0 && (
                  <span aria-label={`${attention} need checking`} className={styles.alertDot} role="img" />
                )}
                {id === 'bot' && botWaiting > 0 && <span aria-label={`${botWaiting} waiting for you`} className={styles.count}>{botWaiting}</span>}
              </button>
            ))}
          </div>

          <div className={`${styles.search} ${open ? styles.searchOpen : ''}`} ref={searchRef}>
            <div className={styles.field}>
              <SearchIcon className={styles.fieldIcon} size={18} />
              <input
                aria-activedescendant={open && flat[activeIndex] ? `admin-result-${flat[activeIndex].key}` : undefined}
                aria-autocomplete="list"
                aria-controls="admin-search-results"
                aria-expanded={open}
                aria-label="Search orders, products and actions"
                autoComplete="off"
                className={styles.input}
                enterKeyHint="go"
                onChange={(event) => {
                  setQuery(event.target.value);
                  setOpen(true);
                }}
                onFocus={() => setOpen(true)}
                onKeyDown={onInputKey}
                placeholder="Search orders, customers, products"
                ref={inputRef}
                role="combobox"
                spellCheck={false}
                type="search"
                value={query}
              />
              {query ? (
                <button aria-label="Clear search" className={styles.clear} onClick={() => { setQuery(''); inputRef.current?.focus(); }} type="button">
                  <XIcon size={14} />
                </button>
              ) : (
                <kbd className={styles.kbd}>{shortcut}</kbd>
              )}
              <button className={styles.cancel} onClick={() => { setQuery(''); close(); }} type="button">
                Cancel
              </button>
            </div>

            {open && (
              <div className={styles.panel} id="admin-search-results" ref={listRef} role="listbox">
                {flat.length === 0 ? (
                  <div className={styles.empty}>
                    <p>Nothing matches “{query.trim()}”.</p>
                    <span>Try an order number (RD-42), a customer’s name or phone, or a product name.</span>
                  </div>
                ) : (
                  groups.map((group) => (
                    <div className={styles.group} key={group.title} role="group" aria-label={group.title}>
                      <p className={styles.groupTitle}>{group.title}</p>
                      {group.items.map((item) => {
                        runningIndex += 1;
                        const index = runningIndex;
                        const active = index === activeIndex;
                        return (
                          <button
                            aria-selected={active}
                            className={styles.result}
                            data-active={active}
                            id={`admin-result-${item.key}`}
                            key={item.key}
                            onClick={item.run}
                            onMouseMove={() => cursor !== index && setCursor(index)}
                            role="option"
                            tabIndex={-1}
                            type="button"
                          >
                            <span className={styles.resultIcon}>{item.icon}</span>
                            <span className={styles.resultText}>
                              <span className={styles.resultLabel}>{item.label}</span>
                              {item.meta && <span className={styles.resultMeta}>{item.meta}</span>}
                            </span>
                            {item.aside && (
                              <span className={styles.resultAside} data-tone={item.tone}>
                                {item.aside}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ))
                )}
                <div className={styles.panelFoot} aria-hidden="true">
                  <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
                  <span><kbd>Enter</kbd> open</span>
                  <span><kbd>Esc</kbd> close</span>
                </div>
              </div>
            )}
          </div>

          <div className={styles.actions}>
            <AdminInstallButton />
            <a className={styles.iconButton} href="/" rel="noopener noreferrer" target="_blank" title="Open the shop in a new tab">
              <StorefrontIcon size={19} />
              <span className={styles.actionLabel}>Store</span>
              <ArrowUpRightIcon className={styles.actionArrow} size={12} />
            </a>
            <button aria-label="Sign out" className={`${styles.iconButton} ${styles.signOut}`} onClick={onSignOut} title="Sign out" type="button">
              <SignOutIcon size={19} />
            </button>
          </div>
        </div>
      </nav>

      {/* Phone: the sections sit under the thumb, with a new sale one tap away. */}
      <nav aria-label="Admin sections" className={styles.dock}>
        {SECTIONS.slice(0, 2).map(({ id, label, Icon }) => (
          <DockButton active={activeSection === id} icon={<Icon size={22} />} key={id} label={label} onClick={() => onSection(id)} />
        ))}
        <button className={styles.dockPrimary} onClick={onNewOrder} type="button">
          <span className={styles.dockPrimaryIcon}>
            <PlusIcon size={22} />
          </span>
          New order
        </button>
        {SECTIONS.slice(2).map(({ id, label, Icon }) => (
          <DockButton
            active={activeSection === id}
            badge={id === 'orders' && attention > 0 ? attention : id === 'bot' && botWaiting > 0 ? botWaiting : undefined}
            icon={<Icon size={22} />}
            key={id}
            label={label}
            onClick={() => onSection(id)}
          />
        ))}
      </nav>
    </>
  );
}

/** How many WhatsApp inbox items and bot questions wait for the team. The Bot panel announces fresher numbers as it loads. */
function useBotWaiting(): number {
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      void fetch('/api/admin/bot?summary=1', { cache: 'no-store' })
        .then((response) => (response.ok ? response.json() : null))
        .then((body) => { if (!cancelled && typeof body?.waiting === 'number') setWaiting(body.waiting); })
        .catch(() => undefined);
    };
    const onPanel = (event: Event) => { const n = (event as CustomEvent<number>).detail; if (typeof n === 'number') setWaiting(n); };
    check();
    const timer = window.setInterval(check, 60000);
    window.addEventListener('redox:bot-waiting', onPanel);
    return () => { cancelled = true; window.clearInterval(timer); window.removeEventListener('redox:bot-waiting', onPanel); };
  }, []);
  return waiting;
}

function DockButton({ active, badge, icon, label, onClick }: { active: boolean; badge?: number; icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <button aria-current={active ? 'page' : undefined} className={`${styles.dockItem} ${active ? styles.dockItemActive : ''}`} onClick={onClick} type="button">
      <span className={styles.dockIcon}>
        {icon}
        {badge !== undefined && <span className={styles.dockBadge}>{badge > 9 ? '9+' : badge}</span>}
      </span>
      {label}
    </button>
  );
}
