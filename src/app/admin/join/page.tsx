import type { Metadata } from 'next';
import { Join } from './Join';

export const metadata: Metadata = { title: 'Join the team' };

/** Where an invite link opens. The secret after the "#" never reaches the server with the page itself. */
export default function JoinPage() {
  return <Join />;
}
