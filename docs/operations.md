# 운영 설계 (상태, 예약 규칙, 배차, 예외, KPI)

> 이 문서의 숫자는 모두 **가정값(SAMPLE)**입니다. 실제 값은 관리자 Settings(`system_settings`)와 Pricing 화면에서 바꿉니다.

## 1. Shipment 상태머신
```
CREATED → INBOUND_PENDING ⇄ INBOUND_CONFIRMED → ARRIVED_AT_HUB → INSPECTION_PENDING
   → INSPECTED_OK → STORED → BOOKING_AVAILABLE ⇄ BOOKED ⇄ ALLOCATED → LOADING → OUT_FOR_DELIVERY
   → ARRIVED → (INSTALLING) → DELIVERED → (CLAIM_OPEN ⇄ CLAIM_RESOLVED)
   ↘ INSPECTED_DAMAGED (운영자 판단 후 STORED 또는 RETURN_REQUESTED)
   ↘ DELIVERY_FAILED → BOOKING_AVAILABLE(재배송) 또는 RETURN_REQUESTED → RETURNING → RETURNED
   ↘ CANCELLED (입고 전까지 판매사/운영자)
```
- 입고 전 예약(provisional): ETA 신뢰도가 HIGH 또는 MEDIUM인 `INBOUND_*` 상태에서도 예약할 수 있습니다. booking에 `provisional=true`가 붙고 고객 화면에 "입고 전 예약"으로 안내합니다.
- 역할 제한: 전이 테이블(`src/server/modules/shipments/state-machine.ts`)에 정의되어 있습니다. 예를 들어 기사는 상차 이후 현장 전이만 할 수 있고, 판매사는 입고 ETA/취소/반품요청만 할 수 있습니다.
- 모든 전이는 `shipment_status_history`(from, to, actor, reason)와 `audit_logs`에 남습니다.

## 2. 예약 가능일 (`getEarliestBookableDate`)
| 상태 | 가장 빠른 예약일 | 신뢰도 |
|---|---|---|
| 검수 정상/보관/예약 가능 | 오늘 + max(최소 리드타임, inspected 버퍼) | HIGH |
| 거점 도착, 검수 전 | 오늘 + arrivedUninspected 버퍼 | MEDIUM |
| ETA 확정(HIGH) | ETA + etaHigh 버퍼 | HIGH |
| ETA 미확정(MEDIUM) | ETA + etaMedium 버퍼 | MEDIUM |
| ETA LOW 또는 없음, 검수 파손 | 예약 불가(사유 표시) | LOW |

기본 버퍼(가정값)는 inspected 1일, arrivedUninspected 2일, etaHigh 1일, etaMedium 2일, minLeadDays 1일이고, 예약 범위는 14일입니다.

**ETA 변경 → 예약 영향 분석**: 판매사나 운영자가 ETA를 바꾸면 미리보기(preview)에서 다음을 계산해 보여줍니다.
- 새 예약 가능일
- 기존 예약일이 그보다 이른지
- 결과적으로 일정 재조정이 필요한 예약 목록

적용하면 해당 booking에 `needs_reschedule`가 표시되고, `ETA_CHANGED_AFTER_BOOKING` 예외와 고객 알림이 생성됩니다.

## 3. 슬롯과 capacity
- 슬롯은 날짜 × 권역(zone) × 시간대 단위이며, capacity는 `delivery_capacity_unit` 합으로 관리합니다(상품별 가중치, 가정값 가이드: 소형의자 1, 매트리스 2, 소파 3, 대형장롱 5).
- 상태:
  - 가능: 잔여 > 30%
  - 잔여 적음: ≤ 30%
  - 마감: 잔여 < 요청 단위
  - CLOSED: 운영자가 닫음
- **가짜 가용성 금지**: 슬롯에 capacity가 남아 있어도 다음 조건을 모두 만족해야 고객에게 노출합니다.
  - 그 시간대에 근무하는 팀이 있어야 합니다.
  - 팀 차량에 적재할 수 있어야 합니다.
  - 설치가 필요하면 설치 스킬 인력이 있어야 합니다.
- 운영자는 Capacity 화면에서 슬롯 capacity를 조정하거나 닫을 수 있습니다. 이미 예약된 양보다 낮게 줄일 수는 없습니다(DB CHECK).
- 시간대 할증(예: 저녁)은 PricingRule로 견적에 반영합니다.

## 4. 견적과 취소
- 견적 = PricingRule 합(기본 배송, 크기/중량/거리 추가, 시간대 지정, 저녁·주말 할증, 원거리 지역, 설치, 벽 고정, 추가 인력, 특수 취급, 보관료, 계단 작업·사다리차·기존 가구 이동/폐기(현장 변동), 판매사 지원 차감. 금액은 모두 SAMPLE).
- "현장 변동 가능" 항목(`fieldVariable`)은 견적 화면에 별도로 표시합니다.
- 견적은 30분 유효하며, 예약 확정 시 스냅샷을 저장합니다.
- 취소 정책(`cancellation_policy`): 단계(예약 전, 예약 후, 배차 후, 출발 후)별 허용 여부와 수수료가 설정값으로 정의되어 있습니다. **수수료는 0으로 두었으며, 정책은 미확정입니다**(전자상거래법 검토 필요).

## 5. 배차 (Dispatch)
- 운영자가 통제합니다. 자동 계획은 제안 도구이고, 운영자의 수동 배정과 고정(lock)이 우선합니다.
- 기능:
  - 날짜별 보드에서 미배정 예약과 팀별 route를 보여줍니다.
  - **버튼 배정**: 시간창, 적재, 스킬 위반 시 경고를 띄우고, force로 강행할 수 있으며 강행하면 위반 내용을 기록합니다.
  - **드래그앤드롭** (feature flag `feature_flags.dragDropDispatch`):
    - 미배정 카드를 팀에 놓으면 배정합니다.
    - 다른 팀의 stop을 놓으면 이동합니다. 원래 stop 삭제와 새 팀 배정이 한 트랜잭션이므로, 실패하면 원래 배정이 유지됩니다.
    - 같은 팀의 stop 위에 놓으면 순서를 바꿉니다. 이미 도착/완료한 stop 앞으로는 옮길 수 없습니다.
    - 위반이 있으면 확인 창을 띄운 뒤 force로 처리하고, 감사로그에 `dispatch.transfer` / `dispatch.reorder`를 남깁니다.
  - **자동 계획**: 기본은 greedy insertion입니다. `ROUTING_PROVIDER=ortools`이면 OR-Tools VRPTW를 씁니다(ADR-003).
    - OR-Tools 결과도 같은 시간창/적재 시뮬레이션으로 검증합니다.
    - 실패·타임아웃·검증 불일치면 휴리스틱으로 계획하고 경고를 표시합니다.
  - **Replan**: 고정 stop은 유지하고 나머지만 재계획합니다.
- 동시성: 같은 날짜의 배차 작업은 `pg_advisory_xact_lock`으로 직렬화합니다.
- 경로 시간은 Mock 거리(직선 × 1.35) / 평균 22km/h + stop당 10분 + 층당 계단 4분으로 계산합니다(모두 가정값). 실측 데이터로 보정이 필요합니다.

## 6. 기사 현장
- 순서: route 시작(상차 완료) → stop 도착 → (설치) → 완료(사진과 수령확인은 필수 POD) 또는 실패(사유: 부재, 진입 불가, 파손, 차량 진입 불가, 설치 불가, 수령 거부, 기타).
- 현장 예외(엘리베이터 고장, 추가 계단, 주차 불가 등)는 관리자 Exceptions로 보고합니다.
- 위치정보:
  - 동의와 철회 이력을 남깁니다.
  - 기본은 mock 모드로, 실제 좌표를 저장하지 않습니다.
  - 보존기간(가정 7일)이 지나면 job이 삭제합니다(ADR-005).

## 7. 예외(AD)
관리자 Exceptions 화면에서 유형별로 등록, 조회, 해결할 수 있습니다. 유형:
- 입고 지연, 입고 후 파손, 예약 후 ETA 변경
- 고객 부재, 엘리베이터 고장, 추가 계단, 주차 불가, 차량 진입 불가, 차량보다 큰 물품
- 설치 인력 부족, 기사 결근, 차량 고장
- 오버부킹, 배송 지연, 고객 일정 변경, 판매사 취소
- 부분 배송, 부분 파손, 재배송, 기타

## 8. KPI (C)와 실증 가설
관리자 KPI 화면(`/admin/kpis`)에서 확인합니다. 실데이터가 없으므로 seed 기반 값이며 화면에 SAMPLE로 표시됩니다.

| 가설 | 측정 KPI |
|---|---|
| H1 고객이 날짜·시간을 직접 고르는 것을 선호 | 링크 오픈 → 예약 완료 전환율, 슬롯 선택 단계 이탈, NPS |
| H2 실제 capacity 기반 예약이 일정 변경과 실패를 줄임 | 일정 변경률, 첫 시도 성공률, 재배송률, 정시율 |
| H3 입고 전 예약도 충분히 안정적 | provisional 예약의 변경·취소율 vs 입고 후 예약 |
| H4 공동 거점과 혼적이 route 효율을 높임 | route당 stop 수, route당 판매사 수, 배송당 km, capacity 사용률 |
| H5 현장조건 사전 수집이 현장 실패를 줄임 | 진입·설치 실패율, 추가요금 발생률, ETA 오차(분) |
| H6 판매사가 비용을 낼 만큼 가치가 있음 | 판매사 보조금·수수료 수익, 주문당 공헌이익(단위경제성) |

### 분석 이벤트 (AN)
`merchant_order_created → booking_link_issued → booking_link_opened → address_entered → site_conditions_completed → slot_list_viewed → slot_selected → quote_viewed → booking_started → payment_confirmed / booking_completed`

부가 이벤트: `booking_failed_capacity`, `booking_rescheduled`, `booking_cancelled`, `delivery_started`, `delivery_completed`, `delivery_failed`, `claim_created`, `feedback_submitted`.

이벤트는 `analytics_events` 테이블에 기록되며 PII는 넣지 않습니다(id와 범주형 속성만).

## 9. 단위경제성 계산기 (AC)
`unit_economics` 설정(SAMPLE)을 관리자 Settings에서 편집할 수 있습니다. KPI 화면은 다음을 계산합니다.
- 주문당 매출: 고객 결제 + 판매사 보조금 + 수수료
- 변동비:
  - route에 배분하는 비용: 인건비, 보조 인력, 차량 일비, 유류(km), 통행료
  - 주문 단위 비용: 창고 취급, 보관, PG 수수료율, 알림, 클레임 기대비용
- 공헌이익, route당 매출·비용, km당 매출

**모든 입력값은 가정값이며, 계약과 실측으로 교체해야 합니다.**

## 10. 반품 회수
- 상태 흐름: `RETURN_REQUESTED` → (`RETURNING`) → `RETURNED`.
  - 일반 상태 전이 API로는 RETURN_* 상태로 바꿀 수 없습니다. 반드시 반품 API(`/api/returns/**`)를 거칩니다.
- 요청: 판매사 또는 운영자가 사유와 함께 요청합니다. 활성 예약(배송 예정)이 있으면 먼저 취소해야 합니다.
- **고객에게 배송된 물품**(delivered_at 있음): 방문 회수 일정을 잡습니다.
  - 회수 슬롯은 배송과 **같은 capacity 모델**을 씁니다(조건부 UPDATE, 팀 근무/커버리지).
  - 회수 일정이 잡히면 고객에게 알림을 보냅니다. 취소하면 capacity를 반환합니다.
- **거점 보관 중인 물품**: 방문 없이 거점 → 판매사로 반출합니다.
- 운영자가 회수 완료 → 판매사 인계 완료 처리를 하면 판매사에 알림을 보냅니다.
- **회수 배차**: 회수 일정은 route stop(`kind=PICKUP`)으로 배송 stop과 같은 route에 들어갑니다.
  - 자동 계획/Replan이 그 날짜의 예정된 회수를 함께 계획합니다(휴리스틱·OR-Tools 공통). 시간창은 회수 일정, 작업시간은 기본 + 취급 + 계단(설치 없음)입니다.
  - 적재는 보수적으로 계산합니다: 회수 물품도 차량 적재 합계에 더합니다(배송으로 비운 공간 재사용을 가정하지 않음).
  - 배차 보드의 "반품 회수 예정" 카드를 팀으로 끌어 놓거나 배정 버튼으로 수동 배정할 수 있습니다. 종료된 route에는 배정할 수 없습니다.
  - 회수 일정을 취소하면 대기 중인 회수 stop도 route에서 빠집니다. 기사가 이미 도착했으면 취소할 수 없고 기사 화면에서 실패 처리합니다.
- **기사 현장**: 회수 stop은 상차·설치 단계가 없습니다. 도착 → 물품 상태 사진 + 인계 확인 → 회수 완료(`RETURNING`).
  - 회수 실패(부재 등)면 회수 일정이 취소되고 capacity가 반환됩니다. 반품 요청 상태는 유지되어 새 일정을 잡을 수 있습니다. 현장 예외로도 기록합니다.
- KPI의 정시 도착률, 1회 배송 성공률은 배송 stop만 집계합니다.

## 11. 월 정산
- 대상: 해당 월(KST)에 배송 완료된 건, 판매사 단위. 이미 다른 정산서에 포함된 건은 제외합니다.
- 금액:
  - 판매사 청구액 = 주문당 수수료(판매사 계약의 `merchantFeeKrwPerOrder`, 없으면 0)
  - 판매사 보조금 = 견적 시점 `discountKrw`
  - 고객 결제액 = 확정 결제 금액
  - 계약 스냅샷을 정산서에 저장합니다.
- 흐름: 초안(DRAFT, 재계산 가능) → 확정(CONFIRMED, 판매사 공개) → 청구(INVOICED).
  - 동시 생성은 advisory lock으로 직렬화합니다.
- worker가 매월 1~3일에 전월 초안을 자동 생성합니다.
- CSV에는 개인정보(이름, 전화, 주소)를 넣지 않습니다.
- **세금계산서 발행 주체, 정산 주기, 수수료 구조는 사업 개시 전 전문가 검토 사항입니다**(`legal-ops-checklist.md` §5).
  - 현재 수수료 값은 계약 데이터에 따른 샘플값입니다.
