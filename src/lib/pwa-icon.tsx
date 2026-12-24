import { ImageResponse } from 'next/og';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

interface PwaIconOptions {
  /** A label under the mark, such as ADMIN, so the admin app is told apart at a glance. */
  badge?: string;
  /** Empty margin on each side, as a share of the icon (0.1 = 10%). */
  inset?: number;
  headers?: Record<string, string>;
}

/** Render the upgraded RD monogram with room for Android's maskable crop. */
export async function renderPwaIcon(size: number, { badge, inset = 0, headers }: PwaIconOptions = {}) {
  const logo = await readFile(join(process.cwd(), 'public', 'assets', 'icons', 'redoxlogo.png'));
  const logoSrc = `data:image/png;base64,${logo.toString('base64')}`;
  const art = size * (1 - inset * 2);
  return new ImageResponse(
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        width: '100%',
        height: '100%',
        background: '#080808'
      }}
    >
      <div style={{ display: 'flex', position: 'relative', width: art, height: art * 0.57, overflow: 'hidden' }}>
        {/* The transparent source also contains a wordmark. The clipped region is the RD mark only. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          alt="REDOXDESIGNX"
          height={art * 1.5 * 473 / 757}
          src={logoSrc}
          style={{ position: 'absolute', top: 0, left: -art * 0.25 }}
          width={art * 1.5}
        />
      </div>
      {badge && (
        <div
          style={{
            display: 'flex',
            marginTop: art * 0.05,
            padding: `${art * 0.025}px ${art * 0.08}px`,
            borderRadius: art,
            background: '#d72638',
            color: '#ffffff',
            fontSize: art * 0.13,
            letterSpacing: art * 0.018,
            lineHeight: 1.1
          }}
        >
          {badge}
        </div>
      )}
    </div>,
    { width: size, height: size, headers }
  );
}
