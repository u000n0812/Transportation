import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { closeDb, getDb } from '@/server/db/client';
import { bookings, deliveryTeams, jobs, returnPickups, routeStops, routes, settlementLines, shipments, users } from '@/server/db/schema';
import { resetEnvCache } from '@/server/config/env';
import { hashPassword } from '@/server/lib/crypto';
import { AppError } from '@/server/lib/errors';
import { confirmSettlement, generateSettlement, getSettlement, listSettlements, markInvoiced, settlementCsv } from '@/server/modules/settlements/settlement.service';
import { cancelReturnPickup, completeReturn, listReturnPickupSlots, markPickedUp, requestReturn, scheduleReturnPickup, startHubReturn } from '@/server/modules/returns/return.service';
import { assignShipmentToTeam, getDispatchBoard, planRoutes, reorderStop, transferStop } from '@/server/modules/dispatch/dispatch.service';
import { rateLimitHit, purgeExpiredRateLimitBuckets } from '@/server/auth/rate-limit';
import { claimNext, enqueue, runOne, scheduleRecurring } from '@/server/modules/jobs/queue';
import { beginMfaSetup, enableMfa } from '@/server/auth/admin-security';
import { arriveStop, completeStop, failStop, startInstall } from '@/server/modules/driver/driver.service';
import { currentStep, totpAt } from '@/server/auth/totp';
import { actorFromUser, login } from '@/server/auth/session';
import { POST as loginRoute } from '@/app/api/auth/login/route';
import { GET as dashboardRoute } from '@/app/api/admin/dashboard/route';
import { GET as mfaStatusRoute } from '@/app/api/auth/mfa/route';
import { POST as adminShipmentRoute } from '@/app/api/admin/shipments/[id]/route';
import { POST as returnsRoute } from '@/app/api/returns/[shipmentId]/route';
import { GET as merchantSettlementCsv } from '@/app/api/merchant/settlements/[id]/csv/route';
import { bookAndPay, call, loginAs, makeBookableShipment, PASSWORD, uniq, type Session } from './helpers';
import { slotRow } from './helpers';

let merchant: Session;
let merchant2: Session;
let admin: Session;

beforeAll(async () => {
  merchant = await loginAs('merchant@example.test');
  merchant2 = await loginAs('merchant2@example.test');
  admin = await loginAs('admin@example.test');
});
afterEach(() => {
  for (const k of ['ADMIN_IP_ALLOWLIST', 'ADMIN_2FA_REQUIRED', 'RATE_LIMIT_STORE', 'ROUTING_PROVIDER']) delete process.env[k];
  resetEnvCache();
});
afterAll(async () => {
  await closeDb();
});

/** 예약·결제 후 배송 완료 상태로 만든다 (정산/반품 테스트 준비용: 배송 과정은 dispatch-driver 테스트에서 검증) */
async function deliveredShipment(at: string) {
  const o = await makeBookableShipment(merchant, admin);
  const { bookingId } = await bookAndPay(o.bookingToken);
  await getDb().update(shipments).set({ status: 'DELIVERED', deliveredAt: new Date(at) }).where(eq(shipments.id, o.shipmentId));
  await getDb().update(bookings).set({ status: 'COMPLETED' }).where(eq(bookings.id, bookingId));
  return { ...o, bookingId };
}

describe('판매사 월별 정산', () => {
  const period = '2020-01'; // seed 와 겹치지 않는 과거 기간
  it('초안 생성 → 확정 → 청구, 확정 후 재계산 불가, 판매사는 확정분만 조회', async () => {
    const a = await deliveredShipment('2020-01-10T03:00:00Z');
    const b = await deliveredShipment('2020-01-31T16:30:00Z'); // KST 2/1 01:30 → 2월 정산
    const draft = await generateSettlement(admin.actor, merchant.user.merchantId!, period);
    expect(draft.status).toBe('DRAFT');
    const detail = await getSettlement(admin.actor, draft.id);
    const codes = detail.lines.map((l) => l.shipmentId);
    expect(codes).toContain(a.shipmentId);
    expect(codes).not.toContain(b.shipmentId);
    expect(draft.merchantFeeKrw).toBe(3000 * draft.deliveredCount);
    expect(draft.merchantBillKrw).toBe(draft.merchantSubsidyKrw + draft.merchantFeeKrw);
    expect(draft.customerPaidKrw).toBeGreaterThan(0);

    // 판매사는 DRAFT 를 볼 수 없다
    expect((await listSettlements(merchant.actor)).some((r) => r.s.id === draft.id)).toBe(false);
    await expect(getSettlement(merchant.actor, draft.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // 재계산은 같은 건을 중복 포함하지 않는다
    const again = await generateSettlement(admin.actor, merchant.user.merchantId!, period);
    expect(again.deliveredCount).toBe(draft.deliveredCount);

    await confirmSettlement(admin.actor, draft.id);
    await expect(generateSettlement(admin.actor, merchant.user.merchantId!, period)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await listSettlements(merchant.actor)).some((r) => r.s.id === draft.id)).toBe(true);
    // 다른 판매사는 볼 수 없다
    await expect(getSettlement(merchant2.actor, draft.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const r403 = await call(merchantSettlementCsv, { cookie: merchant2.cookie, params: { id: draft.id } });
    expect(r403.status).toBe(404);

    const { csv } = await settlementCsv(merchant.actor, draft.id);
    expect(csv.split('\n')[0]).toContain('merchant_bill_krw');
    expect(csv).not.toMatch(/010-?\d{4}/); // 고객 전화번호 미포함
    expect(csv).not.toContain('테스트고객');
    expect((await markInvoiced(admin.actor, draft.id)).status).toBe('INVOICED');

    // 한 배송 건은 한 정산서에만
    const dup = await getDb().select().from(settlementLines).where(eq(settlementLines.shipmentId, a.shipmentId));
    expect(dup).toHaveLength(1);
  });
});

describe('반품/회수', () => {
  it('배송 완료 건: 요청 → 회수 일정(capacity 예약) → 취소(반환) → 재예약 → 회수 → 인계 완료', async () => {
    const d = await deliveredShipment(new Date().toISOString());
    await expect(requestReturn(merchant2.actor, d.shipmentId, '단순 변심')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const req = await requestReturn(merchant.actor, d.shipmentId, '단순 변심');
    expect(req).toMatchObject({ status: 'RETURN_REQUESTED', pickupNeeded: true });

    const { slots } = await listReturnPickupSlots(merchant.actor, d.shipmentId);
    const slot = slots.find((s) => s.fits)!;
    expect(slot).toBeDefined();
    const before = await slotRow(slot.id);
    const p = await scheduleReturnPickup(merchant.actor, d.shipmentId, slot.id);
    const [sh] = await getDb().select().from(shipments).where(eq(shipments.id, d.shipmentId));
    expect((await slotRow(slot.id)).reservedUnits).toBe(before.reservedUnits + sh!.totalCapacityUnits);
    await expect(scheduleReturnPickup(merchant.actor, d.shipmentId, slot.id)).rejects.toMatchObject({ code: 'CONFLICT' });

    await cancelReturnPickup(merchant.actor, p.id);
    expect((await slotRow(slot.id)).reservedUnits).toBe(before.reservedUnits);

    const p2 = await scheduleReturnPickup(admin.actor, d.shipmentId, slot.id);
    // 판매사는 운영 처리(회수 완료/인계)를 할 수 없다
    const denied = await call(returnsRoute, { cookie: merchant.cookie, params: { shipmentId: d.shipmentId }, body: { action: 'complete' } });
    expect(denied.status).toBe(403);
    await markPickedUp(admin.actor, p2.id);
    await completeReturn(admin.actor, d.shipmentId);
    const [after] = await getDb().select().from(shipments).where(eq(shipments.id, d.shipmentId));
    expect(after!.status).toBe('RETURNED');
    const [pk] = await getDb().select().from(returnPickups).where(eq(returnPickups.id, p2.id));
    expect(pk!.status).toBe('COMPLETED');
  });

  it('거점 보관 건: 방문 회수 없이 반출, 회수 일정 불가', async () => {
    const o = await makeBookableShipment(merchant, admin);
    await requestReturn(admin.actor, o.shipmentId, '판매사 요청');
    const r = await listReturnPickupSlots(admin.actor, o.shipmentId);
    expect(r.slots).toHaveLength(0);
    expect(r.blockers.join()).toContain('거점');
    await startHubReturn(admin.actor, o.shipmentId);
    await completeReturn(admin.actor, o.shipmentId);
    const [s] = await getDb().select().from(shipments).where(eq(shipments.id, o.shipmentId));
    expect(s!.status).toBe('RETURNED');
  });

  it('활성 예약이 있으면 반품 요청 불가, 수동 상태 변경으로 반품 상태 우회 불가', async () => {
    const o = await makeBookableShipment(merchant, admin);
    await bookAndPay(o.bookingToken);
    await expect(requestReturn(merchant.actor, o.shipmentId, '변심')).rejects.toMatchObject({ code: 'CONFLICT' });
    const r = await call(adminShipmentRoute, { cookie: admin.cookie, params: { id: o.shipmentId }, body: { action: 'transition', to: 'RETURN_REQUESTED', reason: '우회 시도' } });
    expect(r.status).toBe(409);
  });
});

describe('드래그앤드롭 배차 (서버 동작)', () => {
  it('같은 팀 내 순서 변경, 다른 팀 이동, 실패 시 원래 배정 유지', async () => {
    const x = await makeBookableShipment(merchant, admin);
    const y = await makeBookableShipment(merchant, admin);
    const bx = await bookAndPay(x.bookingToken, '09:00');
    await bookAndPay(y.bookingToken, undefined, bx.slot.date);
    const date = bx.slot.date;
    const board = await getDispatchBoard(date);
    const usable = board.teams.filter((t) => t.shift && t.vehicleActive && (!t.route || t.route.status === 'PLANNED'));
    expect(usable.length).toBeGreaterThanOrEqual(2);
    const [t1, t2] = usable as [(typeof usable)[number], (typeof usable)[number]];
    await assignShipmentToTeam(admin.actor, x.shipmentId, t1.teamId, true);
    await assignShipmentToTeam(admin.actor, y.shipmentId, t1.teamId, true);
    const stopOf = async (shipmentId: string) => (await getDb().select().from(routeStops).where(and(eq(routeStops.shipmentId, shipmentId), eq(routeStops.status, 'PENDING'))))[0]!;

    const sy = await stopOf(y.shipmentId);
    await reorderStop(admin.actor, sy.id, 0);
    const ordered = await getDb().select().from(routeStops).where(and(eq(routeStops.routeId, sy.routeId), eq(routeStops.status, 'PENDING'))).orderBy(routeStops.sequence);
    expect(ordered[0]!.shipmentId).toBe(y.shipmentId);

    // 다른 날짜 팀으로 이동 시도 → 실패하고 원래 배정 유지 (원자성)
    const [otherDay] = await getDb().select().from(deliveryTeams).where(ne(deliveryTeams.date, date)).limit(1);
    await expect(transferStop(admin.actor, sy.id, otherDay!.id, true)).rejects.toBeInstanceOf(AppError);
    expect((await stopOf(y.shipmentId)).id).toBe(sy.id);

    const moved = await transferStop(admin.actor, sy.id, t2.teamId, true);
    const [r2] = await getDb().select().from(routes).where(eq(routes.id, moved.routeId));
    expect(r2!.teamId).toBe(t2.teamId);
    const [s] = await getDb().select().from(shipments).where(eq(shipments.id, y.shipmentId));
    expect(s!.status).toBe('ALLOCATED');
  });
});

describe('OR-Tools 엔진 연동 (ROUTING_PROVIDER=ortools)', () => {
  it('자동 배차가 OR-Tools(또는 실패 시 사유를 남긴 heuristic)로 계획된다', async () => {
    const o = await makeBookableShipment(merchant, admin);
    const { slot } = await bookAndPay(o.bookingToken, '12:00');
    process.env.ROUTING_PROVIDER = 'ortools';
    resetEnvCache();
    const r = await planRoutes(admin.actor, slot.date, 'plan');
    expect(['ortools', 'heuristic']).toContain(r.engine);
    if (r.engine === 'heuristic') expect(r.warnings.join()).toContain('OR-Tools');
    const [s] = await getDb().select().from(shipments).where(eq(shipments.id, o.shipmentId));
    expect(['ALLOCATED', 'BOOKED']).toContain(s!.status);
  });
});

describe('DB 공유 rate limit (RATE_LIMIT_STORE=db)', () => {
  it('동시 요청에서도 한도만큼만 허용하고 창이 지나면 초기화', async () => {
    process.env.RATE_LIMIT_STORE = 'db';
    resetEnvCache();
    const key = uniq('rl');
    const results = await Promise.all(Array.from({ length: 10 }, () => rateLimitHit(key, 5, 60_000)));
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    const short = uniq('rl-short');
    await rateLimitHit(short, 1, 50);
    expect((await rateLimitHit(short, 1, 50)).allowed).toBe(false);
    await new Promise((r) => setTimeout(r, 80));
    expect((await rateLimitHit(short, 1, 50)).allowed).toBe(true);
    await new Promise((r) => setTimeout(r, 80));
    expect(await purgeExpiredRateLimitBuckets()).toBeGreaterThanOrEqual(1);
  });
});

describe('PostgreSQL job queue', () => {
  it('dedupe, SKIP LOCKED 동시 claim, 재시도/실패 처리, 주기 작업 적재', async () => {
    await getDb().update(jobs).set({ status: 'DONE' }).where(inArray(jobs.status, ['PENDING', 'RUNNING']));
    const key = uniq('dedupe');
    expect(await enqueue('purge_rate_limits', {}, { dedupeKey: key })).toBe(true);
    expect(await enqueue('purge_rate_limits', {}, { dedupeKey: key })).toBe(false);
    expect(await runOne()).toBe('done');
    expect(await enqueue('purge_rate_limits', {}, { dedupeKey: key })).toBe(true); // 완료 후에는 다시 적재 가능
    expect(await runOne()).toBe('done');

    for (let i = 0; i < 5; i++) await enqueue('purge_rate_limits');
    const claimed = (await Promise.all(Array.from({ length: 10 }, () => claimNext()))).filter(Boolean);
    expect(new Set(claimed.map((j) => j!.id)).size).toBe(5);
    await getDb().update(jobs).set({ status: 'DONE' }).where(inArray(jobs.id, claimed.map((j) => j!.id)));

    const [retry] = await getDb().insert(jobs).values({ type: 'no_such_job', maxAttempts: 2 }).returning();
    expect(await runOne()).toBe('failed'); // 알 수 없는 type 은 재시도 없이 실패
    const [r1] = await getDb().select().from(jobs).where(eq(jobs.id, retry!.id));
    expect(r1!.status).toBe('FAILED');
    expect(r1!.lastError).toContain('unknown job type');

    const queued = await scheduleRecurring(new Date('2026-03-02T08:00:00Z')); // KST 3/2 17시
    expect(queued).toEqual(expect.arrayContaining(['expire_holds', 'day_before:2026-03-03', 'settlement:2026-02']));
    expect(await scheduleRecurring(new Date('2026-03-02T08:00:00Z'))).toEqual([]); // 중복 적재 없음
    await getDb().update(jobs).set({ status: 'DONE' }).where(inArray(jobs.status, ['PENDING', 'RUNNING']));
  });
});

describe('관리자 보안: 2단계 인증 + IP 허용 목록', () => {
  async function newAdmin() {
    const email = `${uniq('sec')}@example.test`;
    const [u] = await getDb()
      .insert(users)
      .values({ email, passwordHash: await hashPassword(PASSWORD), role: 'ROLE_ADMIN', displayName: '보안테스트' })
      .returning();
    return u!;
  }

  it('TOTP 등록 후 로그인에 코드 필요, 틀린 코드/재사용 코드 거부', async () => {
    const u = await newAdmin();
    const r0 = await login(u.email, PASSWORD, '127.0.0.1');
    const actor = actorFromUser(r0.user);
    const { secret, qrDataUrl } = await beginMfaSetup(actor);
    expect(qrDataUrl.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect(Buffer.from(qrDataUrl.split(',')[1]!, 'base64').toString()).toContain('<svg');
    await enableMfa(actor, totpAt(secret, currentStep()));
    await expect(login(u.email, PASSWORD, '127.0.0.1')).rejects.toMatchObject({ code: 'MFA_REQUIRED' });
    const viaApi = await call(loginRoute, { body: { email: u.email, password: PASSWORD } });
    expect(viaApi.status).toBe(401);
    expect(viaApi.json?.error?.code).toBe('MFA_REQUIRED');
    await expect(login(u.email, PASSWORD, '127.0.0.1', '000000')).rejects.toMatchObject({ code: 'MFA_REQUIRED' });
    const next = totpAt(secret, currentStep() + 1);
    const ok = await login(u.email, PASSWORD, '127.0.0.1', next);
    expect(ok.user.mfaEnrolled).toBe(true);
    await expect(login(u.email, PASSWORD, '127.0.0.1', next)).rejects.toMatchObject({ code: 'MFA_REQUIRED' }); // 재사용 거부
    // 비밀번호가 틀리면 MFA 단계 노출 없이 일반 오류
    await expect(login(u.email, 'wrong-password', '127.0.0.1')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('ADMIN_2FA_REQUIRED=true: 미등록 관리자는 등록 API 외 관리 API 사용 불가', async () => {
    const u = await newAdmin();
    process.env.ADMIN_2FA_REQUIRED = 'true';
    resetEnvCache();
    const s = await login(u.email, PASSWORD, '127.0.0.1');
    const cookie = `bs_session=${s.token}`;
    const blocked = await call(dashboardRoute, { cookie });
    expect(blocked.status).toBe(403);
    expect(blocked.json?.error?.code).toBe('MFA_ENROLLMENT_REQUIRED');
    expect((await call(mfaStatusRoute, { cookie })).status).toBe(200);
    // 판매사 등 비관리 계정은 영향 없음
    expect((await login('merchant@example.test', PASSWORD, '127.0.0.1')).user.role).toBe('ROLE_MERCHANT');
  });

  it('ADMIN_IP_ALLOWLIST: 허용 외 IP 의 관리자 로그인/API 차단, 판매사는 영향 없음', async () => {
    process.env.ADMIN_IP_ALLOWLIST = '10.0.0.0/8';
    resetEnvCache();
    await expect(login('admin@example.test', PASSWORD, '127.0.0.1')).rejects.toMatchObject({ code: 'IP_NOT_ALLOWED' });
    expect((await login('admin@example.test', PASSWORD, '10.1.2.3')).user.role).toBe('ROLE_ADMIN');
    const r = await call(dashboardRoute, { cookie: admin.cookie });
    expect(r.status).toBe(403);
    expect(r.json?.error?.code).toBe('IP_NOT_ALLOWED');
    expect((await login('merchant@example.test', PASSWORD, '127.0.0.1')).user.role).toBe('ROLE_MERCHANT');
  });
});


describe('반품 회수 배차 (route stop kind=PICKUP)', () => {
  const db = () => getDb();
  async function scheduledPickup() {
    const d = await deliveredShipment(new Date().toISOString());
    await requestReturn(merchant.actor, d.shipmentId, '단순 변심');
    const { slots } = await listReturnPickupSlots(admin.actor, d.shipmentId);
    const slot = slots.find((s) => s.fits)!;
    expect(slot).toBeDefined();
    const pickup = await scheduleReturnPickup(admin.actor, d.shipmentId, slot.id);
    return { ...d, pickup, slot };
  }
  const activeStop = async (pickupId: string) =>
    (await db().select().from(routeStops).where(and(eq(routeStops.returnPickupId, pickupId), inArray(routeStops.status, ['PENDING', 'ARRIVED', 'INSTALLING']))))[0];
  const shipmentStatus = async (id: string) => (await db().select({ s: shipments.status }).from(shipments).where(eq(shipments.id, id)))[0]!.s;
  const proof = { receiverName: '인계자', receiverConfirmed: true as const, photoFileIds: [], installationCompleted: false };

  it('자동 계획에 회수 stop 이 포함되고, 기사가 도착 → 회수 완료하면 RETURNING', async () => {
    const x = await scheduledPickup();
    const plan = await planRoutes(admin.actor, x.pickup.pickupDate, 'plan');
    const st = await activeStop(x.pickup.id);
    expect(st, JSON.stringify(plan.unassigned)).toBeDefined();
    expect(st!.kind).toBe('PICKUP');
    expect(st!.bookingId).toBeNull();
    expect(plan.pickups).toBeGreaterThanOrEqual(1);
    expect(await shipmentStatus(x.shipmentId)).toBe('RETURN_REQUESTED'); // 회수 건은 배송 상태로 바뀌지 않는다

    const board = await getDispatchBoard(x.pickup.pickupDate);
    const bs = board.teams.flatMap((t) => t.route?.stops ?? []).find((s) => s.id === st!.id)!;
    expect(bs.kind).toBe('PICKUP');
    expect(bs.window).toBe(`${x.pickup.windowStart}-${x.pickup.windowEnd}`);

    await expect(arriveStop(admin.actor, st!.id)).rejects.toMatchObject({ code: 'CONFLICT' }); // 배송 시작 전
    await db().update(routes).set({ status: 'IN_PROGRESS' }).where(eq(routes.id, st!.routeId));
    await arriveStop(admin.actor, st!.id);
    expect(await shipmentStatus(x.shipmentId)).toBe('RETURN_REQUESTED');
    await expect(startInstall(admin.actor, st!.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(completeStop(admin.actor, st!.id, { ...proof, mockPhoto: false })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await completeStop(admin.actor, st!.id, { ...proof, mockPhoto: true });
    expect(await shipmentStatus(x.shipmentId)).toBe('RETURNING');
    const [pk] = await db().select().from(returnPickups).where(eq(returnPickups.id, x.pickup.id));
    expect(pk!.status).toBe('PICKED_UP');
    const [done] = await db().select().from(routeStops).where(eq(routeStops.id, st!.id));
    expect(done!.status).toBe('COMPLETED');
  });

  it('수동 배정 → 일정 취소 시 stop 제거, 재배정 후 기사 회수 실패 시 일정 취소 + capacity 반환', async () => {
    const x = await scheduledPickup();
    const [team] = await db().select().from(deliveryTeams).where(eq(deliveryTeams.date, x.pickup.pickupDate)).limit(1);
    await assignShipmentToTeam(admin.actor, x.shipmentId, team!.id, true);
    expect((await activeStop(x.pickup.id))?.kind).toBe('PICKUP');
    await expect(assignShipmentToTeam(admin.actor, x.shipmentId, team!.id, true)).rejects.toMatchObject({ code: 'CONFLICT' }); // 중복 배정 불가

    await cancelReturnPickup(admin.actor, x.pickup.id);
    expect(await activeStop(x.pickup.id)).toBeUndefined();

    const before = await slotRow(x.slot.id);
    const p2 = await scheduleReturnPickup(admin.actor, x.shipmentId, x.slot.id);
    await assignShipmentToTeam(admin.actor, x.shipmentId, team!.id, true);
    const st = (await activeStop(p2.id))!;
    await db().update(routes).set({ status: 'IN_PROGRESS' }).where(eq(routes.id, st.routeId));
    await failStop(admin.actor, st.id, { reason: 'CUSTOMER_ABSENT', note: null });
    const [pk] = await db().select().from(returnPickups).where(eq(returnPickups.id, p2.id));
    expect(pk!.status).toBe('CANCELLED');
    expect((await slotRow(x.slot.id)).reservedUnits).toBe(before.reservedUnits);
    expect(await shipmentStatus(x.shipmentId)).toBe('RETURN_REQUESTED'); // 운영자가 새 일정을 잡을 수 있다
    const [failed] = await db().select().from(routeStops).where(eq(routeStops.id, st.id));
    expect(failed!.status).toBe('FAILED');
  });
});
