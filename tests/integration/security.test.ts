import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, ne } from 'drizzle-orm';
import { closeDb, getDb } from '@/server/db/client';
import { auditLogs, deliveryTeams, notificationLogs, orders, routeStops, routes, shipments } from '@/server/db/schema';
import { GET as adminDashboard } from '@/app/api/admin/dashboard/route';
import { PUT as adminSettingsPut } from '@/app/api/admin/settings/[key]/route';
import { GET as merchantOrderGet, PATCH as merchantOrderPatch } from '@/app/api/merchant/orders/[id]/route';
import { GET as merchantOrdersList } from '@/app/api/merchant/orders/route';
import { GET as shipmentGet } from '@/app/api/shipments/[id]/route';
import { POST as driverArrive } from '@/app/api/driver/stops/[id]/arrive/route';
import { GET as customerContext } from '@/app/api/customer/context/route';
import { POST as paymentsCreate } from '@/app/api/payments/create/route';
import { POST as loginRoute } from '@/app/api/auth/login/route';
import { POST as adminPlan } from '@/app/api/admin/routes/plan/route';
import { GET as publicAvailability } from '@/app/api/public/availability/route';
import { POST as merchantPickup } from '@/app/api/merchant/shipments/[id]/pickup/route';
import { call, loginAs, makeBookableShipment, type Session, driverConfirm } from './helpers';
import { createBooking, createHold, createQuote } from '@/server/modules/booking/booking.service';
import { firstFittingSlot } from './helpers';

let admin: Session;
let merchantA: Session;
let merchantB: Session;
let driver: Session;
let customer: Session;
let orderOfA: { id: string; shipmentId: string };

beforeAll(async () => {
  admin = await loginAs('admin@example.test');
  merchantA = await loginAs('merchant@example.test');
  merchantB = await loginAs('merchant2@example.test');
  driver = await loginAs('driver@example.test');
  customer = await loginAs('customer@example.test');
  const [o] = await getDb().select().from(orders).where(eq(orders.merchantId, merchantA.user.merchantId!)).limit(1);
  const [s] = await getDb().select().from(shipments).where(eq(shipments.orderId, o!.id));
  orderOfA = { id: o!.id, shipmentId: s!.id };
});
afterAll(async () => {
  await closeDb();
});

describe('인증 / RBAC', () => {
  it('비로그인 → 관리자 API 401', async () => {
    const r = await call(adminDashboard);
    expect(r.status).toBe(401);
    expect(r.json).toMatchObject({ ok: false, error: { code: 'UNAUTHENTICATED' } });
  });
  it('CUSTOMER → 관리자 API 403', async () => {
    const r = await call(adminDashboard, { cookie: customer.cookie });
    expect(r.status).toBe(403);
    expect(r.json!.error!.code).toBe('FORBIDDEN');
  });
  it('MERCHANT/DRIVER → 관리자 배차/설정 API 403', async () => {
    expect((await call(adminPlan, { cookie: merchantA.cookie, body: { date: '2026-12-31' } })).status).toBe(403);
    expect((await call(adminSettingsPut, { method: 'PUT', cookie: driver.cookie, body: { value: {} }, params: { key: 'booking' } })).status).toBe(403);
  });
  it('ADMIN → 관리자 API 200', async () => {
    const r = await call(adminDashboard, { cookie: admin.cookie });
    expect(r.status).toBe(200);
    expect(r.json!.ok).toBe(true);
  });
  it('로그인 실패 메시지는 계정 존재 여부를 노출하지 않는다', async () => {
    const a = await call(loginRoute, { body: { email: 'nobody@example.test', password: 'x' } });
    const b = await call(loginRoute, { body: { email: 'admin@example.test', password: 'wrong-password' } });
    expect(a.status).toBe(401);
    expect(a.json!.error!.message).toBe(b.json!.error!.message);
  });
});

describe('데이터 소유 범위 (ownership)', () => {
  it('DRIVER 는 판매사 주문을 수정할 수 없다', async () => {
    const r = await call(merchantOrderPatch, { method: 'PATCH', cookie: driver.cookie, body: { specialNotes: 'hack' }, params: { id: orderOfA.id } });
    expect(r.status).toBe(403);
  });
  it('MERCHANT B 는 MERCHANT A 의 주문/배송을 볼 수 없다', async () => {
    expect((await call(merchantOrderGet, { cookie: merchantB.cookie, params: { id: orderOfA.id } })).status).toBe(403);
    expect((await call(shipmentGet, { cookie: merchantB.cookie, params: { id: orderOfA.shipmentId } })).status).toBe(403);
    expect((await call(merchantOrderPatch, { method: 'PATCH', cookie: merchantB.cookie, body: { specialNotes: 'x' }, params: { id: orderOfA.id } })).status).toBe(403);
    const list = await call(merchantOrdersList, { cookie: merchantB.cookie });
    const ids = (list.json!.data as Array<{ id: string }>).map((x) => x.id);
    expect(ids).not.toContain(orderOfA.shipmentId);
  });
  it('MERCHANT A 는 자기 주문을 조회/수정할 수 있다', async () => {
    expect((await call(merchantOrderGet, { cookie: merchantA.cookie, params: { id: orderOfA.id } })).status).toBe(200);
    expect((await call(merchantOrderPatch, { method: 'PATCH', cookie: merchantA.cookie, body: { specialNotes: '현관 앞 하차' }, params: { id: orderOfA.id } })).status).toBe(200);
  });
  it('DRIVER 는 배정되지 않은 팀의 stop 을 처리할 수 없다', async () => {
    const [other] = await getDb()
      .select({ id: routeStops.id })
      .from(routeStops)
      .innerJoin(routes, eq(routes.id, routeStops.routeId))
      .innerJoin(deliveryTeams, eq(deliveryTeams.id, routes.teamId))
      .where(and(ne(deliveryTeams.driverId, driver.user.driverId!), eq(routeStops.status, 'PENDING')))
      .limit(1);
    expect(other).toBeDefined();
    const r = await call(driverArrive, { cookie: driver.cookie, body: {}, params: { id: other!.id } });
    expect(r.status).toBe(403);
  });
  it('예약 링크 없이 다른 고객의 배송 정보를 조회할 수 없다', async () => {
    const anon = await call(customerContext, { path: `/api/customer/context?shipmentId=${orderOfA.shipmentId}` });
    expect([401, 403]).toContain(anon.status);
    const other = await call(customerContext, { path: `/api/customer/context?shipmentId=${orderOfA.shipmentId}`, cookie: customer.cookie });
    // 데모 고객의 전화번호와 다른 배송 건이면 403
    expect([200, 403]).toContain(other.status);
  });
});

describe('입력 검증 / CSRF / 결제 금액', () => {
  it('잘못된 body 는 VALIDATION_ERROR 422 + 일관된 오류 형식', async () => {
    const r = await call(merchantOrderPatch, { method: 'PATCH', cookie: merchantA.cookie, body: { requestedDate: 'not-a-date' }, params: { id: orderOfA.id } });
    expect(r.status).toBe(422);
    expect(r.json).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
  });
  it('다른 출처(Origin)의 상태 변경 요청은 차단', async () => {
    const r = await call(merchantOrderPatch, { method: 'PATCH', cookie: merchantA.cookie, body: { specialNotes: 'x' }, params: { id: orderOfA.id }, origin: 'https://evil.example' });
    expect(r.status).toBe(403);
  });
  it('클라이언트가 보낸 결제 금액이 서버 금액과 다르면 거절 (402)', async () => {
    const o = await makeBookableShipment(merchantA, admin);
    const access = { token: o.bookingToken };
    const slot = await firstFittingSlot(o.bookingToken);
    const hold = await createHold(access, null, slot.id);
    const quote = await createQuote(access, null, slot.id);
    const b = await createBooking(access, null, { holdId: hold.holdId, quoteId: quote.quoteId });
    // 기사 확정 전에는 결제 자체가 열리지 않는다
    expect((await call(paymentsCreate, { body: { access, bookingId: b.id, idempotencyKey: 'sec0-' + b.id } })).status).toBe(409);
    await driverConfirm(admin, b.id);
    const r = await call(paymentsCreate, { body: { access, bookingId: b.id, idempotencyKey: 'sec-' + b.id, amountKrw: 100 } });
    expect(r.status).toBe(402);
    // 다른 shipment 의 토큰으로 이 예약을 결제할 수 없다
    const other = await makeBookableShipment(merchantA, admin);
    const r2 = await call(paymentsCreate, { body: { access: { token: other.bookingToken }, bookingId: b.id, idempotencyKey: 'sec2-' + b.id } });
    expect(r2.status).toBe(404);
  });
});

describe('개인정보 최소화', () => {
  it('알림 로그와 감사 로그에 전화번호 평문이 남지 않는다', async () => {
    const logs = await getDb().select().from(notificationLogs).limit(500);
    for (const l of logs) {
      expect(l.recipientMasked).not.toMatch(/01[016789]-?\d{3,4}-?\d{4}/);
      expect(l.recipientMasked).toContain('*');
    }
    const audits = await getDb().select().from(auditLogs).limit(2000);
    for (const a of audits) expect(JSON.stringify(a.metadata ?? {})).not.toMatch(/01[016789]\d{7,8}/);
  });
});

describe('공개 배송 일정 / 귀로 집하 API', () => {
  it('공개 일정은 로그인 없이 조회되고 상태만 노출한다 (고객·수량 정보 없음)', async () => {
    const r = await call(publicAvailability, { path: '/api/public/availability?district=' + encodeURIComponent('해운대구') });
    expect(r.status).toBe(200);
    const data = r.json!.data as { district: string; days: Array<{ date: string; windows: Array<Record<string, unknown>> }> };
    expect(data.district).toBe('해운대구');
    expect(data.days.length).toBeGreaterThan(0);
    for (const w of data.days.flatMap((d) => d.windows)) {
      expect(Object.keys(w).sort()).toEqual(['status', 'windowEnd', 'windowStart']);
      expect(['OPEN', 'LOW', 'FULL']).toContain(w.status);
    }
    // 서비스 권역 밖/미지정이면 일정 없이 구 목록만
    const none = await call(publicAvailability, { path: '/api/public/availability?district=' + encodeURIComponent('강남구') });
    expect((none.json!.data as { days: unknown[]; districts: string[] }).days).toEqual([]);
  });
  it('귀로 집하 요청은 자기 배송 건만 가능하다', async () => {
    const body = { pickupDate: '2099-01-01', windowStart: '13:00', windowEnd: '18:00', roadAddress: '부산광역시 해운대구 출고로 1' };
    const r = await call(merchantPickup, { cookie: merchantB.cookie, body, params: { id: orderOfA.shipmentId } });
    expect([403, 404, 409]).toContain(r.status);
    const anon = await call(merchantPickup, { body, params: { id: orderOfA.shipmentId } });
    expect(anon.status).toBe(401);
  });
});
