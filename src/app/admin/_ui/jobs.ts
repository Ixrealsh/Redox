import { can, canAny, type Permission, type Staff } from '@/lib/staff-permissions';

/** Things people come here to do, in the words they would type. The search box offers them before anything else. */
export interface Job {
  label: string;
  href: string;
  /** Other words for it. */
  words: string;
  /** Always on the screen already, so only offered to someone who types it. */
  page?: true;
  /** What everybody does all day: always on top, always in the same place. */
  daily?: true;
  needs?: Permission[] | 'owner';
}

const JOBS: Job[] = [
  { label: 'New sale', href: '/admin/orders/new', words: 'sell record order walk in cash momo add', needs: ['orders_sell'], daily: true },
  { label: 'Print slips to pack', href: '/admin/orders?tab=pack', words: 'receipt pack orders waiting', needs: ['orders_pack'], daily: true },
  { label: 'Orders being packed', href: '/admin/orders?tab=packing', words: 'send sent ready rider', needs: ['orders_pack'] },
  { label: 'All orders', href: '/admin/orders', words: 'find customer', needs: ['orders_view'], page: true },
  { label: 'Change stock', href: '/admin/products?tab=live', words: 'restock quantity how many left sizes products', needs: ['products_edit'] },
  { label: 'Add product', href: '/admin/products/new', words: 'new upload photo', needs: ['products_add'] },
  { label: 'Running low', href: '/admin/products?tab=low', words: 'restock finish stock', needs: ['products_edit'] },
  { label: 'Approve products', href: '/admin/approvals', words: 'approvals ok waiting check yes price', needs: ['products_publish'] },
  { label: 'Answer WhatsApp', href: '/admin/chats', words: 'chat bot customer reply teach', needs: ['chats'] },
  { label: 'Check payments', href: '/admin/orders?tab=unpaid&paid=no', words: 'unpaid money momo paystack', needs: ['orders_money'] },
  { label: 'Delivery prices', href: '/admin/delivery', words: 'places town fee pickup relay rider', needs: ['delivery'] },
  { label: 'Text customers', href: '/admin/texts', words: 'sms message send everyone', needs: ['texts'] },
  { label: 'Import phone numbers', href: '/admin/texts?import=1', words: 'contacts file excel csv upload save sms', needs: ['texts'] },
  { label: 'Make a discount', href: '/admin/discounts/new', words: 'promo code sale offer percent off free delivery buy get coupon new', needs: ['discounts'] },
  { label: 'Discounts', href: '/admin/discounts', words: 'promo code sale offer running stop switch', needs: ['discounts'], page: true },
  { label: 'Homepage picture', href: '/admin/homepage', words: 'banner photo hero site', needs: ['shop_look'] },
  { label: 'Which products show first', href: '/admin/homepage?tab=order', words: 'arrange sort move shop', needs: ['shop_look'] },
  { label: 'Report', href: '/admin/report', words: 'money sales worker best figures', needs: ['figures'] },
  { label: 'Who did what', href: '/admin/activity', words: 'activity undo history changes', needs: ['activity'] },
  { label: 'Invite someone', href: '/admin/team', words: 'team worker staff access remove permission', needs: 'owner' },
  { label: 'Switch texts on or off', href: '/admin/settings', words: 'sms cost limit hubtel alerts settings', needs: 'owner' },
  { label: 'My name, phone and alerts', href: '/admin/settings', words: 'settings password account device notification sign out' }
];

const KEY = 'redox-admin-used';
type Used = Record<string, number>;
const read = (): Used => { try { return JSON.parse(window.localStorage.getItem(KEY) || '{}') as Used; } catch { return {}; } };

/** Counts what this person opens, on this device only, so their own daily jobs come first. */
export function noteUse(href: string) {
  if (!JOBS.some((job) => job.href === href && !job.page)) return;
  try {
    const used = read();
    used[href] = (used[href] ?? 0) + 1;
    // Halving now and then lets a new habit overtake an old one.
    if (used[href] > 60) for (const key of Object.keys(used)) used[key] = Math.floor(used[key]! / 2);
    window.localStorage.setItem(KEY, JSON.stringify(used));
  } catch { /* Storage can be blocked: then the usual order stays. */ }
}

const allowed = (staff: Staff) => JOBS.filter(({ needs }) => !needs || (needs === 'owner' ? staff.isOwner : canAny(staff, needs)));

/** The daily jobs, then what this person does most, then what most people do. */
export function usualJobs(staff: Staff, count = 6): Job[] {
  const used = read();
  return allowed(staff).filter((job) => !job.page).map((job, index) => ({ job, index, times: used[job.href] ?? 0 })).sort((a, b) => Number(b.job.daily ?? false) - Number(a.job.daily ?? false) || (a.job.daily ? 0 : b.times - a.times) || a.index - b.index).slice(0, count).map(({ job }) => job);
}

/** Every word typed has to start a word of the job: "pri" finds printing, "stock" finds restocking. */
export function findJobs(staff: Staff, text: string): Job[] {
  const typed = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!typed.length || text.trim().length < 2) return [];
  const hits = (job: Job, all: string) => typed.every((word) => all.toLowerCase().split(/[\s,]+/).some((entry) => entry.startsWith(word)));
  const jobs = allowed(staff);
  const byName = jobs.filter((job) => hits(job, job.label));
  return [...byName, ...jobs.filter((job) => !byName.includes(job) && hits(job, `${job.label} ${job.words}`))].slice(0, 4);
}

export const printsSlips = (staff: Staff): boolean => canAny(staff, ['orders_pack', 'orders_sell']);
export const packs = (staff: Staff): boolean => can(staff, 'orders_pack');
