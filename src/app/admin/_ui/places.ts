import { ReceiptIcon, TruckIcon, TShirtIcon, WhatsappIcon } from '@/components/ui/Icons';
import { canAny, type Permission, type Staff } from '@/lib/staff-permissions';
import { ApproveIcon, GearIcon, HistoryIcon, HomeIcon, PercentIcon, PictureIcon, ReportIcon, TeamIcon, TextIcon } from './icons';

/** Every place in the admin, grouped by how often it is needed, and who may open it. */
export interface Place {
  href: string;
  label: string;
  icon: typeof HomeIcon | typeof ReceiptIcon;
  /** Any one of these opens it. 'owner': the main admin only. Nothing: everyone. */
  needs?: Permission[] | 'owner';
  /** Which waiting numbers (admin-home.ts) show beside it. */
  counts?: string[];
  /** Its number can wait, so it does not call for attention from behind "More". */
  calm?: true;
}

export const PRODUCT_PEOPLE: Permission[] = ['products_add', 'products_edit', 'products_publish', 'products_remove'];

export const GROUPS: Array<{ title: string; places: Place[] }> = [
  {
    title: 'Every day',
    places: [
      { href: '/admin', label: 'Home', icon: HomeIcon },
      { href: '/admin/orders', label: 'Orders', icon: ReceiptIcon, needs: ['orders_view'], counts: ['pack'] },
      { href: '/admin/products', label: 'Products', icon: TShirtIcon, needs: PRODUCT_PEOPLE, counts: ['fix'] },
      { href: '/admin/approvals', label: 'Approvals', icon: ApproveIcon, needs: ['products_publish'], counts: ['approve', 'price', 'go', 'learned'] },
      { href: '/admin/chats', label: 'WhatsApp', icon: WhatsappIcon, needs: ['chats'], counts: ['chats', 'go'] }
    ]
  },
  {
    title: 'Shop',
    places: [
      { href: '/admin/discounts', label: 'Discounts', icon: PercentIcon, needs: ['discounts'] },
      { href: '/admin/homepage', label: 'Homepage', icon: PictureIcon, needs: ['shop_look'] },
      { href: '/admin/delivery', label: 'Delivery', icon: TruckIcon, needs: ['delivery'] },
      { href: '/admin/texts', label: 'Text customers', icon: TextIcon, needs: ['texts'] }
    ]
  },
  {
    title: 'Team',
    places: [
      { href: '/admin/team', label: 'Team', icon: TeamIcon, needs: 'owner', counts: ['invites'], calm: true },
      { href: '/admin/activity', label: 'Activity', icon: HistoryIcon, needs: ['activity'] },
      { href: '/admin/report', label: 'Report', icon: ReportIcon, needs: ['figures'] },
      { href: '/admin/settings', label: 'Settings', icon: GearIcon }
    ]
  }
];

export const mayOpen = (staff: Staff, place: Place): boolean => !place.needs || (place.needs === 'owner' ? staff.isOwner : canAny(staff, place.needs));
export const isHere = (path: string, href: string): boolean => (href === '/admin' ? path === href : path === href || path.startsWith(`${href}/`));
