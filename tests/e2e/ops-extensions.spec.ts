import { expect, test, type Page } from '@playwright/test';

/**
 * 운영 확장 기능 E2E (happy-path 이후 실행: 같은 테스트 DB 에 배송 완료 건이 존재한다고 가정).
 * - 375px 에서 신규 화면 가로 스크롤 없음
 * - 판매사 반품 요청 → 회수 일정 선택(실제 capacity) → 운영자 회수/인계 완료
 * - 정산 초안 생성 화면
 */
const PASSWORD = process.env.DEMO_PASSWORD ?? 'demo1234!';

async function login(page: Page, email: string) {
  await page.context().clearCookies();
  await page.goto('/login');
  await page.fill('#email', email);
  await page.fill('#password', PASSWORD);
  await page.getByTestId('login-submit').click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

async function noHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe.configure({ mode: 'serial' });

let returnShipmentPath = '';

test('신규 운영 화면 375px 스모크 (정산/반품/보안)', async ({ page }) => {
  await login(page, 'admin@example.test');
  for (const path of ['/admin/settlements', '/admin/returns', '/admin/security', '/admin/dispatch']) {
    await page.goto(path);
    await expect(page.locator('h1').first()).toBeVisible();
    await noHorizontalOverflow(page);
  }
  await expect(page.getByTestId('dnd-status')).toHaveCount(0); // 상태 메시지는 동작 후에만 노출
  await page.goto('/admin/security');
  await expect(page.getByTestId('mfa-setup')).toBeVisible();

  await login(page, 'merchant@example.test');
  await page.goto('/merchant/settlements');
  await expect(page.locator('h1').first()).toBeVisible();
  await noHorizontalOverflow(page);
});

test('판매사: 배송 완료 건 반품 요청 → 회수 일정 선택', async ({ page }) => {
  await login(page, 'merchant@example.test');
  page.on('dialog', (d) => d.accept());
  await page.goto('/merchant/orders?status=DELIVERED');
  const link = page.locator('a[href^="/merchant/shipments/"]').first();
  await expect(link).toBeVisible();
  returnShipmentPath = (await link.getAttribute('href'))!;
  await page.goto(returnShipmentPath);
  const panel = page.getByTestId('return-panel');
  await expect(panel).toBeVisible();
  await panel.getByLabel('반품 사유').fill('고객 단순 변심 (테스트)');
  await panel.getByTestId('return-request').click();
  await expect(panel.getByTestId('return-load-slots')).toBeVisible();
  await panel.getByTestId('return-load-slots').click();
  const slots = panel.getByTestId('return-slots');
  await expect(slots).toBeVisible();
  await slots.getByRole('button').first().click();
  await expect(panel.getByTestId('return-pickup')).toContainText('SCHEDULED');
  await noHorizontalOverflow(page);
});

test('운영자: 반품 목록 확인 → 현장 회수 → 판매사 인계 완료', async ({ page }) => {
  await login(page, 'admin@example.test');
  await page.goto('/admin/returns');
  await expect(page.getByTestId('returns-list')).toBeVisible();
  const id = returnShipmentPath.split('/').pop()!;
  await page.goto(`/admin/shipments/${id}`);
  const panel = page.getByTestId('return-panel');
  await panel.getByTestId('return-picked-up').click();
  await expect(panel.getByTestId('return-complete')).toBeVisible();
  await panel.getByTestId('return-complete').click();
  await expect(panel.getByTestId('return-pickup')).toContainText('COMPLETED');
});

test('재무: 정산 초안 생성', async ({ page }) => {
  await login(page, 'admin@example.test');
  await page.goto('/admin/settlements');
  await page.getByTestId('settlement-generate').click();
  await expect(page.getByRole('status')).toContainText('초안');
});
