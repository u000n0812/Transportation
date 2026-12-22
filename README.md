# BigSlot — 부산 대형물품 예약배송 플랫폼 (MVP)

가구·매트리스 같은 대형물품을 **판매사 → 간선 → 부산 공동 거점 → 지역 배송/설치 → 고객**으로 연결하는
asset-light 예약배송 플랫폼의 실행 가능한 MVP입니다.
고객은 **실제 재고·입고 ETA와 실제 배송 capacity**가 허용하는 날짜와 시간대만 예약할 수 있습니다.

- **받는 사람이 날짜를 정한다**: 예약 링크에서 "받고 싶은 날"을 입력하면 가능 여부와 이유, 가까운 대안 날짜를 즉시 보여줍니다.
  로그인 없이 보는 공개 배송 일정(`/schedule`)으로 구매 전에도 구별 가능 날짜와 시간대를 확인할 수 있습니다(고객 정보·수량 비노출).
- **빈 차로 돌아오지 않는다(귀로 집하)**: 판매사가 출고지 집하를 요청하면, 배차 엔진이 그날 그 지역에 배송하러 간 차량의 복귀 경로에 결합합니다.
  구간별 적재량(배송으로 비운 공간에 집하 물품을 싣는 순서)을 검사하고, 배차 보드에서 공차 km 결합 전/후를 비교합니다.

> 이 저장소의 숫자(요금, 비용, capacity, 버퍼, 속도 등)는 실제 운영 데이터가 아니라 **가정값(SAMPLE)**입니다.
> 모든 값은 관리자 Settings와 Pricing 화면 또는 `system_settings` 테이블에서 바꿀 수 있습니다.
> 법률 관련 내용은 `docs/legal-ops-checklist.md`(참고용)에 질문 형태로 정리했으며, 사업 개시 전 전문가 검토가 필요합니다.

## 기술 스택
- Next.js 16 (App Router, TypeScript strict) + Tailwind CSS 4, 모바일 우선(375px)
- PostgreSQL 16 + Drizzle ORM (SQL 마이그레이션: `drizzle/`)
- Zod 4 (입력 검증), Vitest (unit/integration/concurrency/security), Playwright (E2E, 375px)
- 모듈러 모놀리스: `src/server/modules/*` (도메인 로직), `src/app/api/*` (얇은 route handler), React는 표시만 담당

## 빠른 시작

### 1) 준비
```bash
cp .env.example .env
```
```bash
npm install
```

### 2) DB 준비 (로컬 PostgreSQL 16 이상, 역할과 DB 생성)
```bash
sudo -u postgres psql -c "CREATE ROLE bigslot LOGIN PASSWORD 'bigslot';" -c "CREATE DATABASE bigslot OWNER bigslot;" -c "CREATE DATABASE bigslot_test OWNER bigslot;"
```

### 3) 마이그레이션과 seed
```bash
npm run db:migrate
```
```bash
npm run db:seed
```
초기화부터 다시 하려면(모든 테이블 drop → migrate → seed):
```bash
npm run db:setup
```

### 4) 실행
```bash
npm run dev
```
브라우저에서 http://localhost:3000 을 엽니다. 헬스체크는 http://localhost:3000/api/health 입니다.

### 5) 백그라운드 작업 (만료 hold 해제, 전날 알림, 위치 데이터 보존기간 경과분 삭제)
```bash
npm run jobs
```
운영에서는 cron 등으로 1~5분마다 실행합니다. hold 만료는 예약 API 호출 시에도 lazy하게 정리됩니다.

## 데모 계정 (개발 전용)
비밀번호는 `.env`의 `DEMO_PASSWORD`이며 기본값은 `demo1234!`입니다. **운영 DB에는 절대 seed하지 마세요.**

| 역할 | 이메일 | 시작 화면 |
|---|---|---|
| 운영자 | admin@example.test | /admin |
| 판매사 A | merchant@example.test | /merchant |
| 판매사 B | merchant2@example.test | /merchant (권한 분리 테스트용) |
| 기사 | driver@example.test | /driver |
| 고객 | customer@example.test | /customer |

고객 예약 링크(로그인 불필요):
- http://localhost:3000/b/demo-booking-token-0001 — 입고·검수 완료, 바로 예약 가능
- http://localhost:3000/b/demo-booking-token-0002 — 예약 가능
- http://localhost:3000/b/demo-booking-token-0003 — 입고 전(ETA), 입고 전 예약(provisional) 흐름

seed 데이터는 다음을 포함합니다. 이름과 전화번호는 모두 가상입니다(`0100000xxxx` 형식의 더미 번호).
- 부산 8개 구
- 판매사 3곳, 상품 12개, 기사 6명, 차량 4대, 일자별 배송팀(팀 A~D)
- 배송 30건 이상
- 14일치 시간대 슬롯과 일부 route

## 데모 시나리오 (E2E와 동일)
1. 판매사(merchant@)에서 주문 등록 → 예약 링크 발급
2. 운영자(admin@)에서 Shipments → 상세 → 거점 도착 → 검수 정상(보관) → 상태가 `예약 가능`
3. 고객이 예약 링크 접속 → 주소 → 현장조건 → 날짜/시간대(가능/잔여 적음/마감) → 견적 → 10분 hold → Mock 결제(실패 시뮬레이션 후 재시도 가능) → 예약 확정
4. 운영자 Dispatch에서 팀에 수동 배정(또는 자동 계획 / Replan, 고정 stop 유지)
5. 기사(driver@)에서 상차 완료·배송 시작 → 도착 → 사진·수령확인(POD) → 완료(또는 실패 사유/예외 보고)
6. 고객과 판매사 화면에서 배송 완료와 POD 확인, 클레임/만족도 접수
7. 귀로 집하: 판매사 배송 상세(입고 전 건) → "귀로 집하 요청" → 운영자 Dispatch 자동 배차 → `귀로 집하` stop 과 공차 km 절감 확인 → 기사가 집하 완료
   (seed 에 내일자 샘플 집하 1건이 이미 결합되어 있습니다)
8. 공개 일정: `/schedule` 에서 구 선택 + 희망 수령일 입력

## 테스트와 품질 검사
```bash
npm run lint
```
```bash
npm run typecheck
```
```bash
npm test
```
```bash
npm run test:e2e
```
```bash
npm run check
```
- `npm test`: unit + integration(concurrency, security 포함). 테스트 DB(`TEST_DATABASE_URL`)를 reset하고 seed한 뒤 실행합니다.
- `npm run test:e2e`: 프로덕션 빌드 후 Playwright(375×812, Chromium)로 happy path와 실패 경로를 실행합니다(테스트 DB, 포트 3100).
- `npm run check`: lint + typecheck + test + build.

## Provider 모드 (Mock / Sandbox / Production)
| 영역 | env | 기본값 | 상태 |
|---|---|---|---|
| 지도/주소 | `MAP_PROVIDER` | `mock` | Mock: 부산 구 단위 좌표, 직선거리×보정계수/평균속도(가정값). Kakao/Naver는 adapter 자리만 있음(키, 공식 문서 확인 필요) |
| 결제 | `PAYMENT_PROVIDER` | `mock` | Mock PG: 서버 금액 재검증, idempotency key, HMAC 서명 webhook |
| 알림 | `NOTIFICATION_PROVIDER` | `mock` | NotificationLog에 기록(수신자 마스킹). 알림톡/SMS adapter는 추후 |
| 파일 | `STORAGE_PROVIDER` | `local` | `storage/uploads/`. S3 호환 adapter는 추후 |
| 경로 | `ROUTING_PROVIDER` | `heuristic` | Greedy insertion. 정교한 최적화 엔진은 실측 데이터 확보 후 검토(ADR-003) |
| 위치 | `LOCATION_TRACKING_MODE` | `mock` | `off`/`mock`/`live`. live는 법률 검토 전 사용 금지(ADR-005) |

Sandbox와 Production 모드로 바꾸려면 adapter 구현과 키 설정, 공식 API 문서 재확인이 필요합니다(`docs/architecture.md`).

## 문서
- `docs/architecture.md`: 모듈 구조, 핵심 흐름, 확장 포인트, 스케일링
- `docs/operations.md`: 상태머신, 예약 가능일 규칙, capacity, 배차, 예외, KPI/분석 이벤트, 단위경제성
- `docs/legal-ops-checklist.md`: 법률·운영 확인 질문(참고용)
- `docs/pilot.md`: 부산 실증 계획(숫자는 예시)
- `docs/deployment.md`: 배포 가이드(실제 배포는 하지 않음)
- `docs/checklist.md`: 완료 체크리스트와 MVP 제외 범위
- `docs/market-research.md`: 기존 공차 최적화·지정일 배송 서비스와 저평점 리뷰 사유 조사(출처 포함)
- `docs/adr/001~005`: 아키텍처 결정 기록

## 디렉터리
```
src/app/            페이지(/admin, /merchant, /driver, /customer, /b/[token]) + API(/api/**)
src/components/     UI (도메인 로직 없음)
src/server/
  config/           env(Zod 검증), 설정 기본값(SAMPLE)
  db/               Drizzle schema, client
  auth/             세션, RBAC, 비밀번호 해시, rate limit
  http/             API 래퍼(에러 포맷, CSRF, 인증, 검증)
  lib/              clock(Asia/Seoul 표시 / UTC 저장), crypto(PII 암호화), mask, logger
  modules/          booking, capacity, pricing, shipments, dispatch, routing, driver, claims, ...
  seed/             부산 데모 데이터(가상)
drizzle/            SQL 마이그레이션(CHECK 제약, partial unique index 포함)
tests/unit|integration|e2e
```
