# BigSlot MVP — 운영 이미지 예시 (배포 credential 없이 로컬 검증용)
# 빌드: docker build -t bigslot .
# Docker Hub rate limit 시 공식 미러 사용: --build-arg NODE_IMAGE=public.ecr.aws/docker/library/node:22-bookworm-slim
ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# 마이그레이션/seed/jobs 용 (tsx + drizzle 마이그레이션 파일 포함)
FROM ${NODE_IMAGE} AS tools
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY drizzle ./drizzle
COPY scripts ./scripts
COPY src ./src
CMD ["npx", "tsx", "scripts/migrate.ts"]

FROM ${NODE_IMAGE} AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN groupadd -r app && useradd -r -g app app && mkdir -p storage/uploads && chown -R app:app storage
COPY --from=build --chown=app:app /app/.next/standalone ./
COPY --from=build --chown=app:app /app/.next/static ./.next/static
# (선택) OR-Tools 경로 worker: ROUTING_PROVIDER=ortools 일 때만 필요. 없으면 휴리스틱으로 자동 fallback.
#   docker build --build-arg WITH_ORTOOLS=true -t bigslot .
ARG WITH_ORTOOLS=false
COPY --chown=app:app workers ./workers
RUN if [ "$WITH_ORTOOLS" = "true" ]; then \
      apt-get update && apt-get install -y --no-install-recommends python3 python3-pip && \
      pip3 install --no-cache-dir --break-system-packages -r workers/ortools/requirements.txt && \
      rm -rf /var/lib/apt/lists/*; \
    fi
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
