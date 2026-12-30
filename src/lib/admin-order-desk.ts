import type { ActivityRow } from '@/lib/activity';
import { listActivity } from '@/lib/activity-db';
import { getAdminOrder, type AdminOrder } from '@/lib/admin-orders-db';
import { smsAllowed } from '@/lib/admin-settings';
import { getShopSettings } from '@/lib/admin-settings-db';
import { movable, quickOrder, type Movable, type QuickOrder } from '@/lib/order-steps';
import { whyNotEditable } from '@/lib/order-edit';
import { can, type Staff } from '@/lib/staff-permissions';

/** One order with everything a person may see and do, for the list where it opens and for its own page. */
export interface OrderDeskData {
  found: AdminOrder;
  history: ActivityRow[];
  move: Movable;
  quick: QuickOrder | null;
  may: { pack: boolean; money: boolean; remove: boolean; sell: boolean; /** Items, charges, discount and customer. */ edit: boolean };
  /** Said beside the items when nobody can change them. */
  fixed: string | null;
  /** Which texts to customers are switched on. */
  texts: { confirmed: boolean; sent: boolean };
}

export async function getOrderDesk(staff: Staff, id: string): Promise<OrderDeskData | null> {
  const found = /^\d{1,9}$/.test(id) ? await getAdminOrder(Number(id)) : null;
  if (!found) return null;
  const [history, settings] = await Promise.all([listActivity({ about: { kind: 'order', id: String(found.order.id) }, limit: 40 }), getShopSettings()]);
  return {
    found,
    history: history.rows,
    move: movable(found.order),
    quick: quickOrder(found.order),
    may: {
      pack: can(staff, 'orders_pack'), money: can(staff, 'orders_money'), remove: can(staff, 'orders_remove'), sell: can(staff, 'orders_sell'),
      // Whoever recorded a sale may fix it; anyone else's needs the payments switch.
      edit: !whyNotEditable(found.order) && (can(staff, 'orders_money') || (can(staff, 'orders_sell') && found.by.id === staff.id))
    },
    fixed: whyNotEditable(found.order),
    texts: { confirmed: smsAllowed(settings, 'confirmed'), sent: smsAllowed(settings, 'sent') }
  };
}
