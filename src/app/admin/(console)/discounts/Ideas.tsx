import Link from 'next/link';
import type { Idea, IdeaKey } from '@/lib/discount-ideas';
import { TagIcon, TruckIcon } from '@/components/ui/Icons';
import { BroomIcon, GiftIcon, NoteIcon, StepsIcon, SunIcon, TicketIcon, TrendIcon, WaveIcon } from '../../_ui/icons';
import styles from './Discounts.module.css';

const ICONS: Record<IdeaKey, typeof GiftIcon | typeof TruckIcon> = { each: TagIcon, bigger: TrendIcon, gift: GiftIcon, steps: StepsIcon, delivery: TruckIcon, welcome: WaveIcon, back: TicketIcon, weekend: SunIcon, slow: BroomIcon, blank: NoteIcon };

/** Good ways to start. Each one opens the form with everything filled in. */
export function Ideas({ ideas }: { ideas: Idea[] }) {
  return (
    <div className={styles.ideas} data-tour="discount-ideas">
      {ideas.map(({ key, title, why }) => {
        const Icon = ICONS[key];
        return <Link className={styles.idea} href={`/admin/discounts/new?idea=${key}`} key={key}><span className={styles.ideaIcon}><Icon size={21} /></span><span><b>{title}</b><small>{why}</small></span></Link>;
      })}
    </div>
  );
}
