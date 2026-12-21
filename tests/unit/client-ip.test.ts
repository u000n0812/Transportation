import { describe, expect, it } from 'vitest';
import { clientIpFromHeaders } from '@/server/lib/client-ip';

describe('클라이언트 IP 추출 (rate limit 키)', () => {
  const h = (xff?: string, real?: string) => new Headers({ ...(xff ? { 'x-forwarded-for': xff } : {}), ...(real ? { 'x-real-ip': real } : {}) });
  it('프록시 1단: 클라이언트가 위조한 앞쪽 값이 아니라 프록시가 덧붙인 마지막 값을 쓴다', () => {
    expect(clientIpFromHeaders(h('10.0.0.1, 198.51.100.7'), 1)).toBe('198.51.100.7');
    expect(clientIpFromHeaders(h('198.51.100.7'), 1)).toBe('198.51.100.7');
  });
  it('프록시 2단: 오른쪽에서 두 번째 값', () => {
    expect(clientIpFromHeaders(h('1.2.3.4, 198.51.100.7, 203.0.113.9'), 2)).toBe('198.51.100.7');
  });
  it('헤더가 없으면 x-real-ip, 둘 다 없으면 null', () => {
    expect(clientIpFromHeaders(h(undefined, '203.0.113.5'), 1)).toBe('203.0.113.5');
    expect(clientIpFromHeaders(h(), 1)).toBeNull();
  });
});
