import { ADMIN_ICON_VARIANTS, type AdminIconVariant } from '@/lib/admin-app';
import { renderPwaIcon } from '@/lib/pwa-icon';

// Drawn once at build time: the icon is the same for everyone.
export const dynamicParams = false;

export function generateStaticParams() {
  return Object.keys(ADMIN_ICON_VARIANTS).map((variant) => ({ variant }));
}

export async function GET(_request: Request, { params }: RouteContext<'/admin/app-icon/[variant]'>) {
  const { variant } = await params;
  const icon = ADMIN_ICON_VARIANTS[variant as AdminIconVariant];
  if (!icon) return new Response('Not found', { status: 404 });

  return renderPwaIcon(icon.size, {
    badge: 'ADMIN',
    // A maskable icon is cropped to a circle (or squircle) by Android, so its
    // artwork stays inside the middle 80%.
    inset: icon.maskable ? 0.19 : 0.1,
    headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }
  });
}
