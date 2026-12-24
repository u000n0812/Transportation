import { eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { deliverySlots, users } from '@/server/db/schema';
import { actorFromUser, login, SESSION_COOKIE, type SessionUser } from '@/server/auth/session';
import type { Actor } from '@/server/modules/audit/audit.service';
import { createOrder } from '@/server/modules/merchants/merchant.service';
import { inspectShipment, markArrived } from '@/server/modules/inbound/inbound.service';
import { listAvailableSlots, saveSiteConditions } from '@/server/modules/booking/booking.service';

export const PASSWORD = process.env.DEMO_PASSWORD ?? 'demo1234!';
export const BASE = 'http://localhost:3000';

export type Session = { user: SessionUser; actor: Actor; cookie: string };

export async function loginAs(email: string): Promise<Session> {
  const r = await login(email, PASSWORD, '127.0.0.1');
  return { user: r.user, actor: actorFromUser(r.user), cookie: `${SESSION_COOKIE}=${r.token}` };
}

type Handler<P> = (req: Request, ctx?: { params: Promise<P> }) => Promise<Response>;

/** Next.js route handler 를 실제 Request 로 호출한다 (RBAC/ownership/validation 경로 그대로) */
export async function call<P = Record<string, string>>(handler: Handler<P>, opts: { method?: string; path?: string; body?: unknown; cookie?: string; params?: P; origin?: string } = {}) {
  const method = opts.method ?? (opts.body !== undefined ? 'POST' : 'GET');
  const headers: Record<string, string> = { host: 'localhost:3000' };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET') headers.origin = opts.origin ?? BASE;
  const req = new Request(BASE + (opts.path ?? '/api/test'), { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const res = await handler(req, { params: Promise.resolve((opts.params ?? {}) as P) });
  const json = (await res.json().catch(() => null)) as { ok: boolean; data?: unknown; error?: { code: string; message: string } } | null;
  return { status: res.status, json };
}

let seq = 0;
export function uniq(prefix: string) {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}`;
}

export const SITE = {
  hasElevator: true,
  elevatorUsable: true,
  floor: 5,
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

/** 판매사 주문 → 입고 → 검수 OK → 현장조건 입력까지 마친, 예약 가능한 shipment */
export async function makeBookableShipment(merchant: Session, admin: Session, opts: { sku?: string; district?: string } = {}) {
  const created = await createOrder(merchant.actor, {
    merchantOrderNo: uniq('T'),
    customerName: '테스트고객',
    customerPhone: `0109${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`,
    items: [{ merchantSku: opts.sku ?? 'TABLE-4P', quantity: 1 }],
    destination: { roadAddress: `부산광역시 ${opts.district ?? '해운대구'} 테스트로 ${Math.floor(Math.random() * 900) + 100}`, detailAddress: '101동 1001호', postalCode: null },
    inboundEta: null,
    inboundEtaConfidence: null,
    requestedDate: null,
    specialNotes: null,
  });
  await markArrived(admin.actor, created.shipmentId);
  await inspectShipment(admin.actor, created.shipmentId, { result: 'OK', notes: null, photoFileIds: [], mockPhoto: true, locationCode: 'T-01' });
  await saveSiteConditions({ token: created.bookingToken }, null, SITE);
  return created;
}

export async function firstFittingSlot(token: string) {
  const r = await listAvailableSlots({ token }, null);
  const s = r.slots.find((x) => x.fits);
  if (!s) throw new Error('fitting slot 없음: ' + r.blockers.join(','));
  return s;
}

export async function slotRow(id: string) {
  const [s] = await getDb().select().from(deliverySlots).where(eq(deliverySlots.id, id));
  return s!;
}

export async function userIdOf(email: string) {
  const [u] = await getDb().select().from(users).where(eq(users.email, email));
  return u!.id;
}

/** 기사 확정 (테스트: 운영자 대리 확정 → 해당 날짜 첫 가능 팀) */
export async function driverConfirm(admin: Session, bookingId: string) {
  const { confirmRequestByOps } = await import('@/server/modules/trips/trip.service');
  return confirmRequestByOps(admin.actor, bookingId);
}
