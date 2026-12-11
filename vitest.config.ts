import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    setupFiles: ['tests/setup-env.ts'],
    globalSetup: ['tests/global-setup.ts'],
    // 통합 테스트는 하나의 테스트 DB 를 공유하므로 파일 단위 병렬 실행을 끈다
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
