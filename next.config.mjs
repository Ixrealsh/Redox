/** @type {import('next').NextConfig} */
const nextConfig = {
  // Keep development output separate while using Vercel's expected production directory.
  distDir: process.env.NODE_ENV === 'development' ? '.next-dev' : '.next',
  reactStrictMode: true,
  poweredByHeader: false,
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
      },
      {
        protocol: 'https',
        hostname: 'res.cloudinary.com',
      }
    ],
  },
  async redirects() {
    return [
      { source: '/assets/icons/redoxlogo.jpg', destination: '/assets/icons/redoxlogo.png', permanent: true },
      { source: '/assets/images/logo/redox-mark.svg', destination: '/icon1?brand=2', permanent: true },
      { source: '/favicon.svg', destination: '/icon1?brand=2', permanent: true },
      { source: '/pre-order', destination: '/preorder', permanent: true }
    ];
  },
  async headers() {
    const csp = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-eval' 'unsafe-inline' https://js.paystack.co",
      "style-src 'self' 'unsafe-inline' https://paystack.com",
      "img-src 'self' data: blob: https://images.unsplash.com https://res.cloudinary.com",
      "font-src 'self' data:",
      // The SMS gateway is deliberately absent: connect-src governs browser fetches,
      // and reaching Hubtel from the client would mean shipping it our credentials.
      "connect-src 'self' https://api.cloudinary.com https://api.paystack.co https://checkout.paystack.com",
      // Relay Dispatch's live rider map, shown on the track-order page.
      "frame-src 'self' https://checkout.paystack.com https://js.paystack.co https://track.shabs.dev",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'"
    ].join('; ');

    return [
      {
        // Retired storefront worker: kept uncached so old installs pick up the version that removes itself.
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' }
        ]
      },
      {
        // The admin app's worker: never cached, so an update reaches phones on their next open.
        source: '/admin-sw.js',
        headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }]
      },
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          // Geolocation is allowed for this site only: checkout offers "find the
          // closest delivery place". The position never leaves the customer's device.
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' }
        ]
      }
    ];
  }
};

export default nextConfig;
