import 'dotenv/config';

// 테스트는 항상 별도 DB 를 사용한다 (개발 DB 오염 방지)
process.env.APP_ENV = 'test';
if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL 이 필요합니다 (.env.example 참고)');
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.DRIVER_ALLOW_NON_TODAY_ROUTE = 'true';
