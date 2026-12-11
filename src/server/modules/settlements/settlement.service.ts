import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { getDb, type DbOrTx } from '../../db/client';
import { merchants, settlementLines, settlements } from '../../db/schema';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { now, seoulDate } from '../../lib/clock';
import { audit, type Actor } from '../audit/audit.service';

/**
 * 판매사 월별 정산 (자동 집계 → 운영/재무 확인 → 확정 → 청구 표시).
 * - 대상: 해당 월(Asia/Seoul)에 배송 완료(delivered_at)된 판매사 배송 건
 * - 고객 결제액/환불액: 결제 기록 기준
 * - 판매사 보조금: 예약 견적 스냅샷의 할인액(판매사 지원), 판매사 수수료: 판매사 계약(SAMPLE)의 건당 수수료
 * - 판매사 청구액 = 보조금 + 수수료
 * 계산 규칙과 세금계산서 발행 주체는 사업/세무 검토 대상이다 (docs/legal-ops-checklist.md §5).
 */
export const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function previousPeriod(today: string = seoulDate()): string {
  const [y, m] = today.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

type LineRow = {
  shipment_id: string;
  shipment_code: string;
  merchant_order_no: string | null;
  delivered_at: Date | string;
  booking_id: string | null;
  customer_paid_krw: number | string | null;
  refunded_krw: number | string | null;
  subsidy_krw: number | string | null;
};

async function collectLines(db: DbOrTx, merchantId: string, period: string, excludeSettlementId: string | null) {
  const res = await db.execute<LineRow>(sql`
    SELECT s.id AS shipment_id, s.code AS shipment_code, o.merchant_order_no, s.delivered_at,
           b.id AS booking_id,
           COALESCE(p.amount_krw, 0) AS customer_paid_krw,
           COALESCE(p.refunded_krw, 0) AS refunded_krw,
           COALESCE((b.quote_snapshot->>'discountKrw')::int, 0) AS subsidy_krw
      FROM shipments s
      JOIN orders o ON o.id = s.order_id
      LEFT JOIN LATERAL (
        SELECT * FROM bookings bb WHERE bb.shipment_id = s.id AND bb.status IN ('CONFIRMED','COMPLETED')
         ORDER BY bb.created_at DESC LIMIT 1) b ON true
      LEFT JOIN LATERAL (
        SELECT * FROM payments pp WHERE pp.booking_id = b.id AND pp.status IN ('CONFIRMED','REFUNDED','PARTIALLY_REFUNDED')
         ORDER BY pp.created_at DESC LIMIT 1) p ON true
     WHERE s.merchant_id = ${merchantId}
       AND s.delivered_at IS NOT NULL
       AND to_char(s.delivered_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM') = ${period}
       AND NOT EXISTS (
         SELECT 1 FROM settlement_lines sl WHERE sl.shipment_id = s.id
            AND (${excludeSettlementId}::uuid IS NULL OR sl.settlement_id <> ${excludeSettlementId}::uuid))
     ORDER BY s.delivered_at`);
  return res.rows;
}

/** DRAFT 정산서 생성/재계산. 확정된 정산서는 다시 계산하지 않는다 */
export async function generateSettlement(actor: Actor, merchantId: string, period: string) {
  if (!PERIOD_RE.test(period)) throw new AppError('VALIDATION_ERROR', '정산 기간은 YYYY-MM 형식이어야 합니다.');
  return getDb().transaction(async (tx) => {
    const [m] = await tx.select().from(merchants).where(eq(merchants.id, merchantId));
    if (!m) throw notFound('판매사');
    // 같은 판매사·기간 동시 생성 직렬화
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'settlement:' + merchantId + ':' + period}))`);
    let [st] = await tx.select().from(settlements).where(and(eq(settlements.merchantId, merchantId), eq(settlements.period, period)));
    if (st && st.status !== 'DRAFT') throw new AppError('CONFLICT', `이미 ${st.status === 'CONFIRMED' ? '확정' : '청구'}된 정산서입니다.`);
    if (!st) [st] = await tx.insert(settlements).values({ merchantId, period, createdBy: actor.userId }).returning();
    await tx.delete(settlementLines).where(eq(settlementLines.settlementId, st!.id));
    const rows = await collectLines(tx, merchantId, period, st!.id);
    const fee = Math.max(0, Math.round(m.contract.merchantFeeKrwPerOrder ?? 0));
    const lines = rows.map((r) => ({
      settlementId: st!.id,
      shipmentId: r.shipment_id,
      bookingId: r.booking_id,
      shipmentCode: r.shipment_code,
      merchantOrderNo: r.merchant_order_no,
      deliveredAt: new Date(r.delivered_at),
      customerPaidKrw: Number(r.customer_paid_krw ?? 0),
      refundedKrw: Number(r.refunded_krw ?? 0),
      merchantSubsidyKrw: Number(r.subsidy_krw ?? 0),
      merchantFeeKrw: fee,
    }));
    if (lines.length) await tx.insert(settlementLines).values(lines);
    const sum = (k: 'customerPaidKrw' | 'refundedKrw' | 'merchantSubsidyKrw' | 'merchantFeeKrw') => lines.reduce((a, l) => a + l[k], 0);
    const totals = {
      deliveredCount: lines.length,
      customerPaidKrw: sum('customerPaidKrw'),
      refundedKrw: sum('refundedKrw'),
      merchantSubsidyKrw: sum('merchantSubsidyKrw'),
      merchantFeeKrw: sum('merchantFeeKrw'),
    };
    const [updated] = await tx
      .update(settlements)
      .set({ ...totals, merchantBillKrw: totals.merchantSubsidyKrw + totals.merchantFeeKrw, contractSnapshot: { ...m.contract, isSample: true }, updatedAt: now() })
      .where(eq(settlements.id, st!.id))
      .returning();
    await audit(tx, actor, 'settlement.generate', 'settlement', st!.id, { merchantId, period, lines: lines.length });
    return updated!;
  });
}

/** 전월 DRAFT 정산서 일괄 생성 (job). 이미 확정된 판매사는 건너뛴다 */
export async function generateMonthlyDrafts(actor: Actor, period: string = previousPeriod()) {
  const ms = await getDb().select({ id: merchants.id }).from(merchants);
  let generated = 0;
  let skipped = 0;
  for (const m of ms) {
    try {
      await generateSettlement(actor, m.id, period);
      generated++;
    } catch (e) {
      if (e instanceof AppError && e.code === 'CONFLICT') skipped++;
      else throw e;
    }
  }
  return { period, generated, skipped };
}

export async function confirmSettlement(actor: Actor, id: string, note?: string | null) {
  return getDb().transaction(async (tx) => {
    const [st] = await tx.select().from(settlements).where(eq(settlements.id, id)).for('update');
    if (!st) throw notFound('정산서');
    if (st.status !== 'DRAFT') throw new AppError('CONFLICT', '초안(DRAFT) 정산서만 확정할 수 있습니다.');
    const [u] = await tx
      .update(settlements)
      .set({ status: 'CONFIRMED', confirmedAt: now(), confirmedBy: actor.userId, note: note ?? st.note, updatedAt: now() })
      .where(eq(settlements.id, id))
      .returning();
    await audit(tx, actor, 'settlement.confirm', 'settlement', id, { merchantBillKrw: st.merchantBillKrw });
    return u!;
  });
}

export async function markInvoiced(actor: Actor, id: string) {
  return getDb().transaction(async (tx) => {
    const [st] = await tx.select().from(settlements).where(eq(settlements.id, id)).for('update');
    if (!st) throw notFound('정산서');
    if (st.status !== 'CONFIRMED') throw new AppError('CONFLICT', '확정된 정산서만 청구 완료로 표시할 수 있습니다.');
    const [u] = await tx.update(settlements).set({ status: 'INVOICED', invoicedAt: now(), updatedAt: now() }).where(eq(settlements.id, id)).returning();
    await audit(tx, actor, 'settlement.invoiced', 'settlement', id, {});
    return u!;
  });
}

/** 관리자는 전체, 판매사는 자신의 확정/청구 정산서만 */
export async function listSettlements(actor: Actor, opts: { period?: string; merchantId?: string } = {}) {
  const db = getDb();
  const conds = [];
  if (actor.role === 'ROLE_MERCHANT') {
    if (!actor.merchantId) throw forbidden();
    conds.push(eq(settlements.merchantId, actor.merchantId), sql`${settlements.status} <> 'DRAFT'`);
  } else if (opts.merchantId) conds.push(eq(settlements.merchantId, opts.merchantId));
  if (opts.period) conds.push(eq(settlements.period, opts.period));
  return db
    .select({ s: settlements, merchantName: merchants.name })
    .from(settlements)
    .innerJoin(merchants, eq(merchants.id, settlements.merchantId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(settlements.period), asc(merchants.name));
}

export async function getSettlement(actor: Actor, id: string) {
  const db = getDb();
  const [row] = await db.select({ s: settlements, merchantName: merchants.name }).from(settlements).innerJoin(merchants, eq(merchants.id, settlements.merchantId)).where(eq(settlements.id, id));
  if (!row) throw notFound('정산서');
  if (actor.role === 'ROLE_MERCHANT' && (row.s.merchantId !== actor.merchantId || row.s.status === 'DRAFT')) throw notFound('정산서');
  const lines = await db.select().from(settlementLines).where(eq(settlementLines.settlementId, id)).orderBy(asc(settlementLines.deliveredAt));
  return { ...row, lines };
}

/** 정산서 CSV (고객 PII 미포함) */
export async function settlementCsv(actor: Actor, id: string): Promise<{ filename: string; csv: string }> {
  const d = await getSettlement(actor, id);
  const header = ['shipment_code', 'merchant_order_no', 'delivered_at_kst', 'customer_paid_krw', 'refunded_krw', 'merchant_subsidy_krw', 'merchant_fee_krw', 'merchant_bill_krw'];
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const fmt = (x: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short' }).format(x);
  const body = d.lines.map((l) =>
    [l.shipmentCode, l.merchantOrderNo, fmt(l.deliveredAt), l.customerPaidKrw, l.refundedKrw, l.merchantSubsidyKrw, l.merchantFeeKrw, l.merchantSubsidyKrw + l.merchantFeeKrw].map(esc).join(','),
  );
  const total = ['TOTAL', '', '', d.s.customerPaidKrw, d.s.refundedKrw, d.s.merchantSubsidyKrw, d.s.merchantFeeKrw, d.s.merchantBillKrw].map(esc).join(',');
  await audit(getDb(), actor, 'settlement.export', 'settlement', id, {});
  return { filename: `settlement_${d.s.period}_${d.s.status}.csv`, csv: [header.join(','), ...body, total].join('\n') };
}
