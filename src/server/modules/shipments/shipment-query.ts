import { and, desc, eq, ilike, inArray, or, type SQL } from 'drizzle-orm';
import { getDb } from '../../db/client';
import {
  returnPickups,
  addresses,
  bookings,
  claims,
  customers,
  drivers,
  inbounds,
  merchantProducts,
  merchants,
  notificationLogs,
  notifications,
  orders,
  payments,
  proofsOfDelivery,
  routeStops,
  routes,
  shipmentExceptions,
  shipmentItems,
  shipments,
  shipmentStatusHistory,
  type ShipmentStatus,
} from '../../db/schema';
import { decryptPII } from '../../lib/crypto';
import { maskAddress, maskPhone } from '../../lib/mask';
import { notFound } from '../../lib/errors';
import type { Actor } from '../audit/audit.service';
import { assertShipmentAccess } from './transition.service';
import { nextStatuses } from './state-machine';

/**
 * 판매사/운영자 공용 shipment 상세.
 * - 소유 범위 검사 후 반환
 * - 판매사에게는 고객 연락처/상세주소를 마스킹해서 보여준다 (PII 최소 노출)
 */
export async function getShipmentDetail(actor: Actor, shipmentId: string) {
  const db = getDb();
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(shipments).where(eq(shipments.id, shipmentId));
    if (!s) throw notFound('배송 건');
    await assertShipmentAccess(tx, s, actor);
    const full = actor.role === 'ROLE_ADMIN' || actor.role === 'ROLE_SUPPORT';
    const [o] = await tx.select().from(orders).where(eq(orders.id, s.orderId));
    const [m] = await tx.select({ name: merchants.name }).from(merchants).where(eq(merchants.id, s.merchantId));
    const [c] = await tx.select().from(customers).where(eq(customers.id, s.customerId));
    const addr = s.addressId ? (await tx.select().from(addresses).where(eq(addresses.id, s.addressId)))[0] : undefined;
    const items = await tx
      .select({ qty: shipmentItems.quantity, name: merchantProducts.productName, sku: merchantProducts.merchantSku })
      .from(shipmentItems)
      .innerJoin(merchantProducts, eq(merchantProducts.id, shipmentItems.merchantProductId))
      .where(eq(shipmentItems.shipmentId, s.id));
    const [inb] = await tx.select().from(inbounds).where(eq(inbounds.shipmentId, s.id));
    const bks = await tx.select().from(bookings).where(eq(bookings.shipmentId, s.id)).orderBy(desc(bookings.createdAt));
    const pays = bks.length ? await tx.select().from(payments).where(inArray(payments.bookingId, bks.map((b) => b.id))) : [];
    const history = await tx.select().from(shipmentStatusHistory).where(eq(shipmentStatusHistory.shipmentId, s.id)).orderBy(desc(shipmentStatusHistory.createdAt));
    const stops = await tx
      .select({ stop: routeStops, routeDate: routes.date, routeStatus: routes.status, driverName: drivers.name })
      .from(routeStops)
      .innerJoin(routes, eq(routes.id, routeStops.routeId))
      .innerJoin(drivers, eq(drivers.id, routes.driverId))
      .where(eq(routeStops.shipmentId, s.id))
      .orderBy(desc(routes.date));
    const pod = (await tx.select().from(proofsOfDelivery).where(eq(proofsOfDelivery.shipmentId, s.id)))[0] ?? null;
    const cls = await tx.select().from(claims).where(eq(claims.shipmentId, s.id)).orderBy(desc(claims.createdAt));
    const exs = await tx.select().from(shipmentExceptions).where(eq(shipmentExceptions.shipmentId, s.id)).orderBy(desc(shipmentExceptions.createdAt));
    const notis = full ? await tx
          .select({ id: notificationLogs.id, channel: notificationLogs.channel, recipientMasked: notificationLogs.recipientMasked, status: notificationLogs.status, createdAt: notificationLogs.createdAt, event: notifications.event })
          .from(notificationLogs)
          .innerJoin(notifications, eq(notifications.id, notificationLogs.notificationId))
          .where(eq(notifications.shipmentId, s.id))
          .orderBy(desc(notificationLogs.createdAt))
          .limit(30) : [];
    const phone = decryptPII(c?.phoneEnc ?? null);
    const detail = addr ? decryptPII(addr.detailEnc) : null;
    return {
      shipment: s,
      merchantName: m?.name ?? '',
      order: o!,
      customer: { name: c?.name ?? '', phone: full ? phone : maskPhone(phone) },
      address: addr
        ? {
            road: addr.roadAddress,
            detail: full ? detail : detail ? maskAddress(detail) : null,
            district: addr.district,
            zone: addr.zone,
            serviceable: addr.serviceable,
            entranceInfo: full ? decryptPII(addr.entranceInfoEnc) : null,
          }
        : null,
      items,
      inbound: inb ?? null,
      bookings: bks,
      payments: pays,
      history,
      stops,
      pod,
      claims: cls,
      exceptions: exs,
      notifications: notis,
      // 반품 상태는 반품 패널(/api/returns)에서만 변경
      nextStatuses: nextStatuses(s.status, actor.role).filter((x) => !['RETURN_REQUESTED', 'RETURNING', 'RETURNED'].includes(x)),
      returnInfo: {
        pickupNeeded: s.deliveredAt !== null,
        pickup: (await tx.select().from(returnPickups).where(eq(returnPickups.shipmentId, s.id)).orderBy(desc(returnPickups.createdAt)).limit(1)).find((p) => p.status !== 'CANCELLED') ?? null,
      },
    };
  });
}

/** 운영자 shipment 목록 (검색/상태 필터) */
export async function searchShipments(opts: { q?: string; status?: string; limit?: number } = {}) {
  const conds: SQL[] = [];
  if (opts.status) conds.push(eq(shipments.status, opts.status as ShipmentStatus));
  if (opts.q) conds.push(or(ilike(shipments.code, `%${opts.q}%`), ilike(orders.merchantOrderNo, `%${opts.q}%`))!);
  return getDb()
    .select({
      id: shipments.id,
      code: shipments.code,
      status: shipments.status,
      merchantName: merchants.name,
      orderNo: orders.merchantOrderNo,
      units: shipments.totalCapacityUnits,
      workers: shipments.requiredWorkers,
      createdAt: shipments.createdAt,
      bookingDate: bookings.deliveryDate,
      bookingWindow: bookings.windowStart,
      district: addresses.district,
    })
    .from(shipments)
    .innerJoin(orders, eq(orders.id, shipments.orderId))
    .innerJoin(merchants, eq(merchants.id, shipments.merchantId))
    .leftJoin(addresses, eq(addresses.id, shipments.addressId))
    .leftJoin(bookings, and(eq(bookings.shipmentId, shipments.id), inArray(bookings.status, ['PENDING_PAYMENT', 'CONFIRMED', 'COMPLETED'])))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(shipments.createdAt))
    .limit(opts.limit ?? 300);
}
