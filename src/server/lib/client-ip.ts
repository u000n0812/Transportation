import { env } from '../config/env';

/**
 * 클라이언트 IP 추출 (rate limit 키, 콘솔 IP allowlist, 감사로그 공용).
 *
 * X-Forwarded-For 는 "client, proxy1, proxy2" 순으로 쌓이며, 맨 앞 값은 클라이언트가 임의로 넣을 수 있다.
 * 따라서 앞에서부터 읽지 않고, 우리가 운영하는 프록시 수(TRUSTED_PROXY_HOPS)만큼 오른쪽에서 센 값을 쓴다.
 *   - hops=1 (기본): LB/리버스 프록시 1단. 프록시가 덧붙인 맨 오른쪽 값 = 프록시가 직접 본 접속 IP
 *   - hops=2: CDN → LB 처럼 2단
 * 프록시 없이 Next 서버가 직접 노출되면 Next 가 헤더가 없을 때만 소켓 주소를 채우므로 위조를 막을 수 없다.
 * 운영에서는 반드시 신뢰 프록시 뒤에 둔다 (docs/deployment.md).
 */
export function clientIpFromHeaders(h: { get(name: string): string | null }, hops: number = env().TRUSTED_PROXY_HOPS): string | null {
  const xff = h.get('x-forwarded-for');
  if (xff) {
    const parts = xff
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      const idx = Math.max(0, parts.length - Math.max(1, hops));
      return parts[idx];
    }
  }
  return h.get('x-real-ip')?.trim() || null;
}
