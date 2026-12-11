import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  serverExternalPackages: ['pg'],
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // 위치정보는 기본적으로 사용하지 않는다 (ADR-005).
          { key: 'Permissions-Policy', value: 'geolocation=(), camera=(), microphone=()' },
        ],
      },
      {
        // 기사 화면만 브라우저 위치 API 허용 (실제 전송은 LOCATION_TRACKING_MODE=live + 동의 + 진행 중 route 일 때만)
        source: '/driver/:path*',
        headers: [{ key: 'Permissions-Policy', value: 'geolocation=(self), camera=(self), microphone=()' }],
      },
      {
        source: '/driver',
        headers: [{ key: 'Permissions-Policy', value: 'geolocation=(self), camera=(self), microphone=()' }],
      },
    ];
  },
};

export default nextConfig;
