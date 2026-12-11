# BigSlot — 부산 대형물품 예약배송 플랫폼 (MVP)

가구·매트리스 같은 대형물품을 **판매사 → 간선 → 부산 공동 거점 → 지역 배송/설치 → 고객**으로 연결하는
asset-light 예약배송 플랫폼의 실행 가능한 MVP입니다.
고객은 **실제 재고·입고 ETA와 실제 배송 capacity**가 허용하는 날짜와 시간대만 예약할 수 있습니다.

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

### 2) DB 시작 (둘 중 하나)
Docker를 쓰는 경우:
```bash
docker compose up -d db
```
로컬 PostgreSQL을 쓰는 경우(역할과 DB 생성):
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

### 5) 백그라운드 작업 (만료 hold 해제, 전날 알림, 위치/레이트리밋 데이터 정리, 월 정산 초안)
두 가지 방식 중 하나를 고릅니다.
```bash
npm run worker
```
- `npm run worker`: DB 기반 job queue worker(상주 프로세스). `FOR UPDATE SKIP LOCKED`로 여러 개를 띄워도 같은 job을 중복 처리하지 않고, 실패 시 지수 백오프로 재시도합니다. 일/월 반복 작업은 dedupe key로 하루(월) 1회만 등록됩니다.
```bash
npm run jobs
```
- `npm run jobs`: 한 번 실행하고 끝나는 방식(cron에서 1~5분마다 호출). hold 만료는 예약 API 호출 시에도 lazy하게 정리됩니다.

### 6) (선택) OR-Tools 경로 최적화
```bash
pip install -r workers/ortools/requirements.txt
```
`.env`에 `ROUTING_PROVIDER=ortools`를 넣으면 배차 자동계획이 Python worker(`workers/ortools/solve.py`, VRPTW)를 사용합니다. Python/OR-Tools가 없거나 시간 초과, 결과가 시간창·적재 검증을 통과하지 못하면 자동으로 휴리스틱으로 계획하고 배차 화면에 경고를 표시합니다.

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
- `npm run test:e2e`: 프로덕션 빌드 후 Playwright(375×812, Chromium)로 happy path, 실패 경로, 반품 회수(드래그앤드롭 배차 → 기사 회수), 기사 위치 전송(테스트 서버만 live 모드 + mock 좌표), 정산, 2FA QR, 신규 화면 스모크를 실행합니다(테스트 DB, 포트 3100).
- `npm run check`: lint + typecheck + test + build.

## Provider 모드 (Mock / Sandbox / Production)
| 영역 | env | 기본값 | 상태 |
|---|---|---|---|
| 지도/주소 | `MAP_PROVIDER` | `mock` | Mock: 부산 구 단위 좌표, 직선거리×보정계수/평균속도(가정값). Kakao/Naver는 adapter 자리만 있음(키, 공식 문서 확인 필요) |
| 결제 | `PAYMENT_PROVIDER` | `mock` | Mock PG: 서버 금액 재검증, idempotency key, HMAC 서명 webhook |
| 알림 | `NOTIFICATION_PROVIDER` | `mock` | NotificationLog에 기록(수신자 마스킹). 알림톡/SMS adapter는 추후 |
| 파일 | `STORAGE_PROVIDER` | `local` | `storage/uploads/`. S3 호환 adapter는 추후 |
| 경로 | `ROUTING_PROVIDER` | `heuristic` | Greedy insertion. `ortools`: Python OR-Tools VRPTW worker, 실패 시 휴리스틱 fallback |
| 위치 | `LOCATION_TRACKING_MODE` | `mock` | `off`/`mock`/`live`. live는 법률 검토 전 사용 금지(ADR-005) |

Sandbox와 Production 모드로 바꾸려면 adapter 구현과 키 설정, 공식 API 문서 재확인이 필요합니다(`docs/architecture.md`).

## 운영 확장 기능
| 기능 | 화면 | 설명 |
|---|---|---|
| 배차 드래그앤드롭 | `/admin/dispatch` | 미배정 카드를 팀으로 끌어 배정, 다른 팀으로 이동(원자적 재배정), 같은 팀 안에서 순서 변경. 시간창/적재 위반 시 확인 후 강제 배정. 버튼 방식도 그대로 유지 |
| 기사 실시간 위치 전송 | `/driver` | `LOCATION_TRACKING_MODE=live` + 기사 동의 + 배송 시작 상태에서만 60초 간격 전송, 일시정지 가능 |
| 월 정산 | `/admin/settlements`, `/merchant/settlements` | 배송 완료 건 기준 초안 생성 → 확정 → 청구 처리. CSV(개인정보 없음). 판매사는 확정된 정산서만 조회 |
| 반품 회수 | 배송 상세의 반품 패널, `/admin/returns`, 배차 보드, 기사 화면 | 반품 요청 → (배송된 물품이면) 실제 capacity 슬롯으로 회수 일정 → 회수 stop 으로 배차(자동 계획/수동/드래그앤드롭) → 기사 현장 회수(사진·인계 확인) 또는 실패(일정 취소·capacity 반환) → 판매사 인계 |
| 관리자 보안 | `/admin/security` | TOTP 2단계 인증(RFC 6238, 서버 생성 QR 로 등록), 콘솔 IP allowlist(`ADMIN_IP_ALLOWLIST`, 신뢰 프록시 단수 `TRUSTED_PROXY_HOPS` 기준 IP 추출), `ADMIN_2FA_REQUIRED=true`면 등록 전까지 콘솔 사용 차단 |
| 레이트리밋 저장소 | - | `RATE_LIMIT_STORE=db`면 여러 인스턴스가 PostgreSQL 버킷을 공유(DB 장애 시 메모리로 fallback) |

## 문서
- `docs/architecture.md`: 모듈 구조, 핵심 흐름, 확장 포인트, 스케일링
- `docs/operations.md`: 상태머신, 예약 가능일 규칙, capacity, 배차, 예외, KPI/분석 이벤트, 단위경제성
- `docs/legal-ops-checklist.md`: 법률·운영 확인 질문(참고용)
- `docs/pilot.md`: 부산 실증 계획(숫자는 예시)
- `docs/deployment.md`: 배포 가이드(실제 배포는 하지 않음)
- `docs/checklist.md`: 완료 체크리스트와 MVP 제외 범위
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
