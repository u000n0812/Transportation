/**
 * 개발용 SAMPLE 데이터 (부산 기준 가상 데이터).
 * ⚠️ 실제 개인/업체/주소/전화번호/가격이 아니다. 운영 DB 에 실행 금지.
 * 데이터는 서비스 함수(주문→입고→예약→결제→배차→배송)를 실제로 거쳐 생성되므로
 * capacity·상태이력·감사로그가 서로 일관된다.
 */
import { and, eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import {
  customerFeedback,
  customers,
  deliverySlots,
  deliveryTeams,
  driverShifts,
  drivers,
  hubs,
  merchants,
  pricingRules,
  retentionPolicies,
  routeStops,
  routes,
  shipments,
  addresses,
  systemSettings,
  users,
  vehicles,
} from '../db/schema';
import { encryptPII, hashPassword, phoneHash, sha256 } from '../lib/crypto';
import { addDays, now, seoulDate, seoulDateTime, setClock } from '../lib/clock';
import { DEFAULT_SETTINGS, SETTING_DESCRIPTIONS, type SettingKey } from '../config/defaults';
import { SYSTEM_ACTOR, type Actor } from '../modules/audit/audit.service';
import { createOrder, createProduct, type ProductInput } from '../modules/merchants/merchant.service';
import { generateSlots } from '../modules/capacity/capacity.service';
import { createBooking, createHold, createQuote, saveSiteConditions } from '../modules/booking/booking.service';
import { confirmPayment, createPayment } from '../modules/payments/payment.service';
import { inspectShipment, markArrived } from '../modules/inbound/inbound.service';
import { planRoutes } from '../modules/dispatch/dispatch.service';
import { confirmRequestByOps } from '../modules/trips/trip.service';
import { runPayoutsJob } from '../modules/payouts/payout.service';
import { requestReplacement } from '../modules/trips/replacement.service';
import { requestPickup } from '../modules/inbound/pickup.service';
import { arriveStop, completeStop, failStop, startInstall, startRoute } from '../modules/driver/driver.service';
import { createClaim } from '../modules/claims/claim.service';
import type { SiteConditions } from '../db/schema';

export const DEMO_ACCOUNTS = {
  admin: 'admin@example.test',
  merchant: 'merchant@example.test',
  merchant2: 'merchant2@example.test',
  driver: 'driver@example.test',
  customer: 'customer@example.test',
};
/** 데모 고객의 예약 링크 토큰 (개발 전용, 고정값) */
export const DEMO_TOKENS = ['demo-booking-token-0001', 'demo-booking-token-0002', 'demo-booking-token-0003'];
export const DEMO_CUSTOMER_PHONE = '01000001111';

const SAMPLE_PRICING = [
  ['BASE_DELIVERY', '기본 배송비', 39000, 0, '건', false, '대형물품 기본 배송 1건'],
  ['DISTANCE', '거리 추가', 1000, 10, 'km', false, '거점→배송지 추정거리 중 무료 km 초과분'],
  ['SIZE_CLASS', '크기 추가', 5000, 2, 'capacity unit', false, '무료 unit 초과분'],
  ['WEIGHT', '중량 추가', 200, 50, 'kg', false, '무료 kg 초과분'],
  ['TIME_WINDOW', '시간대 지정비', 10000, 0, '건', false, '2~4시간 시간대 지정 (H1 검증)'],
  ['EVENING', '저녁 시간대 할증', 10000, 0, '건', false, '18시 이후 시간대'],
  ['WEEKEND', '주말 할증', 15000, 0, '건', false, '토/일 배송'],
  ['NO_ELEVATOR_STAIRS', '계단 작업비(예상)', 5000, 1, '층', true, '엘리베이터 없음/사용불가 시 무료층 초과분 — 현장 변경 가능'],
  ['LADDER_TRUCK', '사다리차(예상)', 80000, 0, '회', true, '현장 확인 후 확정'],
  ['EXTRA_WORKER', '추가 인력비', 30000, 1, '명', false, '기본 1인 초과 인원'],
  ['INSTALLATION', '설치비', 20000, 0, '개', false, '조립/설치'],
  ['WALL_MOUNT', '벽 고정', 15000, 0, '건', false, '전도방지 벽 고정'],
  ['FURNITURE_MOVE', '기존 가구 이동(예상)', 20000, 0, '건', true, '현장 변경 가능'],
  ['FURNITURE_DISPOSAL', '기존 가구 폐기(예상)', 30000, 0, '건', true, '폐기물 처리비 별도 가능'],
  ['STORAGE', '보관료', 2000, 7, '일', false, '무료 보관일 초과분'],
  ['REMOTE_AREA', '원거리 지역 할증', 5000, 0, '건', false, '원거리 구'],
  ['SPECIAL_HANDLING', '특수 취급', 5000, 0, '건', false, '파손 주의 상품'],
  ['MERCHANT_SUBSIDY', '판매사 배송비 지원', 0, 0, '건', false, '판매사 계약에 따른 할인'],
] as const;

const PRODUCTS: Array<[number, ProductInput]> = [
  [0, { merchantSku: 'SOFA-3P', productName: '3인 소파', category: 'FURNITURE', widthCm: 210, depthCm: 95, heightCm: 85, weightKg: 62, packageCount: 2, fragile: false, requiresInstallation: true, requiredWorkers: 2, vehicleClass: 'TRUCK_1T', capacityUnits: 3, handlingMinutes: 20, installMinutes: 15 }],
  [0, { merchantSku: 'TABLE-4P', productName: '4인 식탁', category: 'FURNITURE', widthCm: 140, depthCm: 80, heightCm: 75, weightKg: 38, packageCount: 2, fragile: false, requiresInstallation: true, requiredWorkers: 1, vehicleClass: 'TRUCK_1T', capacityUnits: 2, handlingMinutes: 15, installMinutes: 20 }],
  [0, { merchantSku: 'BOOKCASE-5', productName: '5단 책장', category: 'FURNITURE', widthCm: 80, depthCm: 30, heightCm: 180, weightKg: 35, packageCount: 1, fragile: false, requiresInstallation: true, requiredWorkers: 1, vehicleClass: 'VAN', capacityUnits: 2, handlingMinutes: 10, installMinutes: 25 }],
  [0, { merchantSku: 'WARDROBE-L', productName: '대형 장롱', category: 'FURNITURE', widthCm: 240, depthCm: 60, heightCm: 220, weightKg: 140, packageCount: 4, fragile: false, requiresInstallation: true, requiredWorkers: 2, vehicleClass: 'TRUCK_2_5T', capacityUnits: 5, handlingMinutes: 30, installMinutes: 60 }],
  [1, { merchantSku: 'MAT-Q', productName: '퀸 매트리스', category: 'MATTRESS', widthCm: 160, depthCm: 200, heightCm: 30, weightKg: 45, packageCount: 1, fragile: false, requiresInstallation: false, requiredWorkers: 1, vehicleClass: 'TRUCK_1T', capacityUnits: 2, handlingMinutes: 10, installMinutes: 0 }],
  [1, { merchantSku: 'MAT-K', productName: '킹 매트리스', category: 'MATTRESS', widthCm: 180, depthCm: 200, heightCm: 32, weightKg: 55, packageCount: 1, fragile: false, requiresInstallation: false, requiredWorkers: 2, vehicleClass: 'TRUCK_1T', capacityUnits: 3, handlingMinutes: 12, installMinutes: 0 }],
  [1, { merchantSku: 'MAT-S', productName: '싱글 매트리스', category: 'MATTRESS', widthCm: 100, depthCm: 200, heightCm: 25, weightKg: 25, packageCount: 1, fragile: false, requiresInstallation: false, requiredWorkers: 1, vehicleClass: 'VAN', capacityUnits: 1, handlingMinutes: 8, installMinutes: 0 }],
  [1, { merchantSku: 'BED-Q', productName: '퀸 침대 프레임', category: 'FURNITURE', widthCm: 170, depthCm: 215, heightCm: 40, weightKg: 70, packageCount: 3, fragile: false, requiresInstallation: true, requiredWorkers: 2, vehicleClass: 'TRUCK_1T', capacityUnits: 3, handlingMinutes: 15, installMinutes: 40 }],
  [2, { merchantSku: 'CABINET-3', productName: '3단 수납장', category: 'FURNITURE', widthCm: 90, depthCm: 45, heightCm: 110, weightKg: 32, packageCount: 1, fragile: false, requiresInstallation: true, requiredWorkers: 1, vehicleClass: 'VAN', capacityUnits: 2, handlingMinutes: 10, installMinutes: 20 }],
  [2, { merchantSku: 'CHAIR-D', productName: '식탁 의자', category: 'FURNITURE', widthCm: 45, depthCm: 50, heightCm: 85, weightKg: 6, packageCount: 1, fragile: false, requiresInstallation: false, requiredWorkers: 1, vehicleClass: 'VAN', capacityUnits: 1, handlingMinutes: 3, installMinutes: 0 }],
  [2, { merchantSku: 'DESK-L', productName: '사무용 책상', category: 'OFFICE', widthCm: 160, depthCm: 80, heightCm: 74, weightKg: 42, packageCount: 2, fragile: false, requiresInstallation: true, requiredWorkers: 1, vehicleClass: 'TRUCK_1T', capacityUnits: 2, handlingMinutes: 12, installMinutes: 25 }],
  [2, { merchantSku: 'GLASS-TBL', productName: '유리 거실 테이블', category: 'FURNITURE', widthCm: 120, depthCm: 60, heightCm: 45, weightKg: 30, packageCount: 1, fragile: true, requiresInstallation: false, requiredWorkers: 1, vehicleClass: 'VAN', capacityUnits: 2, handlingMinutes: 15, installMinutes: 0 }],
];

const ADDRESSES = [
  ['해운대구', '부산광역시 해운대구 가상해변로 101 (샘플)'],
  ['수영구', '부산광역시 수영구 샘플광안로 22 (샘플)'],
  ['남구', '부산광역시 남구 가상대연로 35 (샘플)'],
  ['부산진구', '부산광역시 부산진구 샘플서면로 48 (샘플)'],
  ['동래구', '부산광역시 동래구 가상온천로 12 (샘플)'],
  ['연제구', '부산광역시 연제구 샘플연산로 77 (샘플)'],
  ['사하구', '부산광역시 사하구 가상하단로 9 (샘플)'],
  ['북구', '부산광역시 북구 샘플덕천로 60 (샘플)'],
] as const;

const SITE_EASY: SiteConditions = {
  hasElevator: true,
  elevatorUsable: true,
  floor: 7,
  stairsWork: false,
  parkingAvailable: true,
  vehicleRestriction: false,
  ladderTruckLikely: false,
  moveExistingFurniture: false,
  disposeExistingFurniture: false,
  installationRequested: false,
  wallMount: false,
  accessRestrictedHours: null,
  notes: null,
};
const SITE_STAIRS: SiteConditions = { ...SITE_EASY, hasElevator: false, elevatorUsable: false, floor: 3, stairsWork: true, installationRequested: true };

/** 시계를 특정 서울 날짜/시각으로 고정 (seed 전용) */
function at(date: string, hhmm: string) {
  const d = seoulDateTime(date, hhmm);
  setClock(() => d);
}

async function ensureUser(email: string, role: (typeof users.$inferInsert)['role'], displayName: string, extra: Partial<typeof users.$inferInsert>, password: string) {
  const db = getDb();
  const [u] = await db
    .insert(users)
    .values({ email, role, displayName, passwordHash: await hashPassword(password), ...extra })
    .returning();
  return u!;
}

/** 고객 예약 플로우 전체 (현장조건 → 시간대 홀드 → 견적 → 예약 → mock 결제) */
/**
 * 고객 예약 신청 → (기사 확정) → (결제).
 * mode: 'paid' 기사 확정 + 결제 완료 / 'driver' 기사 확정까지 (결제 대기) / 'request' 신청만 (기사 확정 대기)
 */
async function customerBooks(token: string, date: string, windowStart: string, site: SiteConditions, mode: 'paid' | 'driver' | 'request' = 'paid') {
  const access = { token };
  await saveSiteConditions(access, null, site);
  const db = getDb();
  const ctx = (await db.select().from(deliverySlots).where(and(eq(deliverySlots.date, date), eq(deliverySlots.windowStart, windowStart)))).map((s) => s);
  const [row] = await db.select({ zone: addresses.zone }).from(shipments).innerJoin(addresses, eq(addresses.id, shipments.addressId)).where(eq(shipments.bookingTokenHash, sha256(token)));
  const slot = ctx.find((s) => s.zone === row!.zone)!;
  const hold = await createHold(access, null, slot.id);
  const quote = await createQuote(access, null, slot.id);
  const booking = await createBooking(access, null, { holdId: hold.holdId, quoteId: quote.quoteId });
  if (mode === 'request') return booking;
  // 기사 확정 (seed 는 운영자 대리 확정으로 첫 가능 팀에 배정)
  await confirmRequestByOps({ userId: null, role: 'ROLE_ADMIN' }, booking.id);
  if (mode === 'paid') {
    const p = await createPayment(access, null, { bookingId: booking.id, idempotencyKey: `seed-${booking.id}`, clientAmountKrw: booking.totalKrw });
    await confirmPayment(p.id, { access });
  }
  return booking;
}

export async function seed(opts: { log?: (m: string) => void } = {}): Promise<void> {
  const log = opts.log ?? (() => {});
  const db = getDb();
  const password = process.env.DEMO_PASSWORD ?? 'demo1234!';
  const realToday = seoulDate();
  try {
    // ---------------- 설정/가격/보관정책
    for (const k of Object.keys(DEFAULT_SETTINGS) as SettingKey[]) {
      await db.insert(systemSettings).values({ key: k, value: DEFAULT_SETTINGS[k] as unknown, description: SETTING_DESCRIPTIONS[k], isSample: true }).onConflictDoNothing();
    }
    for (const [code, label, amount, threshold, unit, fieldVariable, description] of SAMPLE_PRICING) {
      await db.insert(pricingRules).values({ code, label, amountKrw: amount, threshold, unitLabel: unit, fieldVariable, isSample: true, description }).onConflictDoNothing();
    }
    await db
      .insert(retentionPolicies)
      .values([
        { dataCategory: 'customer_contact', retentionDays: 365, action: 'ANONYMIZE', legalBasisNote: '가정값 — 전자상거래법상 계약/배송 기록 보존기간과 개인정보보호법 검토 필요' },
        { dataCategory: 'delivery_records', retentionDays: 1825, action: 'REVIEW', legalBasisNote: '가정값 — 거래기록 보존 의무 검토 필요' },
        { dataCategory: 'driver_location', retentionDays: 7, action: 'DELETE', legalBasisNote: '가정값 — 위치정보법 검토 필요' },
        { dataCategory: 'delivery_photos', retentionDays: 365, action: 'REVIEW', legalBasisNote: '가정값 — 분쟁 대응 기간 검토 필요' },
        { dataCategory: 'audit_logs', retentionDays: 730, action: 'REVIEW', legalBasisNote: '가정값 — 안전성 확보조치 기준(접속기록 보관) 검토 필요' },
      ])
      .onConflictDoNothing();

    // ---------------- 거점/판매사/차량/기사
    const [hub] = await db.insert(hubs).values({ code: 'BUSAN-01', name: '부산 공동 물류 거점 (샘플)', address: '부산광역시 사상구 가상물류로 1 (샘플)', lat: 35.1525, lng: 128.9915, storageCapacityUnits: 400 }).returning();
    const ms = await db
      .insert(merchants)
      .values([
        { code: 'M-SOFA', name: '샘플가구 (가상 판매사 A)', contactEmail: 'ops-a@example.test', contract: { subsidyKrwPerOrder: 0, merchantFeeKrwPerOrder: 3000 } },
        { code: 'M-MATT', name: '샘플매트리스 (가상 판매사 B)', contactEmail: 'ops-b@example.test', contract: { subsidyKrwPerOrder: 10000, merchantFeeKrwPerOrder: 3000 } },
        { code: 'M-LIVING', name: '샘플리빙 (가상 판매사 C)', contactEmail: 'ops-c@example.test', contract: { subsidyKrwPerOrder: 5000, merchantFeeKrwPerOrder: 3000 } },
      ])
      .returning();
    const vs = await db
      .insert(vehicles)
      .values([
        { name: '1톤 A (샘플)', vehicleType: 'TRUCK_1T', maxWeightKg: 1000, maxVolumeM3: 8, maxCapacityUnits: 16, homeHubId: hub!.id },
        { name: '2.5톤 B (샘플)', vehicleType: 'TRUCK_2_5T', maxWeightKg: 2500, maxVolumeM3: 16, maxCapacityUnits: 30, homeHubId: hub!.id },
        { name: '1톤 C (샘플)', vehicleType: 'TRUCK_1T', maxWeightKg: 1000, maxVolumeM3: 8, maxCapacityUnits: 16, homeHubId: hub!.id },
        { name: '탑차 D (샘플)', vehicleType: 'VAN', maxWeightKg: 600, maxVolumeM3: 5, maxCapacityUnits: 8, homeHubId: hub!.id },
      ])
      .returning();
    const ds = [];
    for (let i = 1; i <= 6; i++) {
      const phone = `0100000020${i}`;
      const [d] = await db
        .insert(drivers)
        .values({ name: `샘플기사 ${i}`, phoneEnc: encryptPII(phone), phoneLast4: phone.slice(-4), skills: i <= 3 ? ['DRIVE', 'INSTALL'] : ['ASSIST'], homeHubId: hub!.id })
        .returning();
      ds.push(d!);
    }
    // 근무/팀: 과거 8일 ~ 미래 14일. 팀 A: 기사1+기사4 / 팀 B: 기사2+기사5 / 팀 C: 기사3 / 팀 D: 기사6
    for (let off = -8; off <= 14; off++) {
      const date = addDays(realToday, off);
      // 근무 패턴 (샘플): 팀 A 오전조, 팀 B 중간조, 팀 C/D 오후조 → 18~21시 시간대를 실제로 커버
      const SHIFTS: Array<[string, string]> = [['08:00', '18:00'], ['09:00', '19:00'], ['11:30', '21:30'], ['08:00', '18:00'], ['09:00', '19:00'], ['11:30', '21:30']];
      for (const [i, d] of ds.entries()) await db.insert(driverShifts).values({ driverId: d.id, date, startTime: SHIFTS[i]![0], endTime: SHIFTS[i]![1] });
      await db.insert(deliveryTeams).values([
        { date, name: '팀 A', driverId: ds[0]!.id, assistantDriverId: ds[3]!.id, vehicleId: vs[0]!.id },
        { date, name: '팀 B', driverId: ds[1]!.id, assistantDriverId: ds[4]!.id, vehicleId: vs[1]!.id },
        { date, name: '팀 C', driverId: ds[2]!.id, vehicleId: vs[2]!.id },
        { date, name: '팀 D', driverId: ds[5]!.id, vehicleId: vs[3]!.id },
      ]);
    }

    // ---------------- 계정 (개발 전용)
    const [demoCustomer] = await db.insert(customers).values({ name: '데모고객', phoneEnc: encryptPII(DEMO_CUSTOMER_PHONE), phoneHash: phoneHash(DEMO_CUSTOMER_PHONE), phoneLast4: '1111' }).returning();
    await ensureUser(DEMO_ACCOUNTS.admin, 'ROLE_ADMIN', '데모 관리자', {}, password);
    await ensureUser(DEMO_ACCOUNTS.merchant, 'ROLE_MERCHANT', '샘플가구 담당자', { merchantId: ms[0]!.id }, password);
    await ensureUser(DEMO_ACCOUNTS.merchant2, 'ROLE_MERCHANT', '샘플매트리스 담당자', { merchantId: ms[1]!.id }, password);
    await ensureUser(DEMO_ACCOUNTS.driver, 'ROLE_DRIVER', '샘플기사 1', { driverId: ds[0]!.id }, password);
    await ensureUser(DEMO_ACCOUNTS.customer, 'ROLE_CUSTOMER', '데모고객', { customerId: demoCustomer!.id }, password);
    log('accounts ready');

    // ---------------- 상품
    const merchantActors: Actor[] = ms.map((m) => ({ userId: null, role: 'ROLE_MERCHANT', merchantId: m.id }));
    for (const [mi, p] of PRODUCTS) await createProduct(merchantActors[mi]!, p);

    // ---------------- 슬롯 (과거 7일 + 미래 14일)
    at(addDays(realToday, -8), '07:00');
    await generateSlots(SYSTEM_ACTOR, 23, 12);
    setClock(null);
    log('slots ready');

    const admin: Actor = { userId: null, role: 'ROLE_ADMIN' };
    let seq = 0;
    const order = async (mi: number, skus: Array<[string, number]>, addrIdx: number, eta: string | null, conf: 'LOW' | 'MEDIUM' | 'HIGH' | null, phone?: string, token?: string) => {
      seq++;
      const [, road] = ADDRESSES[addrIdx % ADDRESSES.length]!;
      return createOrder(
        SYSTEM_ACTOR,
        {
          merchantOrderNo: `SAMPLE-${ms[mi]!.code}-${String(seq).padStart(4, '0')}`,
          customerName: phone === DEMO_CUSTOMER_PHONE ? '데모고객' : `샘플고객${seq}`,
          customerPhone: phone ?? `0100000${String(3000 + seq).padStart(4, '0')}`,
          items: skus.map(([merchantSku, quantity]) => ({ merchantSku, quantity })),
          destination: { postalCode: '48000', roadAddress: road, detailAddress: `${100 + seq}동 ${seq}0${seq % 9}호 (샘플)` },
          inboundEta: eta,
          inboundEtaConfidence: conf,
          specialNotes: seq % 5 === 0 ? '공동현관 비밀번호는 고객 연락 후 안내 (샘플)' : null,
        },
        { merchantId: ms[mi]!.id, presetToken: token },
      );
    };
    const receive = async (shipmentId: string, ok = true) => {
      await markArrived(admin, shipmentId);
      await inspectShipment(admin, shipmentId, { result: ok ? 'OK' : 'DAMAGED', notes: ok ? null : '포장 모서리 파손 (샘플)', photoFileIds: [], mockPhoto: true, locationCode: `A-${String(seq).padStart(2, '0')}` });
    };
    const catalog: Array<[number, Array<[string, number]>]> = [
      [0, [['SOFA-3P', 1]]],
      [1, [['MAT-Q', 1]]],
      [2, [['CABINET-3', 1], ['CHAIR-D', 2]]],
      [0, [['TABLE-4P', 1]]],
      [1, [['BED-Q', 1], ['MAT-Q', 1]]],
      [2, [['DESK-L', 1]]],
      [0, [['BOOKCASE-5', 2]]],
      [1, [['MAT-S', 1]]],
      [2, [['GLASS-TBL', 1]]],
      [0, [['WARDROBE-L', 1]]],
    ];
    const windows = ['09:00', '12:00', '15:00', '18:00'];

    // ---------------- 1) 과거 배송 완료 8건 (KPI 이력)
    const pastIdx: Array<{ shipmentId: string; date: string }> = [];
    for (let i = 0; i < 8; i++) {
      const date = addDays(realToday, -7 + Math.floor(i / 2) * 2);
      at(addDays(date, -4), '10:00');
      const [mi, skus] = catalog[i % catalog.length]!;
      const o = await order(mi, skus, i, addDays(date, -3), 'HIGH');
      at(addDays(date, -3), '11:00');
      await receive(o.shipmentId);
      at(addDays(date, -2), '20:00');
      await customerBooks(o.bookingToken, date, windows[i % 4]!, i % 3 === 0 ? SITE_STAIRS : SITE_EASY);
      pastIdx.push({ shipmentId: o.shipmentId, date });
    }
    const pastDates = [...new Set(pastIdx.map((p) => p.date))];
    for (const date of pastDates) {
      at(addDays(date, -1), '17:00');
      await planRoutes(admin, date, 'plan');
      at(date, '08:00');
      const rs = await db.select().from(routes).where(eq(routes.date, date));
      for (const r of rs) {
        await startRoute(admin, r.id);
        const stops = await db.select().from(routeStops).where(eq(routeStops.routeId, r.id)).orderBy(routeStops.sequence);
        for (const [k, st] of stops.entries()) {
          const arrival = st.plannedArrivalAt ?? now();
          setClock(() => new Date(arrival.getTime() + ((k % 3) - 1) * 7 * 60_000));
          if (date === pastDates[1] && k === 0) {
            await arriveStop(admin, st.id);
            // 약속 시간대 시작 후 최소 대기 시간을 채운 뒤 부재 처리
            setClock(() => new Date(arrival.getTime() + 60 * 60_000));
            await failStop(admin, st.id, { reason: 'CUSTOMER_ABSENT', note: '연락 두절 (샘플)' });
            continue;
          }
          await arriveStop(admin, st.id);
          const [srow] = await db.select().from(shipments).where(eq(shipments.id, st.shipmentId));
          if (srow?.siteConditions?.installationRequested) await startInstall(admin, st.id);
          setClock(() => new Date(arrival.getTime() + (st.serviceMinutes + 5) * 60_000));
          await completeStop(admin, st.id, { receiverName: '본인', receiverConfirmed: true, itemsConfirmed: true, photoFileIds: [], mockPhoto: true, installationCompleted: Boolean(srow?.siteConditions?.installationRequested), notes: null });
        }
      }
    }
    setClock(null);
    // 만족도 + 클레임 1건
    for (const [i, p] of pastIdx.entries()) {
      await db.insert(customerFeedback).values({ shipmentId: p.shipmentId, npsScore: [10, 9, 8, 10, 6, 9, 10, 7][i]! }).onConflictDoNothing();
    }
    const delivered = await db.select({ id: shipments.id }).from(shipments).where(eq(shipments.status, 'DELIVERED'));
    if (delivered[0]) await createClaim(admin, { shipmentId: delivered[0].id, claimType: 'INSTALLATION_DAMAGE', description: '설치 중 벽면 긁힘 신고 (샘플)', damageStage: 'INSTALLATION', photoFileIds: [], mockPhoto: true });
    // 지난 배송의 기사 정산 (배송일 17시 경과 → 완료 건 지급, 실패 건 보류)
    await runPayoutsJob();
    log('history ready');

    // ---------------- 2) 오늘 배송 6건 (보관 → 예약 → 배차 PLANNED)
    const today = realToday;
    for (let i = 0; i < 6; i++) {
      at(addDays(today, -3), '10:00');
      const [mi, skus] = catalog[(i + 3) % catalog.length]!;
      const o = await order(mi, skus, i + 2, addDays(today, -2), 'HIGH');
      at(addDays(today, -2), '13:00');
      await receive(o.shipmentId);
      at(addDays(today, -1), '09:00');
      await customerBooks(o.bookingToken, today, windows[i % 4]!, i % 2 ? SITE_EASY : SITE_STAIRS);
    }
    at(addDays(today, -1), '17:00');
    await planRoutes(admin, today, 'plan');
    setClock(null);
    log('today routes ready');

    // ---------------- 3) 내일/모레 예약 5건 (일부 배차, 일부 미배차)
    for (let i = 0; i < 5; i++) {
      const date = addDays(today, 1 + (i % 2));
      at(addDays(today, -2), '10:00');
      const [mi, skus] = catalog[(i + 5) % catalog.length]!;
      const o = await order(mi, skus, i + 4, addDays(today, -1), 'HIGH');
      at(addDays(today, -1), '14:00');
      await receive(o.shipmentId);
      // 전날 18시 이후에는 내일 신청을 받지 않으므로 오늘 오전 기준으로 신청
      at(today, '09:00');
      // 내일: 1건 결제 완료, 2건은 기사 확정 대기(기사 운행 일정 보드 데모) / 모레: 기사 확정 후 결제 대기
      await customerBooks(o.bookingToken, date, windows[(i + 1) % 4]!, SITE_EASY, i === 0 ? 'paid' : i % 2 === 0 ? 'request' : 'driver');
    }
    await planRoutes(admin, addDays(today, 1), 'plan');
    // 기사 대체 요청 샘플: 모레 확정 운행의 1건을 기사 1이 다른 기사에게 넘기려는 상태 (날짜·시간 고정, 운영자 배정 또는 다른 기사 수락 대기)
    {
      const [st] = await db
        .select({ id: routeStops.id })
        .from(routeStops)
        .innerJoin(routes, eq(routes.id, routeStops.routeId))
        .where(and(eq(routes.date, addDays(today, 2)), eq(routeStops.kind, 'DELIVERY'), eq(routeStops.status, 'PENDING')))
        .limit(1);
      if (st) await requestReplacement(admin, { stopId: st.id, reason: '차량 정비 일정 (샘플)' });
    }
    log('upcoming bookings ready');

    // ---------------- 4) 보관 중 · 예약 대기 4건 (데모 고객 2건 포함)
    for (let i = 0; i < 4; i++) {
      at(addDays(today, -3), '10:00');
      const [mi, skus] = catalog[i % catalog.length]!;
      const demo = i < 2;
      const o = await order(mi, skus, i + 1, addDays(today, -2), 'HIGH', demo ? DEMO_CUSTOMER_PHONE : undefined, demo ? DEMO_TOKENS[i] : undefined);
      at(addDays(today, -1), '11:00');
      await receive(o.shipmentId);
    }
    setClock(null);

    // ---------------- 5) 입고 예정 3건 (HIGH/MEDIUM) — 1건은 입고 전 예약(provisional)
    const inb1 = await order(1, [['MAT-K', 1]], 3, addDays(today, 2), 'HIGH', DEMO_CUSTOMER_PHONE, DEMO_TOKENS[2]);
    void inb1;
    const inb2 = await order(0, [['SOFA-3P', 1]], 5, addDays(today, 3), 'MEDIUM');
    await customerBooks(inb2.bookingToken, addDays(today, 6), '12:00', SITE_EASY, 'request');
    const pu = await order(2, [['CABINET-3', 2]], 6, addDays(today, 1), 'HIGH');
    // 귀로 집하 샘플: 내일 판매사 출고지(해운대구)에서 배송 차량이 돌아오는 길에 싣고 거점 입고
    await requestPickup(admin, pu.shipmentId, { pickupDate: addDays(today, 1), windowStart: '12:00', windowEnd: '18:00', roadAddress: '부산광역시 해운대구 센텀중앙로 1 (샘플 출고지)', detailAddress: '샘플 창고 1층' });
    await planRoutes(admin, addDays(today, 1), 'plan');

    // ---------------- 6) 입고 미확정(LOW) 2건, 검수 대기 1건, 검수 파손 1건
    await order(0, [['TABLE-4P', 1]], 7, addDays(today, 5), 'LOW');
    await order(1, [['MAT-Q', 2]], 0, null, null);
    const arr = await order(2, [['DESK-L', 1]], 1, addDays(today, -1), 'HIGH');
    await markArrived(admin, arr.shipmentId);
    const dmg = await order(0, [['SOFA-3P', 1]], 2, addDays(today, -1), 'HIGH');
    await receive(dmg.shipmentId, false);
    log('inbound pipeline ready');
  } finally {
    setClock(null);
  }
}

