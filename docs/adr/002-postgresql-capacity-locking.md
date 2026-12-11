# ADR-002: PostgreSQL 기반 capacity 잠금 (오버부킹 방지)

- 상태: 채택

## 맥락
고객 여러 명이 같은 슬롯의 마지막 capacity를 동시에 잡으려 할 수 있습니다. 슬롯 capacity는 건수가 아니라 상품의 `delivery_capacity_unit` 합이며, 결제 중 이탈하는 고객도 있습니다.

## 결정
1. **조건부 원자적 UPDATE**로 hold를 잡습니다.
   `UPDATE delivery_slots SET soft_hold_units = soft_hold_units + u WHERE id = ? AND status <> 'CLOSED' AND reserved_units + soft_hold_units + u <= capacity_units`
   영향 행이 0이면 `CAPACITY_EXCEEDED`를 반환합니다. 행 잠금은 UPDATE 순간에만 걸리므로 경합이 짧습니다.
2. **DB CHECK 제약** `reserved_units + soft_hold_units <= capacity_units`, `>= 0`을 둡니다. 코드 버그가 있어도 DB가 막습니다.
3. **soft hold 10분**(설정값): 결제 확정 시 soft → reserved로 옮기고, 만료되면 해제합니다(job과 lazy 정리). hold 테이블과 슬롯 합계의 정합성을 테스트로 검증합니다.
4. **partial unique index**로 shipment당 ACTIVE hold 1개, 활성 booking 1개, 활성 route stop 1개를 보장합니다.
5. 배차 작업은 날짜별 `pg_advisory_xact_lock`으로 직렬화합니다.
6. 결제는 idempotency key와 webhook 이벤트 ID unique를 사용하고, 처리 실패 시 이벤트 행을 제거해 재시도를 허용합니다.

## 대안
- `SELECT ... FOR UPDATE` 후 계산: 정확하지만 잠금 구간이 길고 코드가 복잡합니다.
- Redis 분산 락: 인프라가 늘어나고, DB와 이중 진실 원천이 생깁니다.
- SERIALIZABLE 격리: 재시도 로직이 필요하고 직렬화 실패 처리가 필요합니다.

## 검증
`tests/integration/concurrency.test.ts`: capacity=1 슬롯에 10건이 동시에 요청하면 정확히 1건이 성공하고 9건은 `CAPACITY_EXCEEDED`입니다(서비스 레벨과 API 레벨 모두).
