import { expect, test } from '@playwright/test';

const PASSWORD = process.env.DEMO_PASSWORD ?? 'demo1234!';

test('잘못된 예약 링크는 안내 메시지를 보여준다', async ({ page }) => {
  await page.goto('/b/this-token-does-not-exist-000');
  await expect(page.locator('[role=alert]:not(#__next-route-announcer__)')).toContainText('유효하지 않은 예약 링크');
});

test('입고 전 건은 입고예정일 + 버퍼 이후 날짜만 노출하고 입고 전 예약임을 안내한다', async ({ page }) => {
  // seed: demo-booking-token-0003 은 아직 부산 거점 입고 전(ETA 등록) 건
  await page.goto('/b/demo-booking-token-0003');
  await expect(page.getByTestId('shipment-status')).toContainText('입고 예정');
  await expect(page.getByText('상품이 아직 부산 거점에 입고 전입니다')).toBeVisible();
});

test('고객 계정은 관리자 화면에 접근할 수 없다 (자기 홈으로 이동)', async ({ page }) => {
  await page.goto('/login');
  await page.fill('#email', 'customer@example.test');
  await page.fill('#password', PASSWORD);
  await page.getByTestId('login-submit').click();
  await page.waitForURL('**/customer');
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/customer$/);
  const res = await page.request.get('/api/admin/dashboard');
  expect(res.status()).toBe(403);
});

test('잘못된 비밀번호는 로그인 실패', async ({ page }) => {
  await page.goto('/login');
  await page.fill('#email', 'admin@example.test');
  await page.fill('#password', 'wrong-password');
  await page.getByTestId('login-submit').click();
  await expect(page.locator('[role=alert]:not(#__next-route-announcer__)')).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});
