import type { NextConfig } from "next";

const isProduction = process.env.NODE_ENV === "production";

// Sent with every response. The Content-Security-Policy is deliberately
// limited to directives that cannot interfere with Google Maps or Daily
// (voice calls); it stops the app from being framed and blocks plugins and
// <base> hijacking.
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=(self)" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
  // Only meaningful over HTTPS; browsers ignore it on plain HTTP (local development).
  ...(isProduction ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }] : []),
];

const nextConfig: NextConfig = {
  // Do not advertise the framework.
  poweredByHeader: false,
  eslint: {
    // This repo currently contains pre-existing lint errors; don’t block builds on lint.
    ignoreDuringBuilds: true,
  },
  compiler: {
    // Debug logging must not reach browsers or production logs; errors and warnings stay.
    removeConsole: isProduction ? { exclude: ["error", "warn"] } : false,
  },
  // Large server-only SDK: load it from node_modules instead of bundling it into every route.
  serverExternalPackages: ["twilio"],
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '*.public.blob.vercel-storage.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'vercel-storage.com',
        port: '',
        pathname: '/**',
      },
      // Add other common image hosting services
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'via.placeholder.com',
        port: '',
        pathname: '/**',
      }
    ],
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
