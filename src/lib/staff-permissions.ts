/**
 * What each person on the team may do. Safe to import anywhere: the screens use
 * it to leave out what someone can't use, and the server checks the same list
 * again on every single request (see admin-auth.ts).
 *
 * There is one main admin (the shop's own account, ADMIN_EMAIL). They can do
 * everything, and only they can open Team and Settings. Everyone else has a job,
 * which is a ready-made set of switches the main admin can change one by one.
 */
export const PERMISSIONS = [
  { key: 'orders_view', group: 'Orders', label: 'See orders', hint: 'Customers’ names, phones and addresses' },
  { key: 'orders_sell', group: 'Orders', label: 'Record sales', hint: 'New orders taken in person or on the phone' },
  { key: 'orders_pack', group: 'Orders', label: 'Pack and send orders', hint: 'Print slips, book riders, mark as sent' },
  { key: 'orders_money', group: 'Orders', label: 'Confirm payments', hint: 'Mark paid, not paid or refunded' },
  { key: 'orders_remove', group: 'Orders', label: 'Cancel and remove orders', hint: 'And clear checkouts nobody paid for' },
  { key: 'products_add', group: 'Products', label: 'Add products', hint: 'New ones wait for approval' },
  { key: 'products_edit', group: 'Products', label: 'Edit products and stock', hint: 'Changes show in the shop at once' },
  { key: 'products_publish', group: 'Products', label: 'Approve products', hint: 'Their own new products skip the wait' },
  { key: 'products_remove', group: 'Products', label: 'Remove products', hint: 'They can be brought back' },
  { key: 'chats', group: 'Shop', label: 'WhatsApp chats', hint: 'Answer customers and teach the bot' },
  { key: 'texts', group: 'Shop', label: 'Text customers', hint: 'Each text costs money' },
  { key: 'discounts', group: 'Shop', label: 'Run discounts', hint: 'Each one takes money off what customers pay' },
  { key: 'delivery', group: 'Shop', label: 'Delivery prices', hint: 'Towns, fees and store pickup' },
  { key: 'shop_look', group: 'Shop', label: 'Homepage picture', hint: 'And which products show first' },
  { key: 'figures', group: 'Shop', label: 'See sales figures', hint: 'Money made and the worker report' },
  { key: 'activity', group: 'Shop', label: 'See everyone’s activity', hint: 'What each person did, and Undo' }
] as const;

export type Permission = (typeof PERMISSIONS)[number]['key'];
export const PERMISSION_KEYS = PERMISSIONS.map((permission) => permission.key) as Permission[];
export const PERMISSION_GROUPS = ['Orders', 'Products', 'Shop'] as const;

export type JobKey = 'products' | 'orders' | 'chats' | 'manager' | 'custom';

export const JOBS: ReadonlyArray<{ key: Exclude<JobKey, 'custom'>; label: string; hint: string; permissions: Permission[] }> = [
  { key: 'products', label: 'Products', hint: 'Adds and edits products. New ones wait for your OK.', permissions: ['products_add', 'products_edit'] },
  { key: 'orders', label: 'Orders', hint: 'Records sales, packs orders and sends them out.', permissions: ['orders_view', 'orders_sell', 'orders_pack'] },
  { key: 'chats', label: 'Customer care', hint: 'Answers WhatsApp chats and looks up orders.', permissions: ['chats', 'orders_view'] },
  { key: 'manager', label: 'Manager', hint: 'Everything except discounts, the team and the settings.', permissions: PERMISSION_KEYS.filter((key) => key !== 'discounts') }
];

/** Some switches make no sense alone: someone who packs orders has to see them. */
const NEEDS: Partial<Record<Permission, Permission[]>> = {
  orders_sell: ['orders_view'],
  orders_pack: ['orders_view'],
  orders_money: ['orders_view'],
  orders_remove: ['orders_view'],
  products_publish: ['products_edit'],
  products_remove: ['products_edit']
};

/** Only real permissions, each once, with whatever they need, in the usual order. */
export function cleanPermissions(input: unknown): Permission[] {
  const wanted = new Set<Permission>();
  for (const entry of Array.isArray(input) ? input : []) {
    if (!(PERMISSION_KEYS as string[]).includes(entry)) continue;
    wanted.add(entry as Permission);
    NEEDS[entry as Permission]?.forEach((needed) => wanted.add(needed));
  }
  return PERMISSION_KEYS.filter((key) => wanted.has(key));
}

/** Flips one switch. Taking one away also takes away what cannot work without it. */
export function togglePermission(current: Permission[], key: Permission): Permission[] {
  if (!current.includes(key)) return cleanPermissions([...current, key]);
  return cleanPermissions(current.filter((entry) => entry !== key && !NEEDS[entry]?.includes(key)));
}

const same = (a: Permission[], b: Permission[]) => a.length === b.length && a.every((key) => b.includes(key));

/** The job whose switches these are, or "custom" once one was changed by hand. */
export function jobFor(permissions: Permission[]): JobKey {
  return JOBS.find((job) => same(cleanPermissions(job.permissions), permissions))?.key ?? 'custom';
}

export function jobLabel(permissions: Permission[]): string {
  return JOBS.find((job) => job.key === jobFor(permissions))?.label ?? 'Own mix';
}

/** Whoever is signed in, as every page and route sees them. Never carries the password or the session. */
export interface Staff {
  id: string;
  name: string;
  email: string;
  phone: string;
  isOwner: boolean;
  permissions: Permission[];
  /** The page tours they have had (lib/tours.ts). */
  tours: string[];
}

export function can(staff: Pick<Staff, 'isOwner' | 'permissions'> | null | undefined, permission: Permission): boolean {
  return Boolean(staff && (staff.isOwner || staff.permissions.includes(permission)));
}

export const canAny = (staff: Pick<Staff, 'isOwner' | 'permissions'> | null | undefined, permissions: Permission[]): boolean =>
  permissions.some((permission) => can(staff, permission));

export const roleLabel = (staff: Pick<Staff, 'isOwner' | 'permissions'>): string => (staff.isOwner ? 'Main admin' : jobLabel(staff.permissions));
