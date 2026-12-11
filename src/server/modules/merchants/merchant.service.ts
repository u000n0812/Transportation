import { and, count, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type DbOrTx, type Tx } from '../../db/client';
import {
  customers,
  hubs,
  inbounds,
  inventoryUnits,
  merchantProducts,
  merchants,
  orderItems,
  orders,
  products,
  shipmentItems,
  shipments,
  claims,
  bookings,
} from '../../db/schema';
import { AppError, forbidden } from '../../lib/errors';
import { encryptPII, normalizePhone, phoneHash, randomToken, sha256 } from '../../lib/crypto';
import { now, seoulDate } from '../../lib/clock';
import { shortCode } from '../../lib/ids';
import { audit, SYSTEM_ACTOR, type Actor } from '../audit/audit.service';
import { analytics } from '../analytics/analytics.service';
import { createAddress } from './address.service';
import { transitionShipment } from '../shipments/transition.service';
import { getSetting } from '../settings/settings.service';
import { notify } from '../notifications/notification.service';
import { getEarliestBookableDate } from '../booking/bookable-date';

// ------------------------------------------------------------------ validation
const phoneSchema = z
  .string()
  .trim()
  .transform(normalizePhone)
  .refine((v) => /^0\d{8,10}$/.test(v), '전화번호 형식이 올바르지 않습니다.');

export const ProductInputSchema = z.object({
  merchantSku: z.string().trim().min(1).max(64),
  productName: z.string().trim().min(1).max(120),
  category: z.enum(['FURNITURE', 'MATTRESS', 'APPLIANCE', 'FITNESS', 'OFFICE', 'OTHER']),
  widthCm: z.coerce.number().int().positive().max(1000),
  depthCm: z.coerce.number().int().positive().max(1000),
  heightCm: z.coerce.number().int().positive().max(1000),
  weightKg: z.coerce.number().positive().max(2000),
  packageCount: z.coerce.number().int().min(1).max(20).default(1),
  fragile: z.coerce.boolean().default(false),
  requiresInstallation: z.coerce.boolean().default(false),
  requiredWorkers: z.coerce.number().int().min(1).max(4).default(1),
  vehicleClass: z.enum(['VAN', 'TRUCK_1T', 'TRUCK_2_5T']).default('TRUCK_1T'),
  capacityUnits: z.coerce.number().int().min(1).max(20),
  handlingMinutes: z.coerce.number().int().min(0).max(240).default(15),
  installMinutes: z.coerce.number().int().min(0).max(480).default(0),
  handlingNotes: z.string().trim().max(500).optional().nullable(),
});
export type ProductInput = z.infer<typeof ProductInputSchema>;

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD 형식');

export const OrderInputSchema = z.object({
  merchantOrderNo: z.string().trim().min(1).max(64),
  customerName: z.string().trim().min(1).max(50),
  customerPhone: phoneSchema,
  items: z.array(z.object({ merchantSku: z.string().trim().min(1), quantity: z.coerce.number().int().min(1).max(20) })).min(1).max(20),
  destination: z
    .object({
      postalCode: z.string().trim().max(10).optional().nullable(),
      roadAddress: z.string().trim().min(5).max(200),
      detailAddress: z.string().trim().max(100).optional().nullable(),
    })
    .optional()
    .nullable(),
  requestedDate: dateStr.optional().nullable(),
  inboundEta: dateStr.optional().nullable(),
  inboundEtaConfidence: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional().nullable(),
  specialNotes: z.string().trim().max(500).optional().nullable(),
});
export type OrderInput = z.infer<typeof OrderInputSchema>;

function requireMerchant(actor: Actor): string {
  if (actor.role === 'ROLE_MERCHANT' && actor.merchantId) return actor.merchantId;
  throw forbidden('판매업체 계정만 사용할 수 있습니다.');
}

// ------------------------------------------------------------------ products
export async function createProduct(actor: Actor, input: ProductInput, merchantIdOverride?: string) {
  const merchantId = merchantIdOverride && actor.role === 'ROLE_ADMIN' ? merchantIdOverride : requireMerchant(actor);
  return getDb().transaction(async (tx) => {
    const [dup] = await tx.select({ id: merchantProducts.id }).from(merchantProducts).where(and(eq(merchantProducts.merchantId, merchantId), eq(merchantProducts.merchantSku, input.merchantSku)));
    if (dup) throw new AppError('CONFLICT', `이미 등록된 SKU 입니다: ${input.merchantSku}`);
    const [p] = await tx
      .insert(products)
      .values({
        category: input.category,
        name: input.productName,
        widthCm: input.widthCm,
        depthCm: input.depthCm,
        heightCm: input.heightCm,
        weightKg: input.weightKg,
        packageCount: input.packageCount,
        fragile: input.fragile,
        requiresInstallation: input.requiresInstallation,
        requiredWorkers: input.requiredWorkers,
        vehicleClass: input.vehicleClass,
        capacityUnits: input.capacityUnits,
        handlingMinutes: input.handlingMinutes,
        installMinutes: input.installMinutes,
        handlingNotes: input.handlingNotes ?? null,
      })
      .returning();
    const [mp] = await tx.insert(merchantProducts).values({ merchantId, productId: p!.id, merchantSku: input.merchantSku, productName: input.productName }).returning();
    await audit(tx, actor, 'product.create', 'merchant_product', mp!.id, { sku: input.merchantSku });
    return { ...mp!, product: p! };
  });
}

export async function listProducts(merchantId: string, db: DbOrTx = getDb()) {
  return db
    .select({ mp: merchantProducts, p: products })
    .from(merchantProducts)
    .innerJoin(products, eq(products.id, merchantProducts.productId))
    .where(eq(merchantProducts.merchantId, merchantId))
    .orderBy(merchantProducts.merchantSku);
}

// ------------------------------------------------------------------ orders
export type CreatedOrder = { orderId: string; shipmentId: string; shipmentCode: string; bookingToken: string; bookingUrl: string };

const VEHICLE_RANK = { VAN: 1, TRUCK_1T: 2, TRUCK_2_5T: 3 } as const;

export async function issueBookingToken(tx: Tx, shipmentId: string): Promise<string> {
  const ttl = (await getSetting('booking', tx)).bookingTokenTtlDays;
  const token = randomToken(24);
  await tx
    .update(shipments)
    .set({ bookingTokenHash: sha256(token), bookingTokenExpiresAt: new Date(now().getTime() + ttl * 86_400_000) })
    .where(eq(shipments.id, shipmentId));
  return token;
}

export function bookingUrl(token: string): string {
  return `/b/${token}`;
}

/**
 * 판매업체 주문 등록 → 고객/주소/주문/shipment/입고예정/재고단위 생성 → 예약 링크 발급.
 * 판매업체가 고객 개인정보를 플랫폼에 전달하는 법적 근거(위탁/제3자 제공)는 docs/legal-ops-checklist.md 참고.
 */
export async function createOrder(actor: Actor, raw: OrderInput, opts: { merchantId?: string; source?: string; presetToken?: string } = {}): Promise<CreatedOrder> {
  const input = OrderInputSchema.parse(raw);
  const merchantId = opts.merchantId && (actor.role === 'ROLE_ADMIN' || actor.role === 'SYSTEM') ? opts.merchantId : requireMerchant(actor);
  const db = getDb();
  const result = await db.transaction(async (tx) => {
    const [dup] = await tx.select({ id: orders.id }).from(orders).where(and(eq(orders.merchantId, merchantId), eq(orders.merchantOrderNo, input.merchantOrderNo)));
    if (dup) throw new AppError('CONFLICT', `이미 등록된 주문번호입니다: ${input.merchantOrderNo}`);

    const skus = input.items.map((i) => i.merchantSku);
    const mps = await tx
      .select({ mp: merchantProducts, p: products })
      .from(merchantProducts)
      .innerJoin(products, eq(products.id, merchantProducts.productId))
      .where(and(eq(merchantProducts.merchantId, merchantId), inArray(merchantProducts.merchantSku, skus), eq(merchantProducts.active, true)));
    const bySku = new Map(mps.map((r) => [r.mp.merchantSku, r]));
    const missing = skus.filter((s) => !bySku.has(s));
    if (missing.length) throw new AppError('VALIDATION_ERROR', `등록되지 않은 SKU: ${missing.join(', ')}`);

    const [hub] = await tx.select().from(hubs).where(eq(hubs.active, true)).limit(1);
    if (!hub) throw new AppError('INTERNAL_ERROR', '활성 거점이 없습니다.');

    const phone = input.customerPhone;
    const [customer] = await tx
      .insert(customers)
      .values({ name: input.customerName, phoneEnc: encryptPII(phone), phoneHash: phoneHash(phone), phoneLast4: phone.slice(-4) })
      .returning();

    const address = input.destination ? await createAddress(tx, customer!.id, { ...input.destination, recipientName: input.customerName, recipientPhone: phone }) : null;

    const [order] = await tx
      .insert(orders)
      .values({
        merchantId,
        merchantOrderNo: input.merchantOrderNo,
        customerId: customer!.id,
        addressId: address?.id ?? null,
        requestedDate: input.requestedDate ?? null,
        specialNotes: input.specialNotes ?? null,
        source: opts.source ?? 'PORTAL',
      })
      .returning();

    let units = 0,
      weight = 0,
      volume = 0,
      workers = 1,
      install = false,
      fragile = false,
      packages = 0;
    let maxClass: keyof typeof VEHICLE_RANK = 'VAN';
    const oiRows: Array<{ id: string; mpId: string; qty: number }> = [];
    for (const it of input.items) {
      const r = bySku.get(it.merchantSku)!;
      const [oi] = await tx.insert(orderItems).values({ orderId: order!.id, merchantProductId: r.mp.id, quantity: it.quantity }).returning();
      oiRows.push({ id: oi!.id, mpId: r.mp.id, qty: it.quantity });
      units += r.p.capacityUnits * it.quantity;
      weight += r.p.weightKg * it.quantity;
      volume += ((r.p.widthCm * r.p.depthCm * r.p.heightCm) / 1_000_000) * it.quantity;
      workers = Math.max(workers, r.p.requiredWorkers);
      install ||= r.p.requiresInstallation;
      fragile ||= r.p.fragile;
      packages += r.p.packageCount * it.quantity;
      if (VEHICLE_RANK[r.p.vehicleClass] > VEHICLE_RANK[maxClass]) maxClass = r.p.vehicleClass;
    }

    const code = shortCode('BS');
    const [shipment] = await tx
      .insert(shipments)
      .values({
        code,
        orderId: order!.id,
        merchantId,
        customerId: customer!.id,
        addressId: address?.id ?? null,
        hubId: hub.id,
        totalCapacityUnits: units,
        totalWeightKg: +weight.toFixed(1),
        totalVolumeM3: +volume.toFixed(3),
        requiredWorkers: workers,
        requiresInstallation: install,
        fragile,
        maxVehicleClass: maxClass,
      })
      .returning();
    for (const oi of oiRows) await tx.insert(shipmentItems).values({ shipmentId: shipment!.id, orderItemId: oi.id, merchantProductId: oi.mpId, quantity: oi.qty });

    // 재고 단위 (포장 단위) — 입고 시 IN_STOCK 로 전환
    for (let i = 0; i < packages; i++) {
      await tx.insert(inventoryUnits).values({ shipmentId: shipment!.id, hubId: hub.id, label: `${code}-${i + 1}`, packageIndex: i + 1, capacityUnits: Math.max(1, Math.round(units / packages)) });
    }

    await tx.insert(inbounds).values({
      shipmentId: shipment!.id,
      merchantId,
      hubId: hub.id,
      status: input.inboundEta && input.inboundEtaConfidence && input.inboundEtaConfidence !== 'LOW' ? 'CONFIRMED' : 'PENDING',
      eta: input.inboundEta ?? null,
      etaConfidence: input.inboundEtaConfidence ?? null,
      etaHistory: [{ eta: input.inboundEta ?? null, confidence: input.inboundEtaConfidence ?? null, changedAt: now().toISOString(), by: actor.role }],
    });

    await audit(tx, actor, 'order.create', 'order', order!.id, { merchantOrderNo: input.merchantOrderNo, shipmentCode: code });

    await transitionShipment(tx, shipment!.id, 'INBOUND_PENDING', SYSTEM_ACTOR, { reason: '주문 등록' });
    if (input.inboundEta && input.inboundEtaConfidence && input.inboundEtaConfidence !== 'LOW') {
      await transitionShipment(tx, shipment!.id, 'INBOUND_CONFIRMED', SYSTEM_ACTOR, { reason: `입고예정일 등록 (${input.inboundEtaConfidence})` });
    }

    let token: string;
    if (opts.presetToken && actor.role === 'SYSTEM') {
      token = opts.presetToken;
      await tx.update(shipments).set({ bookingTokenHash: sha256(token), bookingTokenExpiresAt: new Date(now().getTime() + 365 * 86_400_000) }).where(eq(shipments.id, shipment!.id));
    } else token = await issueBookingToken(tx, shipment!.id);

    await analytics.track('merchant_order_created', { shipmentId: shipment!.id, userId: actor.userId, properties: { merchantId, source: opts.source ?? 'PORTAL' } }, tx);
    await analytics.track('booking_link_issued', { shipmentId: shipment!.id, userId: actor.userId }, tx);

    const booking = await getSetting('booking', tx);
    const flags = await getSetting('feature_flags', tx);
    const b = getEarliestBookableDate({
      status: input.inboundEta && input.inboundEtaConfidence !== 'LOW' ? 'INBOUND_CONFIRMED' : 'INBOUND_PENDING',
      actualArrivalAt: null,
      inboundEta: input.inboundEta ?? null,
      inboundEtaConfidence: input.inboundEtaConfidence ?? null,
      today: seoulDate(),
      booking,
      provisionalBookingEnabled: flags.provisionalBooking,
    });
    if (b.bookable) await notify(tx, 'BOOKING_AVAILABLE', { shipmentId: shipment!.id });

    return { orderId: order!.id, shipmentId: shipment!.id, shipmentCode: code, bookingToken: token, bookingUrl: bookingUrl(token) };
  });
  return result;
}

/** 예약 링크 재발급 (기존 링크 무효화) */
export async function reissueBookingLink(actor: Actor, shipmentId: string): Promise<{ bookingUrl: string; bookingToken: string }> {
  return getDb().transaction(async (tx) => {
    const [s] = await tx.select().from(shipments).where(eq(shipments.id, shipmentId));
    if (!s) throw new AppError('NOT_FOUND', '배송 건을 찾을 수 없습니다.');
    if (actor.role === 'ROLE_MERCHANT' && s.merchantId !== actor.merchantId) throw forbidden();
    if (!['ROLE_MERCHANT', 'ROLE_ADMIN'].includes(actor.role)) throw forbidden();
    const token = await issueBookingToken(tx, s.id);
    await audit(tx, actor, 'booking_link.reissue', 'shipment', s.id);
    await analytics.track('booking_link_issued', { shipmentId: s.id, userId: actor.userId, properties: { reissue: true } }, tx);
    return { bookingToken: token, bookingUrl: bookingUrl(token) };
  });
}

export async function listMerchantShipments(merchantId: string, opts: { limit?: number; status?: string } = {}) {
  const db = getDb();
  const where = opts.status
    ? and(eq(shipments.merchantId, merchantId), eq(shipments.status, opts.status as (typeof shipments.$inferSelect)['status']))
    : eq(shipments.merchantId, merchantId);
  return db
    .select({
      id: shipments.id,
      code: shipments.code,
      status: shipments.status,
      createdAt: shipments.createdAt,
      merchantOrderNo: orders.merchantOrderNo,
      customerName: customers.name,
      units: shipments.totalCapacityUnits,
      eta: inbounds.eta,
      etaConfidence: inbounds.etaConfidence,
      bookingDate: bookings.deliveryDate,
      bookingWindow: bookings.windowStart,
    })
    .from(shipments)
    .innerJoin(orders, eq(orders.id, shipments.orderId))
    .innerJoin(customers, eq(customers.id, shipments.customerId))
    .leftJoin(inbounds, eq(inbounds.shipmentId, shipments.id))
    .leftJoin(bookings, and(eq(bookings.shipmentId, shipments.id), inArray(bookings.status, ['PENDING_PAYMENT', 'CONFIRMED'])))
    .where(where)
    .orderBy(desc(shipments.createdAt))
    .limit(opts.limit ?? 200);
}

export async function getMerchantOrderForActor(actor: Actor, orderId: string) {
  const db = getDb();
  const [o] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!o) throw new AppError('NOT_FOUND', '주문을 찾을 수 없습니다.');
  if (actor.role !== 'ROLE_ADMIN' && !(actor.role === 'ROLE_MERCHANT' && actor.merchantId === o.merchantId)) throw forbidden('다른 판매업체의 주문입니다.');
  const items = await db
    .select({ qty: orderItems.quantity, sku: merchantProducts.merchantSku, name: merchantProducts.productName })
    .from(orderItems)
    .innerJoin(merchantProducts, eq(merchantProducts.id, orderItems.merchantProductId))
    .where(eq(orderItems.orderId, o.id));
  const [s] = await db.select({ id: shipments.id, code: shipments.code, status: shipments.status }).from(shipments).where(eq(shipments.orderId, o.id));
  return { order: o, items, shipment: s ?? null };
}

/** 판매업체 주문 수정 (특이사항/희망일) — 다른 판매사·다른 역할은 불가 */
export async function updateMerchantOrder(actor: Actor, orderId: string, patch: { specialNotes?: string | null; requestedDate?: string | null }) {
  if (actor.role !== 'ROLE_MERCHANT' && actor.role !== 'ROLE_ADMIN') throw forbidden('주문을 수정할 권한이 없습니다.');
  const db = getDb();
  return db.transaction(async (tx) => {
    const [o] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
    if (!o) throw new AppError('NOT_FOUND', '주문을 찾을 수 없습니다.');
    if (actor.role === 'ROLE_MERCHANT' && o.merchantId !== actor.merchantId) throw forbidden('다른 판매업체의 주문입니다.');
    const [u] = await tx
      .update(orders)
      .set({ specialNotes: patch.specialNotes ?? o.specialNotes, requestedDate: patch.requestedDate ?? o.requestedDate })
      .where(eq(orders.id, o.id))
      .returning();
    await audit(tx, actor, 'order.update', 'order', o.id, { fields: Object.keys(patch) });
    return u!;
  });
}

export async function merchantDashboard(merchantId: string) {
  const db = getDb();
  const byStatus = await db.select({ status: shipments.status, n: count() }).from(shipments).where(eq(shipments.merchantId, merchantId)).groupBy(shipments.status);
  const monthStart = seoulDate().slice(0, 8) + '01';
  const [month] = await db
    .select({ n: count() })
    .from(orders)
    .where(and(eq(orders.merchantId, merchantId), gte(orders.createdAt, new Date(monthStart + 'T00:00:00+09:00'))));
  const monthly = await db.execute<{ month: string; n: number }>(sql`
    SELECT to_char(created_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM') AS month, count(*)::int AS n
    FROM orders WHERE merchant_id = ${merchantId} GROUP BY 1 ORDER BY 1 DESC LIMIT 6`);
  const [openClaims] = await db
    .select({ n: count() })
    .from(claims)
    .innerJoin(shipments, eq(shipments.id, claims.shipmentId))
    .where(and(eq(shipments.merchantId, merchantId), inArray(claims.status, ['OPEN', 'INVESTIGATING', 'MERCHANT_REVIEW', 'CARRIER_REVIEW'])));
  const [m] = await db.select().from(merchants).where(eq(merchants.id, merchantId));
  return { merchant: m!, byStatus, ordersThisMonth: month?.n ?? 0, monthly: monthly.rows, openClaims: openClaims?.n ?? 0 };
}

export async function merchantClaims(merchantId: string) {
  return getDb()
    .select({ claim: claims, shipmentCode: shipments.code })
    .from(claims)
    .innerJoin(shipments, eq(shipments.id, claims.shipmentId))
    .where(eq(shipments.merchantId, merchantId))
    .orderBy(desc(claims.createdAt));
}

/** 정산용 데이터 export (CSV). 고객 PII 는 포함하지 않는다. */
export async function exportSettlementCsv(merchantId: string, fromDate: string, toDate: string): Promise<string> {
  const rows = await getDb().execute<Record<string, string | number | null>>(sql`
    SELECT s.code AS shipment_code, o.merchant_order_no, s.status, b.delivery_date, b.window_start, b.window_end,
           b.total_krw AS customer_paid_krw, (b.quote_snapshot->>'discountKrw')::int AS merchant_subsidy_krw,
           s.total_capacity_units, to_char(s.delivered_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM-DD HH24:MI') AS delivered_at_kst
    FROM shipments s
    JOIN orders o ON o.id = s.order_id
    LEFT JOIN bookings b ON b.shipment_id = s.id AND b.status IN ('CONFIRMED','COMPLETED')
    WHERE s.merchant_id = ${merchantId}
      AND (s.created_at AT TIME ZONE 'Asia/Seoul')::date BETWEEN ${fromDate}::date AND ${toDate}::date
    ORDER BY s.created_at`);
  const header = ['shipment_code', 'merchant_order_no', 'status', 'delivery_date', 'window_start', 'window_end', 'customer_paid_krw', 'merchant_subsidy_krw', 'total_capacity_units', 'delivered_at_kst'];
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header.join(','), ...rows.rows.map((r) => header.map((h) => esc(r[h])).join(','))].join('\n');
}

// ------------------------------------------------------------------ CSV upload
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (inQuotes) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') inQuotes = false;
      else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

export const CSV_COLUMNS = [
  'merchant_order_no',
  'customer_name',
  'customer_phone',
  'merchant_sku',
  'quantity',
  'postal_code',
  'road_address',
  'detail_address',
  'requested_date',
  'inbound_eta',
  'inbound_eta_confidence',
  'special_notes',
] as const;

export type CsvRowResult = { merchantOrderNo: string; ok: boolean; shipmentCode?: string; bookingUrl?: string; error?: string };

/** CSV 주문 업로드: 같은 주문번호의 여러 행은 하나의 주문(여러 품목)으로 묶는다. 주문 단위로 독립 처리. */
export async function importOrdersCsv(actor: Actor, csv: string): Promise<CsvRowResult[]> {
  requireMerchant(actor);
  const rows = parseCsv(csv);
  if (rows.length < 2) throw new AppError('VALIDATION_ERROR', 'CSV 에 데이터 행이 없습니다.');
  const header = rows[0]!.map((h) => h.trim());
  const missing = ['merchant_order_no', 'customer_name', 'customer_phone', 'merchant_sku', 'quantity'].filter((c) => !header.includes(c));
  if (missing.length) throw new AppError('VALIDATION_ERROR', `필수 컬럼 누락: ${missing.join(', ')}`);
  if (rows.length > 501) throw new AppError('VALIDATION_ERROR', '한 번에 최대 500행까지 업로드할 수 있습니다.');
  const col = (r: string[], name: string) => {
    const i = header.indexOf(name);
    return i >= 0 ? (r[i] ?? '').trim() : '';
  };
  const groups = new Map<string, string[][]>();
  for (const r of rows.slice(1)) {
    const no = col(r, 'merchant_order_no');
    if (!groups.has(no)) groups.set(no, []);
    groups.get(no)!.push(r);
  }
  const results: CsvRowResult[] = [];
  for (const [no, rs] of groups) {
    const first = rs[0]!;
    try {
      const road = col(first, 'road_address');
      const out = await createOrder(
        actor,
        {
          merchantOrderNo: no,
          customerName: col(first, 'customer_name'),
          customerPhone: col(first, 'customer_phone'),
          items: rs.map((r) => ({ merchantSku: col(r, 'merchant_sku'), quantity: Number(col(r, 'quantity') || '1') })),
          destination: road ? { postalCode: col(first, 'postal_code') || null, roadAddress: road, detailAddress: col(first, 'detail_address') || null } : null,
          requestedDate: col(first, 'requested_date') || null,
          inboundEta: col(first, 'inbound_eta') || null,
          inboundEtaConfidence: (col(first, 'inbound_eta_confidence') || null) as 'LOW' | 'MEDIUM' | 'HIGH' | null,
          specialNotes: col(first, 'special_notes') || null,
        },
        { source: 'CSV' },
      );
      results.push({ merchantOrderNo: no, ok: true, shipmentCode: out.shipmentCode, bookingUrl: out.bookingUrl });
    } catch (e) {
      const msg = e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') : e instanceof Error ? e.message : String(e);
      results.push({ merchantOrderNo: no, ok: false, error: msg });
    }
  }
  return results;
}

