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

## 2. 빌드와 실행 (컨테이너)
```bash
docker build --target runner -t bigslot-app .
```
```bash
docker build --target tools -t bigslot-tools .
```
```bash
docker run --rm --env-file .env.production bigslot-tools npx tsx scripts/migrate.ts
```
```bash
docker run -d -p 3000:3000 --env-file .env.production -v bigslot-uploads:/app/storage/uploads bigslot-app
```
- **운영 DB에는 seed를 실행하지 마세요**(`scripts/seed.ts --reset`은 모든 테이블을 drop합니다. `APP_ENV=production`이면 seed와 reset 스크립트가 실행을 거부합니다).
- 헬스체크는 `GET /api/health`입니다. DB에 연결되지 않으면 503을 반환합니다.
- 백그라운드 작업은 상주 worker로 띄웁니다(여러 개 가능, SKIP LOCKED):
  ```bash
  docker run -d --env-file .env.production bigslot-tools npx tsx scripts/worker.ts
  ```
  - 상주 프로세스를 둘 수 없으면 cron으로 1~5분마다 `npx tsx scripts/jobs.ts`를 실행해도 됩니다.
- OR-Tools를 쓰려면 `docker build --build-arg WITH_ORTOOLS=true --target runner`로 빌드하고 `ROUTING_PROVIDER=ortools`를 설정합니다.
  - 없으면 휴리스틱으로 자동 fallback합니다.

## 3. 로컬 전체 스택 (docker compose)
```bash
docker compose --profile app up --build
```
이 명령은 DB, 마이그레이션, 앱, job worker를 띄웁니다. 데모 데이터가 필요하면 `migrate` 서비스의 command를 seed로 바꿉니다(파일 주석 참고).

> 이 MVP 작성 환경에서는 Docker daemon은 띄웠지만 base image를 받지 못해 이미지 빌드를 끝까지 실행하지 못했습니다.
> Docker Hub는 429(rate limit)를 반환했고, 공식 미러(public.ecr.aws)의 이미지 저장소 CDN은 네트워크 허용 목록에 없었습니다. `docker compose config` 문법 검증은 통과했습니다.
> Docker Hub rate limit을 피하려면 미러를 지정해 빌드할 수 있습니다: `docker build --build-arg NODE_IMAGE=public.ecr.aws/docker/library/node:22-bookworm-slim .`
> 대신 같은 단계(`npm ci`, `npm run build`, `npm run db:migrate`, `next start`)를 로컬 PostgreSQL로 검증했습니다.

## 4. 운영 전 필수 점검
- [ ] HTTPS 종단(로드밸런서 또는 프록시). `APP_ENV=production`이면 쿠키에 Secure가 붙습니다.
- [ ] 다중 인스턴스라면 `RATE_LIMIT_STORE=db`를 설정합니다.
- [ ] 콘솔 계정 보안: `ADMIN_2FA_REQUIRED=true`를 설정합니다. 사무실/VPN IP가 고정이면 `ADMIN_IP_ALLOWLIST`도 설정합니다.
  - `TRUSTED_PROXY_HOPS`를 실제 프록시 단수에 맞춥니다(LB 1단=1, CDN→LB=2). 앱 컨테이너는 프록시를 거치지 않고는 접근할 수 없게 둡니다.
- [ ] 업로드 파일 스토리지를 S3 호환으로 교체하거나 공유 볼륨을 씁니다. 버킷은 비공개로 둡니다.
- [ ] DB 접근은 private network에서만 허용합니다. 앱 계정에는 최소 권한을 줍니다.
- [ ] 로그 수집 시 PII 마스킹을 다시 확인합니다(logger는 마스킹하지만 인프라 로그도 확인).
- [ ] 백업 복구 리허설과 `PII_ENCRYPTION_KEY` 백업을 확인합니다.
- [ ] `docs/legal-ops-checklist.md`의 개시 전 전문가 검토 항목을 완료합니다.
- [ ] 실 PG, 알림, 지도 adapter를 구현하고 sandbox에서 검증합니다(공식 문서 최신 버전 확인).

## 5. 롤백
- 앱은 이전 이미지 태그로 재배포합니다.
- DB 마이그레이션은 forward-only입니다. 파괴적 변경은 2단계(추가 → 전환 → 제거)로 나눕니다.
