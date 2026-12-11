import { defineConfig, devices } from '@playwright/test';
import 'dotenv/config';

/**
 * E2E: 테스트 DB(TEST_DATABASE_URL)를 reset+seed 한 뒤 production 빌드를 3100 포트로 띄워 실행한다.
 * 실행 전 `npm run build` 가 필요하다 (npm run test:e2e 가 함께 수행).
 * 위치 전송 흐름 검증을 위해 테스트 서버만 LOCATION_TRACKING_MODE=live 로 띄운다 (테스트 DB, 브라우저 위치는 mock 좌표).
 */
const PORT = 3100;
const testDb = process.env.TEST_DATABASE_URL ?? 'postgres://bigslot:bigslot@localhost:5432/bigslot_test';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  globalSetup: './tests/e2e/global-setup.ts',
  use: { baseURL: `http://localhost:${PORT}`, trace: 'off', screenshot: 'only-on-failure' },
  projects: [{ name: 'mobile-chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 375, height: 812 } } }],
  webServer: {
    command: `npx next start -p ${PORT}`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { ...process.env, DATABASE_URL: testDb, APP_BASE_URL: `http://localhost:${PORT}`, APP_ENV: 'development', DRIVER_ALLOW_NON_TODAY_ROUTE: 'true', LOCATION_TRACKING_MODE: 'live' } as Record<string, string>,
  },
});
