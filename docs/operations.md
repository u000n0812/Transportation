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
  - **자동 계획**: greedy insertion 방식입니다.
  - **Replan**: 고정 stop은 유지하고 나머지만 재계획합니다.
- 동시성: 같은 날짜의 배차 작업은 `pg_advisory_xact_lock`으로 직렬화합니다.
- 경로 시간은 Mock 거리(직선 × 1.35) / 평균 22km/h + stop당 10분 + 층당 계단 4분으로 계산합니다(모두 가정값). 실측 데이터로 보정이 필요합니다.

### 5-1. 귀로 집하 (빈 차 복귀 방지)
- 판매사가 거점 입고 전 배송 건에 대해 출고지·집하일·시간대를 요청합니다(`inbound_pickups`). 출고지는 서비스 권역 안이어야 합니다.
- 자동 배차가 배송을 먼저 배치한 뒤 집하를 넣습니다. 집하는 **그날 배송하러 나가는 차량에만** 결합하고, 집하만을 위한 빈 차 왕복은 만들지 않습니다. 결합하지 못하면 사유와 함께 미결합으로 남깁니다.
- 적재는 거점 출발 시 배송 물품 전량으로 시작합니다. 배송 stop 에서 내리고 집하 stop 에서 싣습니다. **모든 구간**에서 적재 단위와 중량이 차량 한도 이하여야 합니다. 그래서 집하는 배송으로 비운 공간이 생긴 뒤(대개 복귀 경로)에 들어갑니다.
- 공차 km 는 적재 0 상태로 달린 구간 거리입니다. route 마다 `planned_empty_km`(결합 후)와 `baseline_empty_km`(같은 순서에서 집하를 뺐을 때)를 저장하고, 배차 보드에서 절감 km 를 보여줍니다(mock 거리행렬 기준 계획값).
- 기사: 상차 단계에서는 배송 물품만 싣습니다. 집하 stop 은 도착 → 인계자·사진 확인 → 집하 완료(또는 집하 실패) 순서입니다. 집하된 상품의 거점 도착·검수는 기존 입고 흐름으로 처리합니다.
- 기사 보상 단가와 판매사 집하 요금은 정하지 않았습니다(사업 결정 사항).

### 5-2. 희망 수령일과 공개 일정
- 예약 링크의 "받고 싶은 날" 입력은 `evaluateDesiredDate`(서버·클라이언트 공용 순수 함수)로 판정합니다. 결과는 가능 / 입고 전 / 마감 / 예약 범위 밖이며, 불가하면 가까운 가능일 최대 3개를 제시합니다. 판매사가 주문에 적은 희망일이 있으면 기본값으로 씁니다.
- 공개 일정(`/schedule`, `GET /api/public/availability?district=`)은 로그인 없이 권역의 시간대 상태(가능/잔여 적음/마감)만 보여줍니다. 근무 팀이 시간대를 커버하지 못하면 마감으로 표시합니다. 고객 정보, 예약 건수, 잔여 수치는 노출하지 않고, IP 당 분당 60회로 제한합니다.

### 5-3. 기사 운행 확정 → 고객 결제(24시간) → 배송일 17시 정산
흐름: 고객 예약 신청 → 기사 운행 확정 → 고객 결제 → 배송 → 정산
1. **예약 신청** (고객): 시간대를 고르고 견적을 확인하면 `PENDING_PAYMENT` + `driver_confirmed_at = null`(기사 확정 대기)로 저장됩니다. hold 는 즉시 reserved 로 전환되어 용량을 확보합니다. 결제는 아직 열리지 않습니다.
2. **운행 일정 보드** (기사, `/driver/board`): 날짜별로 본인 팀(차량·인원·근무시간), 권역별 확정 대기 요청(구·시간대·적재·중량·필요 인원·설치·재고 상태·예상 수입), 같은 날 귀로 집하 요청을 봅니다. 고객 이름·연락처·상세주소는 보이지 않습니다.
   - 운행 방식: `ONE_WAY` 는 선택한 배송만, `ROUND_TRIP` 은 같은 권역의 REQUESTED 귀로 집하까지 결합합니다.
   - 팀 능력(인원·차량 등급·스킬·근무시간)으로 못 받는 요청은 이유를 표시하고 선택할 수 없습니다. 거점 입고·검수 전(재고 미확정) 요청도 선택할 수 없습니다.
   - 미리보기는 기존 확정 stop 을 유지한 채 엔진으로 넣어 보고 순서·ETA·총 km·공차 km(왕복이면 빈 차 복귀 기준과 비교)·예상 수입을 보여줍니다.
3. **운행 확정** (`confirmTrip`): 출발 전날까지 가능합니다. 날짜 단위 advisory lock 안에서 다시 검증하고, 하나라도 넣을 수 없으면 아무것도 확정하지 않습니다.
   - 확정 stop 은 locked 이며, route 에 `trip_direction`·`trip_zone`·`driver_confirmed_at` 을 기록합니다. 자동 계획(planRoutes)은 기사 확정 route 를 건드리지 않습니다.
   - 예약에 `driver_confirmed_at`, `payment_due_at = min(확정 + 24시간, 배송일 0시)` 를 기록하고 고객에게 `DRIVER_CONFIRMED` 알림을 보냅니다.
   - 운영자는 Dispatch 의 "결제 전 예약 신청" 에서 대리 확정할 수 있습니다(그날 근무 팀 중 넣을 수 있는 첫 팀).
4. **결제** (고객): 예약 링크에 확정된 차량·기사·작업 인원·재고 상태·예상 도착·결제 기한이 표시되고, 그때만 결제할 수 있습니다. 결제 완료 시 shipment 는 `BOOKED → ALLOCATED` 가 됩니다. 기사 확정 예약은 고객 일정 변경 버튼이 없고(날짜 고정), 취소·환불만 가능합니다.
5. **미결제·미확정 정리** (job `expireUnpaidBookingsJob`): 결제 기한이 지난 예약은 `CANCELLED (PAYMENT_EXPIRED)` 로 바뀌고, 용량을 반환하고 운행 stop 을 제거한 뒤 경로를 재계산하며 고객에게 알립니다. 배송일까지 기사 확정이 없는 신청은 `NO_DRIVER` 로 취소하고 다른 날짜 선택을 안내합니다. 출발(startRoute) 시 미결제 stop 은 싣지 않고 제외합니다.
6. **정산** (`driver_payouts`, job `runPayoutsJob`): 결제 완료 시 `SCHEDULED`(배송일 17:00, `payout.payoutTime`)로 생성됩니다. 17시 이후 job 이 배송 stop `COMPLETED` 를 확인한 건만 `PAID`(mock provider, 실제 송금 없음)로 바꿉니다. 미완료·실패 건은 `ON_HOLD` 로 사유를 기록하고, 완료가 나중에 확인되면 다음 job 에서 지급합니다. 예약 취소 시 `CANCELLED` 가 됩니다.
   - 지급 비율 `payout.driverShareRate` = 1(수수료 0, 가정값). 수수료와 원천징수는 사업·세무 결정 사항입니다.
   - 결제대금을 플랫폼이 받아 지급하는 구조의 전자금융·정산대행 해당 여부는 사업 개시 전 전문가 검토가 필요합니다(`docs/division-of-labor.md` 3절).

### 5-4. 수령일 고정과 기사 대체
- **원칙**: 기사가 확정한 예약의 날짜·시간대는 회사(기사·운영자) 사정으로 바꾸지 않습니다. 담당 기사만 바뀔 수 있고, 그것도 다른 기사가 같은 날짜·시간대로 넘겨받을 때뿐입니다.
- **차단 지점**:
  - 고객 일정 변경 API(`rescheduleBooking`)
  - 운영자 배차 해제(`unassignStop`)
  - 자동 계획(기사 확정 route 동결)
  - 고객 재선택(`createHold`)
  - DB 트리거 `bookings_lock_confirmed`: 기사 확정 후 `delivery_date`·`window_*`·`slot_id`·`driver_pay_krw`·`driver_fee_rate` 변경을 거절합니다(애플리케이션 우회 방지).
- **대체 흐름** (`driver_replacements`):
  1. 기사가 보드의 확정 운행에서 배송 1건에 "대체 요청"을 올립니다(사유 선택). 요청만으로는 운행에서 빠지지 않고, 원래 기사가 계속 책임집니다.
  2. 같은 날짜에 근무하는 다른 기사는 보드의 "대체 요청"에서 넘겨받습니다. 팀 능력(인원·차량 등급·스킬)이 맞지 않으면 이유를 표시합니다. 수락 시 고객 시간대 그대로 자기 운행에 넣을 수 있는지 엔진으로 검증합니다.
  3. 수락되면 원래 stop 은 REMOVED, 새 기사 route 에 locked stop 으로 들어가고 두 route 의 시간을 다시 계산합니다. 정산 레코드의 지급 대상이 새 기사로 바뀝니다(보상액은 그대로). 고객에게 `DRIVER_CHANGED`(날짜·시간 그대로) 알림을 보냅니다.
  4. 배송일 0시 6시간 전(전날 18시, `replacement.escalateHoursBefore`)까지 수락자가 없으면 job 이 `ESCALATED` 로 올립니다. 운영자는 Dispatch 의 "기사 대체 요청" 에서 그날 근무 기사를 골라 대체 배정합니다.
  5. 원래 기사가 요청을 철회하거나 운행을 시작하면 요청은 `CANCELLED` 가 됩니다. 예약이 취소돼도 같습니다.
- **대체 기사도 없을 때**: 날짜를 바꾸지 않고 운영자가 근무를 추가 편성합니다. 그래도 안 되면 고객에게 전액 환불하거나 고객이 고른 다른 날짜로 재예약합니다(정책 결정 사항, 자동화하지 않음).

### 5-5. 수수료·보상 단가 유지
- 정책은 `fee_policies` 에 버전으로 저장하고, 관리자 `/admin/fees` 에서 예약합니다. 서버가 다음을 강제합니다.
  - 기본 수수료율 ≤ 상한(`payout.maxFeeRate`, 15% 가정값)
  - 적용일 ≥ 오늘 + 고지 기간(`payout.noticeDays`, 14일). 예정 변경은 기사 보드에 공지합니다.
  - 최저 보상(건당·시간당)은 낮출 수 없습니다.
- 건별 계산(`computeDriverPay`):
  - 기본율에서 조기 확정(배송일 N일 전) 할인과 왕복(귀로 집하) 할인을 뺍니다. 두 할인 모두 플랫폼 비용이 실제로 줄어드는 행동입니다.
  - 그다음 상한을 적용합니다.
  - 최저 보상(max(건당, 시간당 × 예상 작업시간))에 못 미치면 수수료를 먼저 줄입니다(0까지).
  - 그래도 모자라면 '단가 미달'로 표시해 가격 조정 대상으로 올립니다. 기사 몫은 깎지 않습니다.
- **소급 금지**: 운행 확정 순간의 수수료율·보상액을 예약(`driver_fee_rate`, `driver_pay_krw`)에 고정합니다. 이후 정책 변경이나 기사 대체에도 유지되고, DB 트리거가 변경을 막습니다. 정산(`driver_payouts`)에 결제액·수수료·지급액을 남기고, 기사 화면에 공개합니다.
- **정액제(`SUBSCRIPTION`)**: 건당 수수료 0%, 월 정액(청구 기능은 미구현). 개정 화물자동차 운수사업법(2027-09 시행 예정)이 주선업 허가 없는 건당 수수료를 금지할 가능성에 대비한 것입니다(`docs/legal-review.md`).
- 수수료율과 최저 보상은 모두 가정값입니다. 실제 값은 원가(차량·연료·인건비)와 시장 단가를 조사해 정해야 합니다.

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
