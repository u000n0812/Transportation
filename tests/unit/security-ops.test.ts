import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, otpauthUri, totpAt, verifyTotp } from '@/server/auth/totp';
import { ipAllowed } from '@/server/auth/admin-security';
import { backoffMs } from '@/server/modules/jobs/queue';
import { previousPeriod } from '@/server/modules/settlements/settlement.service';
import { clientIpFromHeaders } from '@/server/lib/client-ip';

// RFC 6238 부록 B 테스트 벡터 (SHA1 secret = "12345678901234567890"), 8자리 값의 하위 6자리
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP (RFC 6238)', () => {
  it('base32 왕복 변환', () => {
    expect(RFC_SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(RFC_SECRET).toString()).toBe('12345678901234567890');
  });
  it('RFC 테스트 벡터와 일치', () => {
    expect(totpAt(RFC_SECRET, Math.floor(59 / 30))).toBe('287082');
    expect(totpAt(RFC_SECRET, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpAt(RFC_SECRET, Math.floor(1234567890 / 30))).toBe('005924');
    expect(totpAt(RFC_SECRET, Math.floor(2000000000 / 30))).toBe('279037');
  });
  it('±1 step 허용, 범위 밖/형식 오류 거부, 사용한 step 재사용 거부', () => {
    const at = new Date(1234567890 * 1000);
    const step = Math.floor(1234567890 / 30);
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step - 1), { at })).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step - 3), { at })).toBeNull();
    expect(verifyTotp(RFC_SECRET, '12345', { at })).toBeNull();
    expect(verifyTotp(RFC_SECRET, totpAt(RFC_SECRET, step), { at, lastStep: step })).toBeNull();
  });
  it('otpauth URI 형식', () => {
    expect(otpauthUri('admin@example.test', RFC_SECRET)).toMatch(/^otpauth:\/\/totp\/BigSlot%3Aadmin%40example\.test\?secret=GEZ.*&digits=6&period=30$/);
  });
});

describe('관리자 IP 허용 목록', () => {
  it('비어 있으면 제한 없음', () => expect(ipAllowed('1.2.3.4', '')).toBe(true));
  it('정확한 IP / CIDR / IPv4-mapped IPv6', () => {
    const list = '10.0.0.0/8, 203.0.113.7';
    expect(ipAllowed('10.20.30.40', list)).toBe(true);
    expect(ipAllowed('203.0.113.7', list)).toBe(true);
    expect(ipAllowed('::ffff:10.1.1.1', list)).toBe(true);
    expect(ipAllowed('203.0.113.8', list)).toBe(false);
    expect(ipAllowed('11.0.0.1', list)).toBe(false);
    expect(ipAllowed(null, list)).toBe(false);
  });
});

describe('운영 유틸', () => {
  it('job 재시도 backoff 는 지수 증가 후 1시간 상한', () => {
    expect(backoffMs(1)).toBe(30_000);
    expect(backoffMs(2)).toBe(60_000);
    expect(backoffMs(20)).toBe(3_600_000);
  });
  it('전월 정산 기간', () => {
    expect(previousPeriod('2026-12-11')).toBe('2026-11');
    expect(previousPeriod('2027-01-02')).toBe('2026-12');
  });
});

describe('클라이언트 IP 추출 (신뢰 프록시)', () => {
  const h = (xff?: string, real?: string) => new Headers({ ...(xff ? { 'x-forwarded-for': xff } : {}), ...(real ? { 'x-real-ip': real } : {}) });
  it('프록시 1단: 클라이언트가 위조한 앞쪽 값이 아니라 프록시가 덧붙인 마지막 값을 쓴다', () => {
    expect(clientIpFromHeaders(h('10.0.0.1, 198.51.100.7'), 1)).toBe('198.51.100.7');
    expect(clientIpFromHeaders(h('198.51.100.7'), 1)).toBe('198.51.100.7');
  });
  it('프록시 2단(CDN → LB): 오른쪽에서 두 번째 값', () => {
    expect(clientIpFromHeaders(h('1.2.3.4, 198.51.100.7, 203.0.113.9'), 2)).toBe('198.51.100.7');
  });
  it('단수가 항목 수보다 크면 맨 앞 값, 헤더가 없으면 x-real-ip, 둘 다 없으면 null', () => {
    expect(clientIpFromHeaders(h('198.51.100.7'), 3)).toBe('198.51.100.7');
    expect(clientIpFromHeaders(h(undefined, '203.0.113.5'), 1)).toBe('203.0.113.5');
    expect(clientIpFromHeaders(h(), 1)).toBeNull();
  });
});
