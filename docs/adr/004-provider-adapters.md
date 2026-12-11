# ADR-004: 외부 서비스는 Provider adapter 뒤에 둔다

- 상태: 채택

## 맥락
지도·주소, PG, 알림톡/SMS, 파일 스토리지, 경로 엔진은 계약과 키가 없으면 쓸 수 없습니다. 이들 API는 버전 변경이 잦습니다. 개발, 테스트, 데모는 외부 의존 없이 돌아가야 합니다.

## 결정
- 인터페이스: `MapProvider`, `PaymentProvider`, `NotificationProvider`, `StorageProvider`, `RoutingEngine`, `AnalyticsProvider`.
- env로 구현을 선택합니다(`MAP_PROVIDER`, `PAYMENT_PROVIDER`, ...). 기본값은 모두 mock/local입니다.
- Mock 구현도 실제 계약에 가깝게 동작합니다.
  - Mock PG: 서버 금액 재검증, idempotency, HMAC 서명 webhook, 실패 시뮬레이션
  - Mock 알림: 로그 저장과 수신자 마스킹
  - Mock 지도: 부산 구 단위 좌표와 거리 가정값
- 실 adapter는 공식 문서의 최신 버전을 확인한 뒤 구현합니다. 이 MVP를 작성한 환경에서는 Kakao, Naver, 국내 PG 문서 사이트에 네트워크로 접근할 수 없어 확인하지 못했습니다.

## 결과
- 도메인 코드는 외부 SDK에 의존하지 않습니다.
- Mock / Sandbox / Production 모드를 env로 전환할 수 있습니다.
- 주의: Mock 거리·시간은 실제와 다르므로 KPI(ETA 오차 등)는 실 adapter 연결 후에야 의미가 있습니다.
