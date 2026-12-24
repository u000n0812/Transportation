import { and, asc, between, desc, eq, gt, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type DbOrTx, type Tx } from '../../db/client';
import {
  addresses,
  bookingHolds,
  bookings,
  claims,
  customers,
  deliverySlots,
  deliveryTeams,
  driverReplacements,
  driverShifts,
  drivers,
  extraCharges,
  files,
  inbounds,
  merchantProducts,
  merchants,
  notifications,
  orders,
  payments,
  products,
  proofsOfDelivery,
  quotes,
  returnRequests,
  routeStops,
  routes,
  shipmentItems,
  shipments,
  shipmentStatusHistory,
  supportMessages,
  supportTickets,
  vehicles,
  type SiteConditions,
} from '../../db/schema';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { decryptPII, sha256 } from '../../lib/crypto';
import { addDays, hhmmToMinutes, now, seoulDate, seoulDateTime } from '../../lib/clock';
import { shortCode } from '../../lib/ids';
import { env } from '../../config/env';
import type { SessionUser } from '../../auth/session';
import { actorFromUser } from '../../auth/session';
import { audit, SYSTEM_ACTOR, type Actor } from '../audit/audit.service';
import { analytics } from '../analytics/analytics.service';
import { getSetting } from '../settings/settings.service';
import { createAddress, type AddressInput } from '../merchants/address.service';
import { getEarliestBookableDate, type Bookability } from './bookable-date';
import { loadPricingRules, quoteForShipment, slotSurchargeKrw } from '../pricing/pricing.service';
import { computeSlotStatus, remainingUnits } from '../capacity/slot-status';
import {
  convertSoftHoldToReserved,
  releaseExpiredHolds,
  releaseReserved,
  releaseSoftHold,
  tryAcquireSoftHold,
  tryReserveDirect,
} from '../capacity/capacity.service';
import { assertShipmentAccess, transitionShipment, type ShipmentRow } from '../shipments/transition.service';
import { cancellationStage } from '../shipments/state-machine';
import { notify } from '../notifications/notification.service';
import { recomputeRouteTimings } from '../dispatch/dispatch.service';
import { buildPolicySnapshot, guaranteeOf, noDriverCutoffDate } from '../guarantee/guarantee';
import { returnOptions } from '../returns/return-policy';
import { addDriverPay, cancelPayoutForBooking, schedulePayout } from '../payouts/payout.service';
import type { QuoteResult } from '../pricing/pricing-engine';

// ------------------------------------------------------------------ access
export const AccessSchema = z.object({ token: z.string().min(10).max(200).optional(), shipmentId: z.string().uuid().optional() }).refine((v) => v.token || v.shipmentId, '예약 링크 토큰 또는 배송 ID 가 필요합니다.');
export type CustomerAccess = z.infer<typeof AccessSchema>;

/**
 * 고객 접근 해석:
 *  1) 예약 링크 토큰 (해시 조회 + 만료 검사) → CUSTOMER_LINK actor (해당 shipment 만)
 *  2) 로그인한 ROLE_CUSTOMER + shipmentId → 본인 shipment 인지 소유 검사
 *  3) 관리자 (고객 대리 처리)
 */
export async function resolveCustomerAccess(db: DbOrTx, access: CustomerAccess, user: SessionUser | null, ip?: string | null): Promise<{ shipment: ShipmentRow; actor: Actor }> {
  if (access.token) {
    const [s] = await db.select().from(shipments).where(eq(shipments.bookingTokenHash, sha256(access.token)));
    if (!s) throw new AppError('NOT_FOUND', '유효하지 않은 예약 링크입니다.');
    if (s.bookingTokenExpiresAt && s.bookingTokenExpiresAt < now()) throw new AppError('FORBIDDEN', '만료된 예약 링크입니다. 판매업체에 재발급을 요청하세요.');
    return { shipment: s, actor: { userId: user?.id ?? null, role: 'CUSTOMER_LINK', ip: ip ?? null, linkShipmentId: s.id } };
  }
  if (!user) throw new AppError('UNAUTHENTICATED', '로그인 또는 예약 링크가 필요합니다.');
  const [s] = await db.select().from(shipments).where(eq(shipments.id, access.shipmentId!));
  if (!s) throw notFound('배송 건');
  if (user.role === 'ROLE_ADMIN') return { shipment: s, actor: actorFromUser(user, ip) };
  if (user.role === 'ROLE_CUSTOMER' && (await customerOwnsShipment(db, user, s))) return { shipment: s, actor: { ...actorFromUser(user, ip), customerId: s.customerId } };
  throw forbidden('해당 배송 건에 대한 권한이 없습니다.');
}

/**
 * 로그인 고객 ↔ shipment 매칭: 고객 계정의 (인증된) 전화번호 해시와 shipment 고객의 해시가 같으면 본인으로 본다.
 * 실서비스에서는 휴대폰 본인확인(OTP) 후에만 계정-전화번호를 연결해야 한다.
 */
async function customerOwnsShipment(db: DbOrTx, user: SessionUser, s: ShipmentRow): Promise<boolean> {
  if (!user.customerId) return false;
  if (user.customerId === s.customerId) return true;
  const [me] = await db.select({ h: customers.phoneHash }).from(customers).where(eq(customers.id, user.customerId));
  const [owner] = await db.select({ h: customers.phoneHash }).from(customers).where(eq(customers.id, s.customerId));
  return Boolean(me?.h && owner?.h && me.h === owner.h);
}

export async function listShipmentsForCustomerUser(user: SessionUser) {
  if (user.role !== 'ROLE_CUSTOMER' || !user.customerId) throw forbidden();
  const db = getDb();
  const [me] = await db.select({ h: customers.phoneHash }).from(customers).where(eq(customers.id, user.customerId));
  if (!me?.h) return [];
  return db
    .select({ id: shipments.id, code: shipments.code, status: shipments.status, merchantName: merchants.name, createdAt: shipments.createdAt })
    .from(shipments)
    .innerJoin(customers, eq(customers.id, shipments.customerId))
    .innerJoin(merchants, eq(merchants.id, shipments.merchantId))
    .where(eq(customers.phoneHash, me.h))
    .orderBy(desc(shipments.createdAt));
}

// ------------------------------------------------------------------ bookability
export async function computeBookability(db: DbOrTx, s: ShipmentRow): Promise<Bookability> {
  const [inb] = await db.select().from(inbounds).where(eq(inbounds.shipmentId, s.id));
  const booking = await getSetting('booking', db);
  const flags = await getSetting('feature_flags', db);
  return getEarliestBookableDate({
    status: s.status,
    actualArrivalAt: s.actualArrivalAt,
    inboundEta: inb?.eta ?? null,
    inboundEtaConfidence: inb?.etaConfidence ?? null,
    today: seoulDate(),
    booking,
    provisionalBookingEnabled: flags.provisionalBooking,
  });
}

export async function getActiveBooking(db: DbOrTx, shipmentId: string) {
  const [b] = await db
    .select()
    .from(bookings)
    .where(and(eq(bookings.shipmentId, shipmentId), inArray(bookings.status, ['PENDING_PAYMENT', 'CONFIRMED'])));
  return b ?? null;
}

// ------------------------------------------------------------------ context
export async function getBookingContext(access: CustomerAccess, user: SessionUser | null, opts: { trackOpen?: boolean } = {}) {
  const db = getDb();
  const { shipment: s } = await resolveCustomerAccess(db, access, user);
  if (opts.trackOpen && access.token) await analytics.track('booking_link_opened', { shipmentId: s.id, userId: user?.id ?? null });
  const items = await db
    .select({ qty: shipmentItems.quantity, name: merchantProducts.productName, p: products })
    .from(shipmentItems)
    .innerJoin(merchantProducts, eq(merchantProducts.id, shipmentItems.merchantProductId))
    .innerJoin(products, eq(products.id, merchantProducts.productId))
    .where(eq(shipmentItems.shipmentId, s.id));
  const [m] = await db.select({ name: merchants.name }).from(merchants).where(eq(merchants.id, s.merchantId));
  const [c] = await db.select().from(customers).where(eq(customers.id, s.customerId));
  const addr = s.addressId ? (await db.select().from(addresses).where(eq(addresses.id, s.addressId)))[0] : undefined;
  const booking = await getActiveBooking(db, s.id);
  const lastBooking = booking ?? (await db.select().from(bookings).where(eq(bookings.shipmentId, s.id)).orderBy(desc(bookings.createdAt)).limit(1))[0] ?? null;
  const bookability = await computeBookability(db, s);
  const history = await db.select().from(shipmentStatusHistory).where(eq(shipmentStatusHistory.shipmentId, s.id)).orderBy(asc(shipmentStatusHistory.createdAt));
  const [stop] = await db
    .select({ stop: routeStops, routeStatus: routes.status, driverName: drivers.name })
    .from(routeStops)
    .innerJoin(routes, eq(routes.id, routeStops.routeId))
    .innerJoin(drivers, eq(drivers.id, routes.driverId))
    .where(eq(routeStops.shipmentId, s.id))
    .orderBy(desc(routeStops.plannedArrivalAt))
    .limit(1);
  // 당일 추적: 좌표가 아니라 같은 route 에서 내 앞 순서의 미완료 stop 수로 진행 상황을 안내한다 (ADR-005)
  const stopsAhead =
    stop && stop.routeStatus === 'IN_PROGRESS' && ['PENDING', 'ARRIVED', 'INSTALLING'].includes(stop.stop.status)
      ? (
          await db
            .select({ id: routeStops.id })
            .from(routeStops)
            .where(and(eq(routeStops.routeId, stop.stop.routeId), lt(routeStops.sequence, stop.stop.sequence), inArray(routeStops.status, ['PENDING', 'ARRIVED', 'INSTALLING'])))
        ).length
      : null;
  const pod = (await db.select().from(proofsOfDelivery).where(eq(proofsOfDelivery.shipmentId, s.id)).limit(1))[0] ?? null;
  const podFiles = pod?.photoFileIds.length ? await db.select({ id: files.id }).from(files).where(and(inArray(files.id, pod.photoFileIds), eq(files.isMock, false))) : [];
  const shipmentClaims = await db.select().from(claims).where(eq(claims.shipmentId, s.id)).orderBy(desc(claims.createdAt));
  const payment = lastBooking ? ((await db.select().from(payments).where(and(eq(payments.bookingId, lastBooking.id), eq(payments.purpose, 'BOOKING'))).orderBy(desc(payments.createdAt)).limit(1))[0] ?? null) : null;
  const policy = await getSetting('cancellation_policy', db);
  // 이미 신청한 예약에는 신청 때 보여준 조건을, 아직이면 지금 신청했을 때 적용될 조건을 보여준다
  const terms = lastBooking ? await guaranteeOf(db, lastBooking) : await buildPolicySnapshot(db);
  const stage = cancellationStage(s.status, Boolean(booking));
  const charges = lastBooking ? await db.select().from(extraCharges).where(eq(extraCharges.bookingId, lastBooking.id)).orderBy(desc(extraCharges.createdAt)) : [];
  const [ret] = await db.select().from(returnRequests).where(eq(returnRequests.shipmentId, s.id)).orderBy(desc(returnRequests.createdAt)).limit(1);
  const tickets = await db.select().from(supportTickets).where(and(eq(supportTickets.shipmentId, s.id), eq(supportTickets.requester, 'CUSTOMER'))).orderBy(desc(supportTickets.createdAt)).limit(10);
  const ticketMsgs = tickets.length ? await db.select().from(supportMessages).where(inArray(supportMessages.ticketId, tickets.map((t) => t.id))).orderBy(asc(supportMessages.createdAt)) : [];
  // 결제 전 확정 정보: 기사가 운행을 확정한 예약에 한해 실제 묶인 차량·기사·인원·재고를 보여준다
  let assurance = null;
  if (booking?.driverConfirmedAt) {
    const [a] = await db
      .select({ eta: routeStops.plannedArrivalAt, driverName: drivers.name, vehicleName: vehicles.name, assistant: deliveryTeams.assistantDriverId, installer: deliveryTeams.installerDriverId, direction: routes.tripDirection })
      .from(routeStops)
      .innerJoin(routes, eq(routes.id, routeStops.routeId))
      .innerJoin(drivers, eq(drivers.id, routes.driverId))
      .innerJoin(vehicles, eq(vehicles.id, routes.vehicleId))
      .innerJoin(deliveryTeams, eq(deliveryTeams.id, routes.teamId))
      .where(and(eq(routeStops.bookingId, booking.id), inArray(routeStops.status, ['PENDING', 'ARRIVED', 'INSTALLING', 'COMPLETED'])))
      .limit(1);
    if (a)
      assurance = {
        driverConfirmedAt: booking.driverConfirmedAt,
        paymentDueAt: booking.paymentDueAt,
        driverName: a.driverName,
        vehicleName: a.vehicleName,
        crew: 1 + (a.assistant ? 1 : 0) + (a.installer ? 1 : 0),
        requiredWorkers: s.requiredWorkers,
        plannedArrivalAt: a.eta,
        inventory: ['BOOKING_AVAILABLE', 'BOOKED', 'ALLOCATED'].includes(s.status) ? '부산 거점 입고·검수 완료, 고객님 상품으로 지정됨' : '확인 중',
      };
  }
  return {
    shipment: {
      id: s.id,
      code: s.code,
      status: s.status,
      requiredWorkers: s.requiredWorkers,
      requiresInstallation: s.requiresInstallation,
      totalCapacityUnits: s.totalCapacityUnits,
      totalWeightKg: s.totalWeightKg,
      siteConditions: s.siteConditions,
    },
    merchantName: m?.name ?? '',
    customerName: c?.name ?? '',
    items: items.map((i) => ({ name: i.name, quantity: i.qty, widthCm: i.p.widthCm, depthCm: i.p.depthCm, heightCm: i.p.heightCm, weightKg: i.p.weightKg, requiresInstallation: i.p.requiresInstallation })),
    address: addr
      ? {
          postalCode: addr.postalCode,
          roadAddress: addr.roadAddress,
          detailAddress: decryptPII(addr.detailEnc),
          entranceInfo: decryptPII(addr.entranceInfoEnc),
          recipientName: addr.recipientName,
          recipientPhone: decryptPII(addr.recipientPhoneEnc),
          district: addr.district,
          zone: addr.zone,
          serviceable: addr.serviceable,
        }
      : null,
    bookability,
    booking: lastBooking,
    assurance,
    payment: payment ? { id: payment.id, status: payment.status, amountKrw: payment.amountKrw } : null,
    history: history.map((h) => ({ status: h.newStatus, at: h.createdAt, reason: h.reason })),
    delivery: stop ? { plannedArrivalAt: stop.stop.etaAt ?? stop.stop.plannedArrivalAt, delayed: Boolean(stop.stop.lateFlaggedAt), actualArrivalAt: stop.stop.actualArrivalAt, status: stop.stop.status, routeStatus: stop.routeStatus, driverName: stop.driverName, stopsAhead } : null,
    locationMode: env().LOCATION_TRACKING_MODE,
    pod: pod ? { deliveredAt: pod.deliveredAt, receiverName: pod.receiverName, photos: pod.photoFileIds.length, photoIds: podFiles.map((f) => f.id) } : null,
    claims: shipmentClaims.map((c) => ({ id: c.id, code: c.code, type: c.claimType, status: c.status, createdAt: c.createdAt, dueAt: c.dueAt, resolutionNote: c.resolutionNote, remedy: c.remedy, merchantResponse: c.merchantResponse })),
    terms,
    returns: { options: returnOptions(s.status, pod?.deliveredAt ?? null, terms), request: ret ? { code: ret.code, status: ret.status, reason: ret.reason, customerFeeKrw: ret.customerFeeKrw, refundedDeliveryKrw: ret.refundedDeliveryKrw, createdAt: ret.createdAt } : null },
    extraCharges: charges.map((x) => ({ id: x.id, label: x.label, quantity: x.quantity, amountKrw: x.amountKrw, reason: x.reason, status: x.status })),
    tickets: tickets.map((t) => ({ id: t.id, code: t.code, category: t.category, status: t.status, dueAt: t.dueAt, messages: ticketMsgs.filter((m) => m.ticketId === t.id).map((m) => ({ author: m.author, body: m.body, at: m.createdAt })) })),
    cancellation: { stage, policy: terms.cancelStages[stage] ?? { allowed: false, feeKrw: 0 }, note: policy.note },
  };
}

// ------------------------------------------------------------------ address & site
export const AddressSchema = z.object({
  postalCode: z.string().trim().regex(/^\d{5}$/, '우편번호 5자리').optional().nullable(),
  roadAddress: z.string().trim().min(5).max(200),
  detailAddress: z.string().trim().max(100).optional().nullable(),
  entranceInfo: z.string().trim().max(100).optional().nullable(),
  recipientName: z.string().trim().min(1).max(50),
  recipientPhone: z
    .string()
    .trim()
    .transform((v) => v.replace(/[^0-9]/g, ''))
    .refine((v) => /^0\d{8,10}$/.test(v), '연락처 형식이 올바르지 않습니다.'),
});

export async function saveAddress(access: CustomerAccess, user: SessionUser | null, input: z.infer<typeof AddressSchema>, ip?: string | null) {
  const db = getDb();
  return db.transaction(async (tx) => {
    const { shipment: s, actor } = await resolveCustomerAccess(tx, access, user, ip);
    const active = await getActiveBooking(tx, s.id);
    if (active && actor.role !== 'ROLE_ADMIN') throw new AppError('CONFLICT', '예약 후 주소 변경은 고객센터를 통해 처리됩니다.');
    if (['OUT_FOR_DELIVERY', 'ARRIVED', 'INSTALLING', 'DELIVERED', 'CANCELLED', 'RETURNED'].includes(s.status)) throw new AppError('CONFLICT', '현재 상태에서는 주소를 변경할 수 없습니다.');
    const addr = await createAddress(tx, s.customerId, input as AddressInput);
    await tx.update(shipments).set({ addressId: addr.id, updatedAt: now() }).where(eq(shipments.id, s.id));
    await audit(tx, actor, 'shipment.address_update', 'shipment', s.id, { district: addr.district, serviceable: addr.serviceable });
    await analytics.track('address_entered', { shipmentId: s.id, userId: user?.id ?? null, properties: { district: addr.district, serviceable: addr.serviceable } }, tx);
    return { district: addr.district, zone: addr.zone, serviceable: addr.serviceable };
  });
}

export const SiteConditionsSchema = z.object({
  hasElevator: z.boolean(),
  elevatorUsable: z.boolean(),
  floor: z.number().int().min(-3).max(80),
  stairsWork: z.boolean(),
  parkingAvailable: z.boolean(),
  vehicleRestriction: z.boolean(),
  ladderTruckLikely: z.boolean(),
  moveExistingFurniture: z.boolean(),
  disposeExistingFurniture: z.boolean(),
  installationRequested: z.boolean(),
  wallMount: z.boolean(),
  accessRestrictedHours: z.string().trim().max(100).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export async function saveSiteConditions(access: CustomerAccess, user: SessionUser | null, input: SiteConditions, ip?: string | null) {
  const db = getDb();
  return db.transaction(async (tx) => {
    const { shipment: s, actor } = await resolveCustomerAccess(tx, access, user, ip);
    const active = await getActiveBooking(tx, s.id);
    if (active && active.status === 'CONFIRMED' && actor.role !== 'ROLE_ADMIN') throw new AppError('CONFLICT', '예약 확정 후 현장조건 변경은 고객센터를 통해 처리됩니다 (견적 변경 가능).');
    await tx.update(shipments).set({ siteConditions: input, siteConditionsCompletedAt: now(), updatedAt: now() }).where(eq(shipments.id, s.id));
    await audit(tx, actor, 'shipment.site_conditions', 'shipment', s.id, { floor: input.floor, elevator: input.hasElevator });
    await analytics.track('site_conditions_completed', { shipmentId: s.id, userId: user?.id ?? null, properties: { floor: input.floor, hasElevator: input.hasElevator, ladder: input.ladderTruckLikely } }, tx);
    return { ok: true };
  });
}

// ------------------------------------------------------------------ slots
export type SlotView = {
  id: string;
  date: string;
  windowStart: string;
  windowEnd: string;
  status: 'OPEN' | 'LOW' | 'FULL' | 'CLOSED';
  remainingUnits: number;
  fits: boolean;
  surchargeKrw: number;
  laborAvailable: boolean;
};

/** 예약 가능 날짜/시간대: 입고상태 + capacity + 서비스지역 + 차량 + 인력 조건을 모두 만족하는 슬롯만 선택 가능 */
export async function listAvailableSlots(access: CustomerAccess, user: SessionUser | null) {
  const db = getDb();
  const { shipment: s } = await resolveCustomerAccess(db, access, user);
  const bookability = await computeBookability(db, s);
  const bookingCfg = await getSetting('booking', db);
  const [ord] = await db.select({ requestedDate: orders.requestedDate }).from(orders).where(eq(orders.id, s.orderId));
  // 희망 수령일 판정용 정보: 판매사 주문 시 입력된 희망일을 기본값으로 제안
  const base = { bookability, slots: [] as SlotView[], blockers: [] as string[], today: seoulDate(), horizonEnd: addDays(seoulDate(), bookingCfg.horizonDays), requestedDate: ord?.requestedDate ?? null };
  if (!bookability.bookable) return { ...base, blockers: [bookability.reason] };
  const addr = s.addressId ? (await db.select().from(addresses).where(eq(addresses.id, s.addressId)))[0] : undefined;
  if (!addr) return { ...base, blockers: ['배송 주소를 먼저 입력해 주세요.'] };
  if (!addr.serviceable || !addr.zone) return { ...base, blockers: ['현재 서비스 가능 지역이 아닙니다. (부산 일부 구 시범 운영)'] };
  if (!s.siteConditions) return { ...base, blockers: ['현장 조건을 먼저 입력해 주세요.'] };

  // 차량 적재 가능성
  const rank = { VAN: 1, TRUCK_1T: 2, TRUCK_2_5T: 3 } as const;
  const fleet = await db.select().from(vehicles).where(eq(vehicles.active, true));
  const vehicleOk = fleet.some((v) => v.maxCapacityUnits >= s.totalCapacityUnits && v.maxWeightKg >= s.totalWeightKg && rank[v.vehicleType] >= rank[s.maxVehicleClass]);
  if (!vehicleOk) return { ...base, blockers: ['적재 가능한 차량이 없어 운영팀 확인이 필요합니다.'] };

  const booking = await getSetting('booking', db);
  const today = seoulDate();
  const horizonEnd = addDays(today, booking.horizonDays);
  // 전날 기사 확정 마감 시각이 지난 날짜는 신청받지 않는다 (받아도 기사가 확정되지 않아 바로 정리됨)
  const cutoff = noDriverCutoffDate(await getSetting('service_guarantee', db));
  const rows = await db
    .select()
    .from(deliverySlots)
    .where(and(eq(deliverySlots.zone, addr.zone), between(deliverySlots.date, bookability.earliestDate, horizonEnd), gt(deliverySlots.date, cutoff)))
    .orderBy(asc(deliverySlots.date), asc(deliverySlots.windowStart));

  // 인력/차량 가능성: 해당 날짜에 (필요 인원 충족 + 적재 가능 차량 + 시간대를 근무로 커버하는) 팀이 있어야 한다.
  // 실제로 지킬 수 없는 시간대를 노출하지 않기 위한 검사 (제품 원칙)
  const teamRows = await db
    .select({ date: deliveryTeams.date, a: deliveryTeams.assistantDriverId, i: deliveryTeams.installerDriverId, v: vehicles, start: driverShifts.startTime, end: driverShifts.endTime, maxMin: drivers.maxWorkMinutes, dActive: drivers.active })
    .from(deliveryTeams)
    .innerJoin(vehicles, eq(vehicles.id, deliveryTeams.vehicleId))
    .innerJoin(drivers, eq(drivers.id, deliveryTeams.driverId))
    .innerJoin(driverShifts, and(eq(driverShifts.driverId, deliveryTeams.driverId), eq(driverShifts.date, deliveryTeams.date)))
    .where(and(eq(deliveryTeams.active, true), between(deliveryTeams.date, bookability.earliestDate, horizonEnd)));
  const capableTeams = teamRows
    .filter((t) => t.dActive && t.v.active && 1 + (t.a ? 1 : 0) + (t.i ? 1 : 0) >= s.requiredWorkers)
    .filter((t) => t.v.maxCapacityUnits >= s.totalCapacityUnits && t.v.maxWeightKg >= s.totalWeightKg && rank[t.v.vehicleType] >= rank[s.maxVehicleClass])
    .map((t) => ({ date: t.date, startMin: hhmmToMinutes(t.start), endMin: Math.min(hhmmToMinutes(t.end), hhmmToMinutes(t.start) + t.maxMin) }));
  const teamCovers = (date: string, ws: string, we: string) => capableTeams.some((t) => t.date === date && t.startMin <= hhmmToMinutes(ws) && t.endMin >= hhmmToMinutes(we));

  const rules = await loadPricingRules(db);
  const slots: SlotView[] = rows.map((r) => {
    const status = computeSlotStatus({ ...r, closed: r.status === 'CLOSED' }, booking.lowThresholdRatio);
    const remaining = remainingUnits(r);
    const laborAvailable = teamCovers(r.date, r.windowStart, r.windowEnd);
    return {
      id: r.id,
      date: r.date,
      windowStart: r.windowStart,
      windowEnd: r.windowEnd,
      status: laborAvailable ? status : 'CLOSED',
      remainingUnits: remaining,
      fits: laborAvailable && status !== 'CLOSED' && remaining >= s.totalCapacityUnits,
      surchargeKrw: slotSurchargeKrw(rules, r),
      laborAvailable,
    };
  });
  await analytics.track('slot_list_viewed', { shipmentId: s.id, userId: user?.id ?? null, properties: { count: slots.length, fitting: slots.filter((x) => x.fits).length } });
  return { ...base, slots };
}

// ------------------------------------------------------------------ quote
export async function createQuote(access: CustomerAccess, user: SessionUser | null, slotId: string | null) {
  const db = getDb();
  const { shipment: s } = await resolveCustomerAccess(db, access, user);
  const slot = slotId ? (await db.select().from(deliverySlots).where(eq(deliverySlots.id, slotId)))[0] : null;
  if (slotId && !slot) throw notFound('시간대');
  const { input, result } = await quoteForShipment(db, s.id, slot ?? null);
  const validity = (await getSetting('booking', db)).quoteValidityMinutes;
  const [q] = await db
    .insert(quotes)
    .values({ shipmentId: s.id, slotId: slot?.id ?? null, input: input as unknown as Record<string, unknown>, result: result as unknown as Record<string, unknown>, totalKrw: result.totalKrw, expiresAt: new Date(now().getTime() + validity * 60_000) })
    .returning();
  await analytics.track('quote_viewed', { shipmentId: s.id, userId: user?.id ?? null, properties: { totalKrw: result.totalKrw, slotId } });
  return { quoteId: q!.id, expiresAt: q!.expiresAt, ...result };
}

// ------------------------------------------------------------------ hold
export async function createHold(access: CustomerAccess, user: SessionUser | null, slotId: string, ip?: string | null) {
  const db = getDb();
  try {
    return await db.transaction(async (tx) => {
      const { shipment: s, actor } = await resolveCustomerAccess(tx, access, user, ip);
      const [slot] = await tx.select().from(deliverySlots).where(eq(deliverySlots.id, slotId));
      if (!slot) throw notFound('시간대');
      const bookability = await computeBookability(tx, s);
      if (!bookability.bookable) throw new AppError('NOT_BOOKABLE', bookability.reason);
      if (slot.date < bookability.earliestDate) throw new AppError('NOT_BOOKABLE', `${bookability.earliestDate} 이후 날짜만 예약할 수 있습니다.`);
      if (slot.date <= noDriverCutoffDate(await getSetting('service_guarantee', tx))) throw new AppError('NOT_BOOKABLE', '이 날짜는 기사 확정 마감 시각이 지났습니다. 다음 날짜를 선택해 주세요.');
      const addr = s.addressId ? (await tx.select().from(addresses).where(eq(addresses.id, s.addressId)))[0] : undefined;
      if (!addr?.serviceable || addr.zone !== slot.zone) throw new AppError('NOT_BOOKABLE', '배송지 권역의 시간대가 아닙니다.');
      if (!s.siteConditions) throw new AppError('VALIDATION_ERROR', '현장 조건을 먼저 입력해 주세요.');
      const active = await getActiveBooking(tx, s.id);
      if (active?.status === 'PENDING_PAYMENT') {
        // 기사·차량이 이미 확정된 예약은 날짜를 바꾸지 않는다 (날짜 고정 보장). 바꾸려면 취소 후 재신청
        if (active.driverConfirmedAt) throw new AppError('CONFLICT', '기사·차량이 확정된 예약은 날짜를 바꿀 수 없습니다. 결제하시거나 예약을 취소한 뒤 다시 신청해 주세요.');
        // 기사 확정 전 신청은 새 시간대 선택 시 정리하고, 잡아 두었던 용량을 돌려놓는다
        await releaseBookingCapacity(tx, active);
        await tx.update(bookings).set({ status: 'CANCELLED', cancelledAt: now(), cancelStage: 'BEFORE_DRIVER', updatedAt: now() }).where(eq(bookings.id, active.id));
      }

      await releaseExpiredHolds(tx, slotId);
      // 같은 shipment 의 기존 활성 hold 해제 (다른 시간대로 변경)
      const prev = await tx.select().from(bookingHolds).where(and(eq(bookingHolds.shipmentId, s.id), eq(bookingHolds.status, 'ACTIVE')));
      for (const h of prev) await releaseSoftHold(tx, h.id, 'RELEASED');

      const ok = await tryAcquireSoftHold(tx, slotId, s.totalCapacityUnits);
      if (!ok) throw new AppError('CAPACITY_EXCEEDED', '선택한 시간대의 배송 가능 용량이 마감되었습니다. 다른 시간대를 선택해 주세요.');
      const minutes = (await getSetting('booking', tx)).holdMinutes;
      const [hold] = await tx
        .insert(bookingHolds)
        .values({ slotId, shipmentId: s.id, units: s.totalCapacityUnits, expiresAt: new Date(now().getTime() + minutes * 60_000) })
        .returning();
      await analytics.track('slot_selected', { shipmentId: s.id, userId: user?.id ?? null, properties: { slotId, date: slot.date, window: slot.windowStart } }, tx);
      await audit(tx, actor, 'booking.hold', 'booking_hold', hold!.id, { slotId, units: s.totalCapacityUnits });
      return { holdId: hold!.id, expiresAt: hold!.expiresAt, slot: { id: slot.id, date: slot.date, windowStart: slot.windowStart, windowEnd: slot.windowEnd } };
    });
  } catch (e) {
    if (e instanceof AppError && e.code === 'CAPACITY_EXCEEDED') {
      const shipmentId = access.shipmentId ?? (access.token ? (await db.select({ id: shipments.id }).from(shipments).where(eq(shipments.bookingTokenHash, sha256(access.token))))[0]?.id : null);
      await analytics.track('booking_failed_capacity', { shipmentId: shipmentId ?? null, userId: user?.id ?? null, properties: { slotId } });
    }
    throw e;
  }
}

// ------------------------------------------------------------------ booking
export const CreateBookingSchema = z.object({ holdId: z.string().uuid(), quoteId: z.string().uuid(), expectedTotalKrw: z.number().int().min(0).optional() });

/**
 * 예약 신청 (PENDING_PAYMENT + driver_confirmed_at = null → "기사 확정 대기").
 * - 서버가 현재 가격 규칙으로 견적을 다시 계산하고, 고객이 본 견적과 다르면 거절한다.
 * - 신청 즉시 시간대 용량을 확보(reserved)해 다른 고객이 같은 용량을 가져가지 못하게 한다.
 * - 결제는 기사가 운행을 확정한 뒤(trip.service confirmTrip)에만 열린다.
 */
export async function createBooking(access: CustomerAccess, user: SessionUser | null, input: z.infer<typeof CreateBookingSchema>, ip?: string | null) {
  const db = getDb();
  return db.transaction(async (tx) => {
    const { shipment: s, actor } = await resolveCustomerAccess(tx, access, user, ip);
    const [hold] = await tx.select().from(bookingHolds).where(eq(bookingHolds.id, input.holdId)).for('update');
    if (!hold || hold.shipmentId !== s.id) throw notFound('시간대 홀드');
    if (hold.status !== 'ACTIVE') throw new AppError('HOLD_EXPIRED', '시간대 홀드가 만료되었습니다. 다시 선택해 주세요.');
    if (hold.expiresAt < now()) {
      await releaseSoftHold(tx, hold.id, 'EXPIRED');
      throw new AppError('HOLD_EXPIRED', '시간대 홀드가 만료되었습니다. 다시 선택해 주세요.');
    }
    const [quote] = await tx.select().from(quotes).where(eq(quotes.id, input.quoteId));
    if (!quote || quote.shipmentId !== s.id) throw notFound('견적');
    if (quote.slotId !== hold.slotId) throw new AppError('CONFLICT', '견적과 선택한 시간대가 다릅니다.');
    if (quote.expiresAt < now()) throw new AppError('CONFLICT', '견적 유효시간이 지났습니다. 견적을 다시 확인해 주세요.');

    const [slot] = await tx.select().from(deliverySlots).where(eq(deliverySlots.id, hold.slotId));
    const fresh = await quoteForShipment(tx, s.id, slot!);
    if (fresh.result.totalKrw !== quote.totalKrw || (input.expectedTotalKrw !== undefined && input.expectedTotalKrw !== fresh.result.totalKrw)) {
      throw new AppError('CONFLICT', '견적 금액이 변경되었습니다. 견적을 다시 확인해 주세요.', { latestTotalKrw: fresh.result.totalKrw });
    }
    const bookability = await computeBookability(tx, s);
    const [b] = await tx
      .insert(bookings)
      .values({
        code: shortCode('BK'),
        shipmentId: s.id,
        slotId: slot!.id,
        holdId: hold.id,
        quoteId: quote.id,
        deliveryDate: slot!.date,
        windowStart: slot!.windowStart,
        windowEnd: slot!.windowEnd,
        zone: slot!.zone,
        units: hold.units,
        status: 'PENDING_PAYMENT',
        provisional: bookability.bookable ? bookability.provisional : true,
        quoteSnapshot: fresh.result as unknown as Record<string, unknown>,
        totalKrw: fresh.result.totalKrw,
        policySnapshot: await buildPolicySnapshot(tx),
      })
      .returning();
    await convertSoftHoldToReserved(tx, hold.slotId, hold.units);
    await tx.update(bookingHolds).set({ status: 'CONVERTED', releasedAt: now() }).where(eq(bookingHolds.id, hold.id));
    await analytics.track('booking_started', { shipmentId: s.id, userId: user?.id ?? null, properties: { bookingId: b!.id, totalKrw: b!.totalKrw } }, tx);
    await audit(tx, actor, 'booking.create', 'booking', b!.id, { slotId: slot!.id, totalKrw: b!.totalKrw, awaitingDriver: true });
    return b!;
  });
}

/**
 * 결제 성공 후 예약 확정 (같은 트랜잭션에서 호출).
 * - 이미 확정이면 그대로 반환 (멱등)
 * - 활성 hold → reserved 전환. hold 가 만료/해제되었으면 직접 조건부 예약 시도, 실패 시 CAPACITY_EXCEEDED
 */
export async function confirmBookingInTx(tx: Tx, bookingId: string, actor: Actor, paymentId?: string) {
  const [b] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).for('update');
  if (!b) throw notFound('예약');
  if (b.status === 'CONFIRMED') return b;
  if (b.status !== 'PENDING_PAYMENT') throw new AppError('CONFLICT', `확정할 수 없는 예약 상태입니다: ${b.status}`);
  if (!b.driverConfirmedAt) throw new AppError('CONFLICT', '기사·차량이 확정되기 전에는 결제할 수 없습니다.');
  const [hold] = b.holdId ? await tx.select().from(bookingHolds).where(eq(bookingHolds.id, b.holdId)).for('update') : [];
  if (hold && hold.status === 'ACTIVE') {
    await convertSoftHoldToReserved(tx, hold.slotId, hold.units);
    await tx.update(bookingHolds).set({ status: 'CONVERTED', releasedAt: now() }).where(eq(bookingHolds.id, hold.id));
  } else if (hold?.status !== 'CONVERTED' && !(await tryReserveDirect(tx, b.slotId, b.units))) {
    // 신청 시 이미 용량을 확보(CONVERTED)했으면 다시 잡지 않는다
    throw new AppError('CAPACITY_EXCEEDED', '결제 처리 중 시간대가 마감되었습니다. 결제는 취소됩니다.');
  }
  const [u] = await tx.update(bookings).set({ status: 'CONFIRMED', confirmedAt: now(), updatedAt: now() }).where(eq(bookings.id, b.id)).returning();
  const [s] = await tx.select().from(shipments).where(eq(shipments.id, b.shipmentId));
  if (s?.status === 'BOOKING_AVAILABLE') await transitionShipment(tx, s.id, 'BOOKED', SYSTEM_ACTOR, { reason: `예약 확정 ${b.code}` });
  // 기사 운행에 이미 묶여 있으므로 결제와 동시에 배차 완료 상태가 된다
  const [stop] = await tx.select().from(routeStops).where(and(eq(routeStops.bookingId, b.id), inArray(routeStops.status, ['PENDING', 'ARRIVED', 'INSTALLING'])));
  if (stop) {
    await transitionShipment(tx, b.shipmentId, 'ALLOCATED', SYSTEM_ACTOR, { reason: `기사 확정 운행 + 결제 완료 ${b.code}` });
    if (paymentId) await schedulePayout(tx, { booking: u!, paymentId, routeId: stop.routeId });
  }
  await notify(tx, 'BOOKING_CONFIRMED', { shipmentId: b.shipmentId, bookingId: b.id, vars: { date: b.deliveryDate, window: `${b.windowStart}-${b.windowEnd}` } });
  await analytics.track('booking_completed', { shipmentId: b.shipmentId, userId: actor.userId, properties: { bookingId: b.id, provisional: b.provisional, window: b.windowStart, totalKrw: b.totalKrw } }, tx);
  await audit(tx, actor, 'booking.confirm', 'booking', b.id);
  return u!;
}

/** 거점 보관(STORED) 이후 자동 진행: → BOOKING_AVAILABLE, 확정 예약이 있으면 → BOOKED */
export async function advanceAfterStored(tx: Tx, shipmentId: string): Promise<void> {
  await transitionShipment(tx, shipmentId, 'BOOKING_AVAILABLE', SYSTEM_ACTOR, { reason: '보관 완료 → 예약 가능' });
  const active = await getActiveBooking(tx, shipmentId);
  if (active?.status === 'CONFIRMED') {
    await transitionShipment(tx, shipmentId, 'BOOKED', SYSTEM_ACTOR, { reason: `입고 전 예약(${active.code}) 확정 연결` });
    await tx.update(bookings).set({ provisional: false, updatedAt: now() }).where(eq(bookings.id, active.id));
  } else {
    // 입고예정 단계에서 이미 예약 안내를 보냈다면 중복 발송하지 않는다
    const [sent] = await tx.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.shipmentId, shipmentId), eq(notifications.event, 'BOOKING_AVAILABLE'))).limit(1);
    if (!sent) await notify(tx, 'BOOKING_AVAILABLE', { shipmentId });
  }
}

/** 예약이 잡고 있던 시간대 용량 반환: 신청 시 확보(CONVERTED)했거나 확정된 예약은 reserved, 아니면 soft hold */
export async function releaseBookingCapacity(tx: Tx, b: typeof bookings.$inferSelect): Promise<void> {
  const [hold] = b.holdId ? await tx.select().from(bookingHolds).where(eq(bookingHolds.id, b.holdId)) : [];
  if (b.status === 'CONFIRMED' || hold?.status === 'CONVERTED') await releaseReserved(tx, b.slotId, b.units);
  else if (hold?.status === 'ACTIVE') await releaseSoftHold(tx, hold.id, 'RELEASED');
}

/** 기사 운행에서 예약 stop 제거 (출발 전 PENDING 만). 제거한 route id 반환 */
export async function detachBookingFromRoute(tx: Tx, bookingId: string): Promise<string | null> {
  const removed = await tx
    .update(routeStops)
    .set({ status: 'REMOVED' })
    .where(and(eq(routeStops.bookingId, bookingId), eq(routeStops.status, 'PENDING')))
    .returning({ routeId: routeStops.routeId });
  return removed[0]?.routeId ?? null;
}

// ------------------------------------------------------------------ cancel / reschedule
export async function cancelBooking(actorOrAccess: { actor: Actor } | { access: CustomerAccess; user: SessionUser | null }, bookingId: string, reason: string, ip?: string | null) {
  const db = getDb();
  const result = await db.transaction(async (tx) => {
    const [b] = await tx.select().from(bookings).where(eq(bookings.id, bookingId)).for('update');
    if (!b) throw notFound('예약');
    let actor: Actor;
    if ('access' in actorOrAccess) {
      const r = await resolveCustomerAccess(tx, actorOrAccess.access, actorOrAccess.user, ip);
      if (r.shipment.id !== b.shipmentId) throw forbidden();
      actor = r.actor;
    } else {
      actor = actorOrAccess.actor;
      const [s0] = await tx.select().from(shipments).where(eq(shipments.id, b.shipmentId));
      await assertShipmentAccess(tx, s0!, actor);
    }
    if (!['PENDING_PAYMENT', 'CONFIRMED'].includes(b.status)) throw new AppError('CONFLICT', '취소할 수 없는 예약 상태입니다.');
    // 운영자 취소는 회사 책임: 어느 단계든 공제 없이 전액 환불하고 사유를 고객에게 알린다
    const byCompany = actor.role === 'ROLE_ADMIN';
    const stopRouteId = await detachBookingFromRoute(tx, b.id);
    const [s] = await tx.select().from(shipments).where(eq(shipments.id, b.shipmentId));
    const stage = cancellationStage(s!.status, true);
    if (stage === 'AFTER_DEPARTURE' && byCompany) throw new AppError('CONFLICT', '배송 출발 이후에는 예약 취소가 아니라 기사 화면의 배송 실패로 처리해 주세요. 환불과 기사 보상이 함께 처리됩니다.');
    const rule = (await guaranteeOf(tx, b)).cancelStages[stage] ?? { allowed: false, feeKrw: 0 };
    if (!rule.allowed && !byCompany) throw new AppError('CONFLICT', '배송 출발 이후에는 취소할 수 없습니다. 예약 링크의 문의로 알려 주세요.');
    await releaseBookingCapacity(tx, b);
    await cancelPayoutForBooking(tx, b.id);
    await tx.update(driverReplacements).set({ status: 'CANCELLED', resolvedAt: now() }).where(and(eq(driverReplacements.bookingId, b.id), inArray(driverReplacements.status, ['OPEN', 'ESCALATED'])));
    const fee = byCompany ? 0 : Math.min(rule.feeKrw, b.totalKrw);
    // 배송일 직전 취소: 다른 일을 거절하고 비워 둔 기사에게 확정 보상액의 일부 지급 (비율 가정값)
    if (stopRouteId && b.status === 'CONFIRMED') {
      const g = await getSetting('service_guarantee', tx);
      if (now().getTime() >= seoulDateTime(b.deliveryDate, '00:00').getTime() - g.lateCancelHours * 3_600_000)
        await addDriverPay(tx, { kind: 'LATE_CANCEL', refId: b.id, bookingId: b.id, routeId: stopRouteId, amountKrw: Math.round((b.driverPayKrw ?? 0) * g.lateCancelPayRate) });
    }
    await tx.update(bookings).set({ status: 'CANCELLED', cancelledAt: now(), cancelStage: byCompany ? `COMPANY_${stage}` : stage, cancelFeeKrw: fee, updatedAt: now() }).where(eq(bookings.id, b.id));
    if (stopRouteId) await recomputeRouteTimings(tx, stopRouteId);
    if (s!.status === 'ALLOCATED') {
      await transitionShipment(tx, s!.id, 'BOOKING_AVAILABLE', SYSTEM_ACTOR, { reason: `예약 취소(배차 후): ${reason}` });
    } else if (s!.status === 'BOOKED') {
      await transitionShipment(tx, s!.id, 'BOOKING_AVAILABLE', SYSTEM_ACTOR, { reason: `예약 취소: ${reason}` });
    }
    await audit(tx, actor, 'booking.cancel', 'booking', b.id, { stage, fee, reason, byCompany });
    await analytics.track('booking_cancelled', { shipmentId: b.shipmentId, userId: actor.userId, properties: { stage, bookingId: b.id } }, tx);
    await notify(tx, 'BOOKING_CHANGED', { shipmentId: b.shipmentId, bookingId: b.id, vars: { message: byCompany ? `회사 사정으로 예약이 취소되었습니다(사유: ${reason}). 결제하신 금액은 전액 환불됩니다.` : '예약이 취소되었습니다.' } });
    const [pay] = await tx.select().from(payments).where(and(eq(payments.bookingId, b.id), eq(payments.status, 'CONFIRMED')));
    return { bookingId: b.id, stage, feeKrw: fee, refundKrw: pay ? pay.amountKrw - fee : 0, paymentId: pay?.id ?? null, actor };
  });
  if (result.paymentId && result.refundKrw > 0) {
    const { refundPayment } = await import('../payments/payment.service');
    await refundPayment(result.actor, result.paymentId, result.refundKrw, '예약 취소', `cancel-${result.bookingId}`);
  }
  return { bookingId: result.bookingId, stage: result.stage, feeKrw: result.feeKrw, refundKrw: result.refundKrw };
}

/** 고객 일정 변경: 새 시간대 hold → 확정 예약의 시간대 교체. 금액이 동일하거나 낮을 때만 (차액 환불) */
export async function rescheduleBooking(access: CustomerAccess, user: SessionUser | null, input: { bookingId: string; holdId: string }, ip?: string | null) {
  const db = getDb();
  const out = await db.transaction(async (tx) => {
    const { shipment: s, actor } = await resolveCustomerAccess(tx, access, user, ip);
    const [b] = await tx.select().from(bookings).where(eq(bookings.id, input.bookingId)).for('update');
    if (!b || b.shipmentId !== s.id) throw notFound('예약');
    if (b.status !== 'CONFIRMED') throw new AppError('CONFLICT', '확정된 예약만 일정 변경할 수 있습니다.');
    if (b.driverConfirmedAt) throw new AppError('CONFLICT', '기사·차량이 확정된 예약은 날짜를 바꾸지 않습니다. 취소 후 다시 예약해 주세요.');
    if (s.status === 'ALLOCATED' || cancellationStage(s.status, true) !== 'AFTER_BOOKING') throw new AppError('CONFLICT', '배차 이후에는 고객센터를 통해 일정 변경이 가능합니다.');
    const [hold] = await tx.select().from(bookingHolds).where(eq(bookingHolds.id, input.holdId)).for('update');
    if (!hold || hold.shipmentId !== s.id || hold.status !== 'ACTIVE' || hold.expiresAt < now()) throw new AppError('HOLD_EXPIRED', '새 시간대 홀드가 유효하지 않습니다.');
    const [slot] = await tx.select().from(deliverySlots).where(eq(deliverySlots.id, hold.slotId));
    const fresh = await quoteForShipment(tx, s.id, slot!);
    if (fresh.result.totalKrw > b.totalKrw) throw new AppError('CONFLICT', '변경하려는 시간대의 요금이 더 높습니다. 예약 취소 후 다시 예약해 주세요.', { newTotalKrw: fresh.result.totalKrw });
    await convertSoftHoldToReserved(tx, hold.slotId, hold.units);
    await tx.update(bookingHolds).set({ status: 'CONVERTED', releasedAt: now() }).where(eq(bookingHolds.id, hold.id));
    await releaseReserved(tx, b.slotId, b.units);
    const diff = b.totalKrw - fresh.result.totalKrw;
    const [u] = await tx
      .update(bookings)
      .set({
        slotId: slot!.id,
        holdId: hold.id,
        deliveryDate: slot!.date,
        windowStart: slot!.windowStart,
        windowEnd: slot!.windowEnd,
        rescheduleCount: b.rescheduleCount + 1,
        needsReschedule: false,
        quoteSnapshot: diff > 0 ? (fresh.result as unknown as Record<string, unknown>) : b.quoteSnapshot,
        totalKrw: diff > 0 ? fresh.result.totalKrw : b.totalKrw,
        updatedAt: now(),
      })
      .where(eq(bookings.id, b.id))
      .returning();
    await audit(tx, actor, 'booking.reschedule', 'booking', b.id, { from: { date: b.deliveryDate, w: b.windowStart }, to: { date: slot!.date, w: slot!.windowStart } });
    await analytics.track('booking_rescheduled', { shipmentId: s.id, userId: user?.id ?? null, properties: { bookingId: b.id, count: b.rescheduleCount + 1 } }, tx);
    await notify(tx, 'BOOKING_CHANGED', { shipmentId: s.id, bookingId: b.id, vars: { message: `${slot!.date} ${slot!.windowStart}-${slot!.windowEnd} 로 변경되었습니다.` } });
    const [pay] = await tx.select().from(payments).where(and(eq(payments.bookingId, b.id), eq(payments.status, 'CONFIRMED')));
    return { booking: u!, diff, paymentId: pay?.id ?? null, actor };
  });
  if (out.diff > 0 && out.paymentId) {
    const { refundPayment } = await import('../payments/payment.service');
    await refundPayment(out.actor, out.paymentId, out.diff, '일정 변경 차액', `resched-${out.booking.id}-${out.booking.rescheduleCount}`);
  }
  return out.booking;
}

export async function submitFeedback(access: CustomerAccess, user: SessionUser | null, score: number, comment: string | null) {
  const db = getDb();
  const { shipment: s } = await resolveCustomerAccess(db, access, user);
  if (s.status !== 'DELIVERED' && s.status !== 'CLAIM_OPEN' && s.status !== 'CLAIM_RESOLVED') throw new AppError('CONFLICT', '배송 완료 후 평가할 수 있습니다.');
  const { customerFeedback } = await import('../../db/schema');
  await db.insert(customerFeedback).values({ shipmentId: s.id, npsScore: score, comment }).onConflictDoUpdate({ target: customerFeedback.shipmentId, set: { npsScore: score, comment } });
  await analytics.track('feedback_submitted', { shipmentId: s.id, properties: { score } });
  return { ok: true };
}

export type { QuoteResult };
