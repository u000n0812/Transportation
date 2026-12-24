import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type Tx } from '../../db/client';
import { drivers, merchants, shipments, supportMessages, supportTickets } from '../../db/schema';
import { now } from '../../lib/clock';
import { AppError, forbidden, notFound } from '../../lib/errors';
import { shortCode } from '../../lib/ids';
import { audit, type Actor } from '../audit/audit.service';
import { notify } from '../notifications/notification.service';
import { getSetting } from '../settings/settings.service';
import { assertShipmentAccess } from '../shipments/transition.service';

export const TICKET_CATEGORIES = ['SCHEDULE', 'DELIVERY_STATUS', 'PAYMENT', 'AREA_REQUEST', 'FIELD_HELP', 'SETTLEMENT', 'OTHER'] as const;
export const TICKET_CATEGORY_LABELS: Record<string, string> = { SCHEDULE: '일정', DELIVERY_STATUS: '배송 상태', PAYMENT: '결제·환불', AREA_REQUEST: '서비스 지역 요청', FIELD_HELP: '현장 도움', SETTLEMENT: '정산', OTHER: '기타' };
export const REQUESTER_LABELS: Record<string, string> = { CUSTOMER: '고객', DRIVER: '기사', MERCHANT: '판매사', STAFF: '운영팀' };

export const CreateTicketSchema = z.object({ category: z.enum(TICKET_CATEGORIES), body: z.string().trim().min(2).max(1000), shipmentId: z.string().uuid().nullable().optional() });
export const TicketMessageSchema = z.object({ body: z.string().trim().min(1).max(1000), close: z.boolean().default(false) });

type Party = 'CUSTOMER' | 'DRIVER' | 'MERCHANT' | 'STAFF';
function partyOf(actor: Actor): Party {
  switch (actor.role) {
    case 'CUSTOMER_LINK':
    case 'ROLE_CUSTOMER':
      return 'CUSTOMER';
    case 'ROLE_DRIVER':
    case 'ROLE_INSTALLER':
      return 'DRIVER';
    case 'ROLE_MERCHANT':
      return 'MERCHANT';
    case 'ROLE_ADMIN':
    case 'ROLE_SUPPORT':
      return 'STAFF';
    default:
      throw forbidden();
  }
}

/** 배송 당일 진행 중인 건과 기사 현장 문의는 짧은 기한(분), 나머지는 시간 단위 기한 (값은 가정값) */
async function dueAt(tx: Tx, urgent: boolean): Promise<Date> {
  const sla = await getSetting('support_sla', tx);
  return new Date(now().getTime() + (urgent ? sla.urgentMinutes * 60_000 : sla.ticketHours * 3_600_000));
}

/** 문의 접수. 고객은 예약 링크로 로그인 없이, 기사·판매사는 로그인 후 남긴다. 답변 기한이 바로 정해진다 */
export async function createTicket(actor: Actor, input: z.infer<typeof CreateTicketSchema>) {
  const party = partyOf(actor);
  if (party === 'STAFF') throw new AppError('BAD_REQUEST', '운영팀은 문의에 답변만 할 수 있습니다.');
  return getDb().transaction(async (tx) => {
    const s = input.shipmentId ? (await tx.select().from(shipments).where(eq(shipments.id, input.shipmentId)))[0] : undefined;
    if (input.shipmentId && !s) throw notFound('배송 건');
    if (s) await assertShipmentAccess(tx, s, actor);
    else if (party === 'CUSTOMER') throw new AppError('VALIDATION_ERROR', '배송 건을 지정해 주세요.');
    const urgent = input.category === 'FIELD_HELP' || Boolean(s && ['LOADING', 'OUT_FOR_DELIVERY', 'ARRIVED', 'INSTALLING'].includes(s.status));
    const [t] = await tx
      .insert(supportTickets)
      .values({
        code: shortCode('QA'),
        shipmentId: s?.id ?? null,
        merchantId: party === 'MERCHANT' ? (actor.merchantId ?? null) : null,
        driverId: party === 'DRIVER' ? (actor.driverId ?? null) : null,
        requester: party,
        category: input.category,
        dueAt: await dueAt(tx, urgent),
      })
      .returning();
    await tx.insert(supportMessages).values({ ticketId: t!.id, author: party, authorUserId: actor.userId, body: input.body });
    await audit(tx, actor, 'support.create', 'support_ticket', t!.id, { category: input.category, urgent });
    return t!;
  });
}

/** 추가 메시지(문의자) 또는 답변(운영팀). 문의자가 다시 쓰면 답변 대기로 돌아가고 기한도 새로 잡힌다 */
export async function addTicketMessage(actor: Actor, ticketId: string, input: z.infer<typeof TicketMessageSchema>) {
  const party = partyOf(actor);
  return getDb().transaction(async (tx) => {
    const [t] = await tx.select().from(supportTickets).where(eq(supportTickets.id, ticketId)).for('update');
    if (!t) throw notFound('문의');
    if (party !== 'STAFF') {
      const [s] = t.shipmentId ? await tx.select().from(shipments).where(eq(shipments.id, t.shipmentId)) : [];
      if (t.requester !== party) throw forbidden();
      if (party === 'DRIVER' && t.driverId !== actor.driverId) throw forbidden();
      if (party === 'MERCHANT' && t.merchantId !== actor.merchantId) throw forbidden();
      if (party === 'CUSTOMER') await assertShipmentAccess(tx, s!, actor);
    }
    await tx.insert(supportMessages).values({ ticketId: t.id, author: party, authorUserId: actor.userId, body: input.body });
    const staff = party === 'STAFF';
    const [u] = await tx
      .update(supportTickets)
      .set(staff ? { status: input.close ? 'CLOSED' : 'ANSWERED', firstRespondedAt: t.firstRespondedAt ?? now(), updatedAt: now() } : { status: 'OPEN', dueAt: t.status === 'OPEN' ? t.dueAt : await dueAt(tx, t.category === 'FIELD_HELP'), updatedAt: now() })
      .where(eq(supportTickets.id, t.id))
      .returning();
    if (staff && t.requester !== 'DRIVER' && t.shipmentId) await notify(tx, 'SUPPORT_REPLIED', { shipmentId: t.shipmentId, recipient: t.requester === 'MERCHANT' ? 'MERCHANT' : 'CUSTOMER', vars: { ticket: t.code } });
    await audit(tx, actor, staff ? 'support.reply' : 'support.message', 'support_ticket', t.id);
    return u!;
  });
}

/** 운영팀: 전체(답변 대기 먼저, 기한 순) / 기사·판매사: 본인 문의 */
export async function listTickets(actor: Actor) {
  const db = getDb();
  const party = partyOf(actor);
  const where = party === 'STAFF' ? undefined : party === 'DRIVER' ? and(eq(supportTickets.requester, 'DRIVER'), eq(supportTickets.driverId, actor.driverId!)) : party === 'MERCHANT' ? and(eq(supportTickets.requester, 'MERCHANT'), eq(supportTickets.merchantId, actor.merchantId!)) : null;
  if (where === null) throw forbidden();
  const rows = await db
    .select({ t: supportTickets, shipmentCode: shipments.code, driverName: drivers.name, merchantName: merchants.name })
    .from(supportTickets)
    .leftJoin(shipments, eq(shipments.id, supportTickets.shipmentId))
    .leftJoin(drivers, eq(drivers.id, supportTickets.driverId))
    .leftJoin(merchants, eq(merchants.id, supportTickets.merchantId))
    .where(where)
    .orderBy(desc(supportTickets.createdAt))
    .limit(100);
  const msgs = rows.length ? await db.select().from(supportMessages).where(inArray(supportMessages.ticketId, rows.map((r) => r.t.id))).orderBy(asc(supportMessages.createdAt)) : [];
  const at = now();
  return rows
    .map((r) => ({
      ...r.t,
      shipmentCode: r.shipmentCode,
      from: r.driverName ?? r.merchantName ?? REQUESTER_LABELS[r.t.requester]!,
      overdue: r.t.status === 'OPEN' && r.t.dueAt < at,
      messages: msgs.filter((m) => m.ticketId === r.t.id).map((m) => ({ id: m.id, author: m.author, body: m.body, at: m.createdAt })),
    }))
    .sort((a, b) => Number(b.status === 'OPEN') - Number(a.status === 'OPEN') || (a.status === 'OPEN' ? a.dueAt.getTime() - b.dueAt.getTime() : b.updatedAt.getTime() - a.updatedAt.getTime()));
}
