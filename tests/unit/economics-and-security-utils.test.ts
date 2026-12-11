import { describe, expect, it } from 'vitest';
import { unitEconomics } from '@/server/modules/kpi/kpi.service';
import { DEFAULT_SETTINGS } from '@/server/config/defaults';
import { decryptPII, encryptPII, hashPassword, phoneHash, verifyPassword } from '@/server/lib/crypto';
import { maskName, maskPhone, scrubObject, scrubText } from '@/server/lib/mask';

describe('unit economics', () => {
  it('공헌이익 = 매출 - 변동비 (설정값 기반, 정수)', () => {
    const ue = { ...DEFAULT_SETTINGS.unit_economics };
    const r = unitEconomics({ orders: 10, customerPaidKrw: 500000, merchantSubsidyKrw: 50000, merchantFeeKrw: 20000, routes: 2, helperRoutes: 1, routeKm: 100, storageUnitDays: 30 }, ue);
    expect(r.revenueKrw).toBe(570000);
    expect(r.contributionMarginKrw).toBe(r.revenueKrw - r.variableCostKrw);
    expect(Number.isInteger(r.variableCostKrw)).toBe(true);
    expect(r.revenuePerOrderKrw).toBe(57000);
  });
  it('비용 변수 변경이 결과에 반영된다', () => {
    const args = { orders: 1, customerPaidKrw: 100000, merchantSubsidyKrw: 0, merchantFeeKrw: 0, routes: 1, helperRoutes: 0, routeKm: 10, storageUnitDays: 0 };
    const a = unitEconomics(args, DEFAULT_SETTINGS.unit_economics);
    const b = unitEconomics(args, { ...DEFAULT_SETTINGS.unit_economics, vehicleKrwPerDay: DEFAULT_SETTINGS.unit_economics.vehicleKrwPerDay + 10000 });
    expect(b.variableCostKrw - a.variableCostKrw).toBe(10000);
  });
  it('주문 0건이어도 0 으로 나누지 않는다', () => {
    const r = unitEconomics({ orders: 0, customerPaidKrw: 0, merchantSubsidyKrw: 0, merchantFeeKrw: 0, routes: 0, helperRoutes: 0, routeKm: 0, storageUnitDays: 0 }, DEFAULT_SETTINGS.unit_economics);
    expect(r.revenuePerOrderKrw).toBe(0);
  });
});

describe('crypto / masking', () => {
  it('비밀번호 해시 검증', async () => {
    const h = await hashPassword('correct horse');
    expect(h).not.toContain('correct horse');
    expect(await verifyPassword('correct horse', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
  });
  it('PII 필드 암호화 왕복, 평문 미포함', () => {
    const enc = encryptPII('101동 1203호')!;
    expect(enc).not.toContain('1203');
    expect(decryptPII(enc)).toBe('101동 1203호');
    expect(encryptPII('a')).not.toBe(encryptPII('a')); // 랜덤 IV
  });
  it('전화번호 해시는 형식과 무관하게 동일', () => {
    expect(phoneHash('010-1234-5678')).toBe(phoneHash('01012345678'));
  });
  it('마스킹', () => {
    expect(maskPhone('01012345678')).toBe('010-****-5678');
    expect(maskName('홍길동')).toBe('홍*동');
    expect(scrubText('연락처 010-1234-5678 로 전화')).not.toContain('1234-5678');
    expect(JSON.stringify(scrubObject({ recipientPhone: '01012345678', nested: { detailAddress: '101동' }, ok: 1 }))).not.toMatch(/01012345678|101동/);
  });
});
