# 배포 가이드 (실제 배포는 하지 않았음)

이 저장소에는 실제 배포 credential이 없으므로, 배포는 하지 않았고 절차만 정리합니다.

## 1. 사전 준비
- PostgreSQL 16 이상(관리형 권장). 자동 백업과 PITR을 켭니다.
- 비밀값 생성(비밀 관리 서비스에 저장하고 저장소에는 커밋하지 않습니다):
  ```bash
  openssl rand -base64 48
  ```
  위 값을 `SESSION_SECRET`으로 씁니다.
  ```bash
  openssl rand -base64 32
  ```
  위 값을 `PII_ENCRYPTION_KEY`로 씁니다. **분실하면 암호화된 PII를 복구할 수 없습니다.** 키 백업과 교체 절차를 마련하세요.
- `PAYMENT_WEBHOOK_SECRET`과 실 Provider 키(실 adapter 구현 후)를 준비합니다.
- 운영 환경 변수:
  - `APP_ENV=production`
  - `APP_BASE_URL=https://<도메인>`
  - `DRIVER_ALLOW_NON_TODAY_ROUTE=false`
  - `LOCATION_TRACKING_MODE=off` 또는 `mock`(법률 검토 전)
  - `DEMO_PASSWORD`는 설정하지 않습니다.

## 2. 빌드와 실행 (Node.js 22 서버 1대)
별도 컨테이너나 추가 인프라 없이 Node.js 프로세스와 PostgreSQL만 있으면 됩니다.
```bash
npm ci
```
```bash
npm run build
```
```bash
npm run db:migrate
```
```bash
npm start
```
- `npm start`는 `next start`로 3000번 포트에서 실행합니다. 앞단에 HTTPS 리버스 프록시(예: Nginx, 클라우드 LB)를 둡니다.
  - 휴대폰 브라우저의 카메라 촬영 업로드와 Secure 쿠키에는 HTTPS가 필요합니다.
- 프로세스가 죽으면 다시 띄우도록 systemd 등 OS 서비스로 등록합니다.
- 업로드 파일은 `storage/uploads/`에 저장되므로 이 디렉터리를 백업 대상에 넣습니다.
- **운영 DB에는 seed를 실행하지 마세요**(`npm run db:setup`은 모든 테이블을 drop합니다. `APP_ENV=production`이면 seed와 reset 스크립트가 실행을 거부합니다).
- 헬스체크는 `GET /api/health`입니다. DB에 연결되지 않으면 503을 반환합니다.
- 백그라운드 작업은 cron으로 1~5분마다 실행합니다:
  ```bash
  npm run jobs
  ```

> 이 MVP 작성 환경에서 같은 단계(`npm ci`, `npm run build`, `npm run db:migrate`, `next start`)를 로컬 PostgreSQL로 검증했습니다. 실제 서버 배포는 credential이 없어 하지 않았습니다.

## 4. 운영 전 필수 점검
- [ ] HTTPS 종단(로드밸런서 또는 프록시). `APP_ENV=production`이면 쿠키에 Secure가 붙습니다.
- [ ] `TRUSTED_PROXY_HOPS`를 실제 프록시 단수에 맞추고, 앱 포트(3000)는 프록시를 거쳐서만 접근하게 막습니다(클라이언트 IP 위조로 rate limit을 우회하지 못하도록).
- [ ] 다중 인스턴스라면 rate limiter를 Redis 등 공유 저장소로 교체합니다(현재는 in-memory).
- [ ] 업로드 파일 스토리지를 S3 호환으로 교체하거나 공유 볼륨을 씁니다. 버킷은 비공개로 둡니다.
- [ ] DB 접근은 private network에서만 허용합니다. 앱 계정에는 최소 권한을 줍니다.
- [ ] 로그 수집 시 PII 마스킹을 다시 확인합니다(logger는 마스킹하지만 인프라 로그도 확인).
- [ ] 백업 복구 리허설과 `PII_ENCRYPTION_KEY` 백업을 확인합니다.
- [ ] `docs/legal-ops-checklist.md`의 개시 전 전문가 검토 항목을 완료합니다.
- [ ] 실 PG, 알림, 지도 adapter를 구현하고 sandbox에서 검증합니다(공식 문서 최신 버전 확인).

## 5. 롤백
- 앱은 이전 git 태그(커밋)를 checkout해 `npm ci` → `npm run build` → 재시작합니다.
- DB 마이그레이션은 forward-only입니다. 파괴적 변경은 2단계(추가 → 전환 → 제거)로 나눕니다.
