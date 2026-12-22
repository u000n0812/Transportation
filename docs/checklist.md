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
| 귀로 집하 | 판매사 집하 요청(권역 검증), 배송 차량에만 결합(빈 차 전용 운행 미생성), 구간별 적재 검사, 공차 km 결합 전/후, 기사 집하 완료/실패 | U, I |
| 희망 수령일 | 예약 링크에서 희망일 입력 → 가능/입고 전/마감/범위 밖 + 대안 날짜, 공개 일정 `/schedule`(로그인 불필요, 상태만 노출) | U, I, E |
| 기사 | route 시작 → 도착 → (설치) → POD(사진·수령확인) 완료 / 실패 사유 / 현장 예외 | I, E |
| 위치정보 | 동의·철회, mock에서 미저장, live에서도 진행 중인 본인 route만 저장, 보존기간 경과분만 삭제 | I |
| 고객 추적 | 상태, 이력, 예상 도착, 당일 "앞선 배송 n곳"(좌표 미사용 모의 추적), POD, 클레임, 만족도(NPS) | I, E, M |
| 관리자 | Dashboard, Orders, Shipments, Inbound, Inventory, Bookings, Calendar, Dispatch, Routes, Drivers, Vehicles, Merchants, Claims, Exceptions, Pricing, Capacity, KPI, Audit Logs, Settings | M |
| KPI·경제성 | H1~H6 KPI, 단위경제성(SystemSetting 편집) | U, M |
| 보안 | CUSTOMER → admin API 403, DRIVER의 판매사 주문 수정 403, MERCHANT A ↔ B 격리, 타 토큰 404, CSRF(교차 Origin 403), 422 검증, 로그에 전화번호 평문 없음 | S |
| 운영 | `/api/health`, `.env.example`, 배포 가이드(Node.js + PostgreSQL, 컨테이너 불필요) | M |

## MVP 제외 범위 (AA)
- 실제 지도, PG, 알림톡/SMS, S3 연동(인터페이스와 mock만 구현)
- 실시간 GPS 지도 추적(ADR-005, 법률 검토 후)
- OR-Tools 최적화 worker(stub)
- 드래그앤드롭 배차(feature flag 자리만 있음, 버튼 배정으로 대체)
- 정산 자동화와 세금계산서, 판매사 과금 청구
- 반품 회수 슬롯 예약 UI(상태는 존재)
- 다거점·다지역, 다국어, 네이티브 앱, 오프라인 모드
- 고객 본인인증, 결제수단 저장
- 분산 rate limit와 분산 job queue(단일 인스턴스 전제)
- 관리자 2FA, IP 제한(운영 전 권장)
