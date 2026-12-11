# 완료 체크리스트 (Z)와 MVP 제외 범위 (AA)

검증 방법 표기: **U** unit, **I** integration, **C** concurrency, **S** security, **E** Playwright E2E(375px), **M** 수동 스모크(375px, 28개 화면)

## 완료 항목
| 영역 | 항목 | 검증 |
|---|---|---|
| 인증/RBAC | 4개 역할 로그인, 역할별 홈, 미인증 → /login, 확장 역할 매핑 | I, S, E |
| 판매사 | 주문 등록, CSV 업로드, 상품 관리, ETA 변경(영향 미리보기), 예약 링크 재발급, 클레임, 월별 집계, 정산 CSV | I, E, M |
| 입고 | 거점 도착 → 검수(정상/파손, 사진) → 보관 → 예약 가능 | I, E |
| 예약 가능일 | 상태와 ETA 신뢰도(LOW/MEDIUM/HIGH)별 버퍼, 입고 전 예약 | U, E |
| 슬롯 | 가능/잔여 적음/마감, 팀 근무·적재·설치 스킬 기반 노출(가짜 가용성 방지) | U, I |
| 예약 | 10분 hold, 견적(현장 변동 표시), 예약, Mock 결제(실패 후 재시도), 확정, 취소·변경, 이력 | I, E |
| 동시성 | capacity=1에 10건 동시 요청 시 1건만 성공(서비스와 API), CHECK 제약 | C |
| 결제 | 서버 금액 재검증, 견적 변조 차단, idempotency, webhook 서명·중복·금액 검증, 환불 | I |
| 상태머신 | 역할 제한 전이, 이력과 감사로그 | U, I |
| 배차 | 보드, 수동 배정(위반 경고·force), 자동 계획, Replan(고정 stop 유지) | I, E |
| 기사 | route 시작 → 도착 → (설치) → POD(사진·수령확인) 완료 / 실패 사유 / 현장 예외 | I, E |
| 위치정보 | 동의·철회, mock에서 미저장, live에서도 진행 중인 본인 route만 저장, 보존기간 경과분만 삭제 | I |
| 고객 추적 | 상태, 이력, 예상 도착, 당일 "앞선 배송 n곳"(좌표 미사용 모의 추적), POD, 클레임, 만족도(NPS) | I, E, M |
| 관리자 | Dashboard, Orders, Shipments, Inbound, Inventory, Bookings, Calendar, Dispatch, Routes, Drivers, Vehicles, Merchants, Claims, Exceptions, Pricing, Capacity, KPI, Audit Logs, Settings | M |
| KPI·경제성 | H1~H6 KPI, 단위경제성(SystemSetting 편집) | U, M |
| 보안 | CUSTOMER → admin API 403, DRIVER의 판매사 주문 수정 403, MERCHANT A ↔ B 격리, 타 토큰 404, CSRF(교차 Origin 403), 422 검증, 로그에 전화번호 평문 없음 | S |
| 운영 | `/api/health`, Dockerfile, docker-compose(문법 검증), `.env.example`, 배포 가이드 | M |
| 경로 최적화 | OR-Tools VRPTW worker, 결과 재검증, 실패/타임아웃 시 휴리스틱 fallback | U, I |
| 드래그앤드롭 배차 | 팀 배정, 팀 간 원자적 이동(실패 시 원복), 순서 변경, 위반 시 확인 후 force | I, E |
| 기사 실시간 위치 | live 모드 + 동의 + 진행 중 route에서만 60초 간격 전송, 일시정지 | I(API), E(테스트 서버 live + mock 좌표) |
| 월 정산 | 초안 → 확정 → 청구, 재계산, 판매사 격리(초안 비공개), PII 없는 CSV, 월초 자동 초안 | I, E |
| 반품 회수 | 요청, 회수 슬롯 예약(capacity 공유), 취소 시 반환, 회수 → 인계, 일반 전이로 RETURN_* 금지 | I, E |
| 회수 배차 | 회수 stop(kind=PICKUP) 자동 계획/수동/드래그앤드롭 배정, 취소 시 stop 제거, 기사 도착 → 회수 완료(RETURNING), 회수 실패 시 일정 취소·capacity 반환, KPI 배송 지표에서 제외 | I, E |
| 분산 rate limit | PostgreSQL 버킷(원자적 upsert, 동시 요청 정확성), DB 오류 시 메모리 fallback | I |
| DB job queue | SKIP LOCKED claim, 재시도 백오프, dedupe, stale 복구, 상주 worker | U, I |
| 관리자 보안 | TOTP 2FA(RFC 6238 벡터, 재사용 차단, 서버 생성 QR), 2FA 필수 시 등록 강제, 콘솔 IP allowlist, 신뢰 프록시 기준 클라이언트 IP 추출 | U, I, E |

## MVP 제외 범위 (AA)
- 실제 지도, PG, 알림톡/SMS, S3 연동(인터페이스와 mock만 구현)
- 고객용 실시간 GPS 지도 표시(위치 전송/저장은 구현, live 사용은 ADR-005 법률 검토 후)
- 세금계산서 발행, 실제 청구/수납 연동(정산서 생성·확정·CSV까지만)
- 다거점·다지역, 다국어, 네이티브 앱, 오프라인 모드
- 고객 본인인증, 결제수단 저장
- Redis 기반 rate limit/queue(현재는 PostgreSQL 기반)
