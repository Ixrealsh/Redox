'use client';

import { usePathname } from 'next/navigation';

/**
 * Shop chrome (nav, footer, bag) that has no place in the admin console:
 * there the console brings its own navigation, so customer links never show.
 */
export function StorefrontOnly({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return null;
  return children;
}
