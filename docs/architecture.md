# 아키텍처 (BigSlot MVP)

## 1. 형태: 모듈러 모놀리스
하나의 Next.js 애플리케이션과 하나의 PostgreSQL로 구성합니다. 근거는 ADR-001에 있습니다.

```
[Browser 375px+] ── Next.js App Router
                     ├─ pages (/admin /merchant /driver /customer /b/[token])  ← 표시만, 도메인 로직 없음
                     └─ /api/** route handler (apiRoute 래퍼: 인증·RBAC·CSRF·rate limit·Zod·에러 포맷)
                            │
                            ▼
                     src/server/modules/*  (도메인 서비스, 트랜잭션 경계)
                            │
                ┌───────────┼──────────────────────────────┐
                ▼           ▼                              ▼
           PostgreSQL   Provider adapters               Jobs (npm run worker: DB queue / npm run jobs: cron)
                                    └─ OR-Tools Python worker (stdin/stdout JSON, 선택)
           (Drizzle)    Map·Payment·Notification·       hold 만료, 전날 알림,
                        Storage·Routing·Analytics       위치 데이터 삭제
```

### 모듈 목록 (`src/server/modules`)
| 모듈 | 책임 |
|---|---|
| shipments | 상태머신(`state-machine.ts`), 전이 서비스(이력+감사로그), 조회(소유권 검사, 마스킹) |
| inbound | 입고 ETA·신뢰도, 거점 도착, 검수(사진 체인), ETA 변경 영향 분석 |
| booking | 예약 가능일(`getEarliestBookableDate`), 슬롯 노출, hold, 예약 확정·취소·변경, 고객 컨텍스트 |
| capacity | 슬롯 capacity 원자적 증감(조건부 UPDATE), 상태(가능/잔여 적음/마감) |
| pricing | PricingRule 기반 견적, 현장 변동 항목 표시, 스냅샷 |
| payments | PaymentProvider(Mock), 서버 금액 재검증, idempotency, webhook 서명·중복 방지, 환불 |
| dispatch | 배차 보드, 수동 배정, 자동 계획, Replan(고정 stop 유지), 날짜별 advisory lock |
| routing | `RoutingEngine` 인터페이스, HeuristicRoutingEngine(greedy insertion), ORTools stub |
| driver | 기사 route·stop 실행, POD, 실패 사유, 위치정보 동의·수집(mock)·보존기간 삭제 |
| claims | 클레임 유형·상태, 손상 단계, 사진 체인 |
| exceptions | 운영 예외 등록·해결(관리자 Exceptions 화면) |
| notifications | NotificationProvider(Mock) + NotificationLog(수신자 마스킹) |
| merchants | 판매사 주문, CSV 업로드, 상품, 예약 링크, 월별 집계, 정산 export |
| kpi / analytics | KPI 계산, 단위경제성(SystemSetting 기반), 분석 이벤트 |
| settings / audit / privacy / jobs | 설정(기본값+DB override), 감사로그, 삭제 요청·익명화, 백그라운드 작업 |

## 2. 핵심 흐름과 안전장치

### 2.1 예약(오버부킹 방지) — ADR-002
1. 슬롯 목록은 **예약 가능일(입고 상태·ETA 신뢰도 + 버퍼)**, 서비스 지역, **해당 창에 근무하는 팀(차량 적재, 설치 인력 스킬)**, 그리고 실제 잔여 capacity를 모두 만족할 때만 노출합니다.
2. hold는 단일 조건부 UPDATE로 잡습니다:
   ```sql
   UPDATE delivery_slots SET soft_hold_units = soft_hold_units + :u
    WHERE id = :slot AND status <> 'CLOSED' AND reserved_units + soft_hold_units + :u <= capacity_units
   ```
   영향을 받은 행이 0이면 `CAPACITY_EXCEEDED`를 반환합니다. DB CHECK 제약(`reserved+soft_hold <= capacity`)이 이중 안전장치입니다.
3. hold는 10분(설정값) 후 만료되며, 만료 hold는 job과 API 호출 시 lazy하게 해제합니다.
4. 결제 확정은 hold → reserved로 옮기고 booking을 확정합니다. 금액은 서버가 저장한 견적으로 재검증하고, 같은 idempotency key로는 한 번만 처리합니다.
5. partial unique index로 shipment당 ACTIVE hold 1개, 활성 booking 1개, 활성 route stop 1개를 보장합니다.
6. 테스트: capacity=1 슬롯에 10건이 동시에 요청하면 정확히 1건만 성공합니다(서비스 레벨과 API 레벨 모두).

### 2.2 상태머신
명시적 전이 테이블(`TRANSITION_RULES`)에서 전이마다 허용 역할을 제한합니다.
소유 범위(판매사 본인 주문, 배정 기사, 링크 토큰 고객)는 서비스에서 추가로 검사합니다.
모든 전이는 `shipment_status_history`와 `audit_logs`에 기록합니다.

### 2.3 시간
DB에는 UTC(`timestamptz`)로 저장하고, 화면 표시와 날짜 계산은 Asia/Seoul을 사용합니다(`lib/clock.ts`).
배송일과 시간대는 현지 날짜 문자열과 `HH:MM`으로 저장합니다(시간대 개념 자체가 현지 시각이므로).
테스트에서는 `setClock`으로 시각을 고정합니다.

### 2.4 금액
모든 금액은 KRW 정수(`integer`)로 다룹니다. 견적과 예약에는 PricingRule 스냅샷을 저장해, 규칙이 나중에 바뀌어도 기존 예약 금액은 변하지 않습니다.

## 3. Provider adapter — ADR-004
| 인터페이스 | 구현 | 선택 env |
|---|---|---|
| MapProvider | MockMapProvider(구 단위 좌표, haversine×보정계수) / Kakao·Naver 자리 | `MAP_PROVIDER` |
| PaymentProvider | MockPaymentProvider(HMAC webhook) | `PAYMENT_PROVIDER` |
| NotificationProvider | MockNotificationProvider(로그 저장) | `NOTIFICATION_PROVIDER` |
| StorageProvider | LocalStorageProvider(`storage/uploads`) | `STORAGE_PROVIDER` |
| RoutingEngine | HeuristicRoutingEngine / OrToolsRoutingEngine(stub) | `ROUTING_PROVIDER` |
| AnalyticsProvider | DbAnalyticsProvider(`analytics_events`) | `ANALYTICS_PROVIDER` |

실제 adapter를 붙일 때의 원칙:
- 공식 문서의 최신 버전을 재확인합니다. 이 MVP 작성 환경에서는 Kakao/Naver/PG 문서 사이트에 접근할 수 없어 실제 API를 확인하지 못했습니다.
- 키는 env로만 주입합니다.
- 실패 시 재시도/idempotency를 지원하고, 응답 원문을 로그에 남기지 않습니다(PII).

## 4. 보안
- 세션: DB 세션 + `bs_session` 쿠키(HttpOnly, SameSite=Lax, prod에서 Secure). 비밀번호는 scrypt로 해시합니다.
- RBAC: `auth/rbac.ts`의 역할 → 권한 매핑. WAREHOUSE/INSTALLER/SUPPORT/FINANCE 역할은 매핑까지 정의되어 있습니다.
- 서버측 인가: 모든 API에서 권한과 소유권을 검사합니다. 화면 숨김에만 의존하지 않습니다.
- CSRF: 상태 변경 요청은 Origin과 Host가 일치해야 하며, SameSite 쿠키를 함께 씁니다.
- Rate limit: 로그인, 예약 링크, hold, 결제, 업로드, 위치, MFA API에 적용합니다.
  - `RATE_LIMIT_STORE=memory`(기본, 단일 인스턴스) 또는 `db`(PostgreSQL `rate_limit_buckets` 원자적 upsert, 다중 인스턴스 공유).
  - DB 오류 시 메모리로 fallback합니다.
- 콘솔 보안 (ADMIN/WAREHOUSE/SUPPORT/FINANCE):
  - TOTP 2단계 인증(RFC 6238, ±1 step, 같은 step 재사용 차단). 비밀키는 PII와 같은 키로 암호화해 저장합니다.
  - `ADMIN_2FA_REQUIRED=true`면 등록 전까지 콘솔 API와 화면을 막고 등록 화면만 보여줍니다.
  - `ADMIN_IP_ALLOWLIST`(정확 IP / IPv4 CIDR): 로그인, API, 페이지 모두에서 검사합니다.
    - 클라이언트 IP(`lib/client-ip.ts`)는 X-Forwarded-For의 **오른쪽에서 `TRUSTED_PROXY_HOPS`번째 값**(우리 프록시가 기록한 값)입니다. 맨 앞 값은 클라이언트가 위조할 수 있으므로 쓰지 않습니다.
    - 같은 값을 rate limit 키와 감사로그에도 씁니다. 프록시 없이 Next 서버를 직접 노출하면 위조를 막을 수 없으므로 운영에서는 반드시 프록시 뒤에 둡니다.
  - TOTP 등록 QR은 서버에서 SVG로 생성합니다(비밀키를 외부 QR 서비스로 보내지 않음).
- PII:
  - 전화번호와 상세주소는 AES-256-GCM으로 암호화해 저장합니다(`*_enc`).
  - 고객 식별에는 HMAC 전화번호 해시를 씁니다.
  - 판매사와 기사 화면에는 필요한 최소한만 보여줍니다(마스킹).
  - logger와 알림 로그는 마스킹합니다.
- 삭제 요청: 물리 삭제 대신 익명화하고, 보존 정책 테이블(가정값)을 둡니다.

## 5. 확장 포인트 (AB)
| 요구 | 확장 방법 |
|---|---|
| 다거점(부산 외) | `hubs`, 슬롯·팀에 hub 축이 있음 → 슬롯 생성과 배차 조회에 hubId 필터 추가 |
| 정교한 경로 최적화 | **구현됨**: `ORToolsRoutingEngine` → `workers/ortools/solve.py`(VRPTW). 지도 API 거리 행렬로 교체하면 정확도가 오름 |
| 신규 역할(창고, 설치, CS, 정산) | enum과 RBAC 매핑은 존재 → 화면과 API 권한 추가 |
| 실 PG / 알림톡 / 지도 | 각 Provider 인터페이스의 구현 추가, env로 선택 |
| 반품/회수 물류 | **구현됨**: 회수 슬롯 예약(같은 capacity 모델), 회수 stop(`route_stops.kind=PICKUP`)을 배송과 같은 경로 엔진으로 배차, 기사 현장 회수/실패 |
| B2B API(판매사 시스템 연동) | `/api/merchant/orders`를 API key 인증으로 개방, webhook으로 상태 푸시 |
| 실시간 위치 | ADR-005 법률 검토 후 `LOCATION_TRACKING_MODE=live`, 보존기간 job 이미 존재 |

## 6. 스케일링 경로
1. **현재(pilot)**: 단일 인스턴스와 단일 Postgres. 일 수백 건까지는 조건부 UPDATE 경합이 문제가 되지 않을 것으로 예상합니다(가정, 실측 필요).
2. **다중 인스턴스**:
   - `RATE_LIMIT_STORE=db`로 rate limit을 공유합니다(구현됨). 부하가 커지면 Redis로 옮깁니다.
   - `npm run worker`(jobs 테이블, SKIP LOCKED, 재시도/백오프, dedupe)를 여러 개 띄울 수 있습니다(구현됨).
   - 파일은 S3 호환 스토리지로 옮깁니다.
3. **읽기 부하**: KPI 쿼리를 read replica나 일 배치 집계 테이블로 분리합니다.
4. **경로 최적화**: 현재 OR-Tools는 요청 안에서 동기로 실행합니다(제한시간 `ORTOOLS_TIME_LIMIT_MS`). 물량이 늘면 job queue로 비동기 계획하고, 운영자가 확정하기 전까지 제안 상태로 둡니다.
5. 모듈 경계를 유지하면 서비스 분리가 가능하지만, **실증 단계에서는 분리하지 않습니다**.
