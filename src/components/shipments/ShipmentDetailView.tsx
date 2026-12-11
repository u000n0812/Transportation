import { Badge, StatusBadge, krw } from '@/components/ui';
import { STATUS_LABELS } from '@/server/modules/shipments/state-machine';
import { CLAIM_TYPE_LABELS } from '@/server/modules/claims/claim.service';
import type { getShipmentDetail } from '@/server/modules/shipments/shipment-query';
import { formatSeoul, formatSeoulTime } from '@/server/lib/clock';

export type ShipmentDetail = Awaited<ReturnType<typeof getShipmentDetail>>;

const dt = (d: Date | null | undefined) => (d ? formatSeoul(d) : '-');

export function ShipmentDetailView({ d, actions }: { d: ShipmentDetail; actions?: React.ReactNode }) {
  const s = d.shipment;
  const activeBooking = d.bookings.find((b) => ['PENDING_PAYMENT', 'CONFIRMED', 'COMPLETED'].includes(b.status));
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        <section className="card">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-mono text-lg font-bold">{s.code}</h2>
            <span data-testid="detail-status">
              <StatusBadge status={s.status} />
            </span>
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
            <dt className="text-slate-500">판매사</dt>
            <dd>{d.merchantName}</dd>
            <dt className="text-slate-500">주문번호</dt>
            <dd>{d.order.merchantOrderNo}</dd>
            <dt className="text-slate-500">고객</dt>
            <dd>
              {d.customer.name} {d.customer.phone}
            </dd>
            <dt className="text-slate-500">용량/중량</dt>
            <dd>
              {s.totalCapacityUnits}U / {s.totalWeightKg}kg
            </dd>
            <dt className="text-slate-500">인원/차량</dt>
            <dd>
              {s.requiredWorkers}명 / {s.maxVehicleClass}
            </dd>
            <dt className="text-slate-500">설치</dt>
            <dd>{s.requiresInstallation ? '필요' : '-'}</dd>
            <dt className="text-slate-500">거점 도착</dt>
            <dd>{dt(s.actualArrivalAt)}</dd>
            <dt className="text-slate-500">배송 완료</dt>
            <dd>{dt(s.deliveredAt)}</dd>
          </dl>
          <ul className="mt-3 text-sm">
            {d.items.map((i, k) => (
              <li key={k}>
                {i.sku} · {i.name} × {i.qty}
              </li>
            ))}
          </ul>
          {d.address && (
            <p className="mt-2 text-sm">
              배송지: {d.address.road} {d.address.detail ?? ''} {d.address.district && <Badge>{d.address.district}</Badge>} {!d.address.serviceable && <Badge tone="red">서비스 지역 외</Badge>}
            </p>
          )}
          {s.siteConditions && (
            <p className="mt-1 text-xs text-slate-500">
              현장: {s.siteConditions.floor}층 · 엘리베이터 {s.siteConditions.hasElevator ? (s.siteConditions.elevatorUsable ? '사용가능' : '적재불가') : '없음'}
              {s.siteConditions.stairsWork ? ' · 계단작업' : ''}
              {s.siteConditions.ladderTruckLikely ? ' · 사다리차 예상' : ''}
              {s.siteConditions.disposeExistingFurniture ? ' · 폐기' : ''}
              {s.siteConditions.notes ? ` · ${s.siteConditions.notes}` : ''}
            </p>
          )}
        </section>

        <section className="card">
          <h3 className="mb-2 font-semibold">입고 / 예약</h3>
          <p className="text-sm">
            입고예정일 {d.inbound?.eta ?? '미정'} {d.inbound?.etaConfidence && <Badge tone={d.inbound.etaConfidence === 'LOW' ? 'red' : 'blue'}>{d.inbound.etaConfidence}</Badge>}
            {d.inbound && d.inbound.etaHistory.length > 1 && <span className="ml-2 text-xs text-slate-500">변경 {d.inbound.etaHistory.length - 1}회</span>}
          </p>
          {activeBooking ? (
            <p className="mt-1 text-sm" data-testid="detail-booking">
              예약 {activeBooking.code} · {activeBooking.deliveryDate} {activeBooking.windowStart}~{activeBooking.windowEnd} · {krw(activeBooking.totalKrw)} · <Badge tone="violet">{activeBooking.status}</Badge>
              {activeBooking.provisional && <Badge tone="blue">입고 전 예약</Badge>}
              {activeBooking.needsReschedule && <Badge tone="red">일정 재조정 필요</Badge>}
            </p>
          ) : (
            <p className="mt-1 text-sm text-slate-500">활성 예약 없음</p>
          )}
          {d.bookings.length > 1 && <p className="mt-1 text-xs text-slate-400">예약 이력 {d.bookings.length}건 (취소/실패 포함)</p>}
          {d.payments.length > 0 && (
            <p className="mt-1 text-xs text-slate-500">
              결제: {d.payments.map((p) => `${p.status} ${krw(p.amountKrw)}`).join(' / ')}
            </p>
          )}
          {d.stops.length > 0 && (
            <ul className="mt-2 text-sm">
              {d.stops.map(({ stop, routeDate, driverName, routeStatus }) => (
                <li key={stop.id}>
                  {routeDate} {driverName} · #{stop.sequence} · 예상 {stop.plannedArrivalAt ? formatSeoulTime(stop.plannedArrivalAt) : '-'} · {stop.status}
                  {stop.locked && ' · 고정'} · 경로 {routeStatus}
                  {stop.failReason && <span className="text-rose-600"> · 실패 {stop.failReason}</span>}
                </li>
              ))}
            </ul>
          )}
          {d.pod && (
            <p className="mt-2 text-sm text-emerald-700">
              POD: {dt(d.pod.deliveredAt)} · 수령인 {d.pod.receiverName} · 사진 {d.pod.photoFileIds.length}장{d.pod.installationCompleted ? ' · 설치 완료' : ''}
            </p>
          )}
        </section>

        {(d.claims.length > 0 || d.exceptions.length > 0) && (
          <section className="card">
            <h3 className="mb-2 font-semibold">클레임 / 예외</h3>
            <ul className="space-y-1 text-sm">
              {d.claims.map((c) => (
                <li key={c.id}>
                  <Badge tone="red">클레임</Badge> {c.code} · {CLAIM_TYPE_LABELS[c.claimType]} · {c.status} · {c.description}
                </li>
              ))}
              {d.exceptions.map((e) => (
                <li key={e.id}>
                  <Badge tone="amber">예외</Badge> {e.type} · {e.status} · {e.note ?? ''}
                </li>
              ))}
            </ul>
          </section>
        )}
        {actions}
      </div>

      <aside className="space-y-4">
        <section className="card">
          <h3 className="mb-2 font-semibold">상태 이력</h3>
          <ol className="space-y-1 border-l-2 border-slate-200 pl-3 text-xs">
            {d.history.map((h) => (
              <li key={h.id}>
                <b>{STATUS_LABELS[h.newStatus]}</b> <span className="text-slate-400">{formatSeoul(h.createdAt)}</span>
                <div className="text-slate-500">
                  {h.actorRole}
                  {h.reason ? ` · ${h.reason}` : ''}
                </div>
              </li>
            ))}
          </ol>
        </section>
        {d.notifications.length > 0 && (
          <section className="card">
            <h3 className="mb-2 font-semibold">알림 로그 (mock)</h3>
            <ul className="space-y-1 text-xs">
              {d.notifications.map((n) => (
                <li key={n.id}>
                  {formatSeoul(n.createdAt)} · {n.event} · {n.channel} · {n.recipientMasked} · {n.status}
                </li>
              ))}
            </ul>
          </section>
        )}
      </aside>
    </div>
  );
}
