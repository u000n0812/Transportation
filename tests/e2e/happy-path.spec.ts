import { expect, test, type Page } from '@playwright/test';

const PASSWORD = process.env.DEMO_PASSWORD ?? 'demo1234!';

async function login(page: Page, email: string) {
  await page.context().clearCookies();
  await page.goto('/login');
  await page.fill('#email', email);
  await page.fill('#password', PASSWORD);
  await page.getByTestId('login-submit').click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

test.describe.configure({ mode: 'serial' });

let bookingUrl = '';
let shipmentCode = '';
let shipmentPath = '';
let bookingDate = '';

test('1. 판매사: 주문 등록 → 예약 링크 발급', async ({ page }) => {
  await login(page, 'merchant@example.test');
  await page.goto('/merchant/orders/new');
  await page.fill('#ono', `E2E-${Date.now()}`);
  await page.fill('#cname', '이투이고객');
  await page.fill('#cphone', '010-0000-7777');
  await page.getByLabel('상품 1').selectOption('TABLE-4P');
  await page.fill('#road', '부산광역시 해운대구 테스트로 77');
  await page.fill('#daddr', '7동 707호');
  await page.getByTestId('order-submit').click();
  await expect(page.getByTestId('order-created')).toBeVisible();
  shipmentCode = (await page.getByTestId('created-shipment-code').innerText()).trim();
  bookingUrl = (await page.getByTestId('booking-url').innerText()).trim();
  expect(shipmentCode).toMatch(/^BS-/);
  expect(bookingUrl).toContain('/b/');
});

test('2. 운영자: 거점 도착 → 검수 정상(보관) → 예약 가능', async ({ page }) => {
  await login(page, 'admin@example.test');
  await page.goto(`/admin/shipments?q=${shipmentCode}`);
  await page.getByRole('link', { name: shipmentCode }).click();
  await page.waitForURL(/\/admin\/shipments\/[^/?]+$/);
  shipmentPath = new URL(page.url()).pathname;
  await page.getByTestId('admin-arrive').click();
  await expect(page.getByTestId('admin-inspect-ok')).toBeVisible();
  await page.getByTestId('admin-inspect-ok').click();
  await expect(page.getByTestId('detail-status')).toContainText('예약 가능');
});

test('3. 고객: 예약 링크 → 현장조건 → 시간대 → 견적 → 결제 실패 후 재시도 성공', async ({ page }) => {
  await page.context().clearCookies();
  await page.goto(bookingUrl.replace(/^https?:\/\/[^/]+/, ''));
  await expect(page.getByText(`배송번호 ${shipmentCode}`)).toBeVisible();
  // 주소는 판매사가 입력해 두었으므로 현장조건 단계부터
  await page.getByTestId('site-next').click();
  await expect(page.getByTestId('slot-picker')).toBeVisible();
  // 받고 싶은 날 직접 입력: 예약 범위 밖이면 이유 + 가까운 가능일 제시 → 대안 선택
  await page.fill('#desired-date-input', '2099-01-01');
  await expect(page.getByTestId('desired-date-result')).toContainText('열려 있습니다');
  const alt = page.locator('[data-testid^="alt-"]').first();
  const altDate = (await alt.getAttribute('data-testid'))!.slice(4);
  await alt.click();
  await expect(page.getByTestId(`date-${altDate}`)).toHaveAttribute('aria-selected', 'true');
  // 기사 1(팀 A, 08~18 근무)이 커버하는 오전/오후 시간대 선택
  const slot = page.locator('[data-testid="slot-09:00"]:not([disabled]), [data-testid="slot-12:00"]:not([disabled])').first();
  await slot.click();
  await expect(page.getByTestId('quote')).toBeVisible();
  await expect(page.getByTestId('quote-total')).toContainText('원');
  await page.getByTestId('book-submit').click();
  await expect(page.getByTestId('mock-payment')).toBeVisible();
  // 실패 경로: 결제 실패 시뮬레이션
  await page.getByRole('button', { name: '결제 실패 시뮬레이션' }).click();
  await expect(page.locator('[role=alert]:not(#__next-route-announcer__)')).toContainText('결제가 승인되지 않았습니다');
  // 재시도 → 성공
  await page.getByTestId('pay-confirm').click();
  await expect(page.getByTestId('booking-confirmed')).toBeVisible();
  await expect(page.getByTestId('shipment-status')).toContainText('예약 완료');
  const text = await page.getByTestId('booking-confirmed').innerText();
  const m = text.match(/(\d{1,2})\/(\d{1,2})\(/);
  expect(m).not.toBeNull();
});

test('4. 운영자: 배차 보드에서 팀 A 에 수동 배정', async ({ page }) => {
  await login(page, 'admin@example.test');
  await page.goto(shipmentPath);
  const booking = await page.getByTestId('detail-booking').innerText();
  bookingDate = booking.match(/\d{4}-\d{2}-\d{2}/)![0];
  await page.goto(`/admin/dispatch?date=${bookingDate}`);
  const card = page.getByTestId('unassigned').locator('li', { hasText: shipmentCode });
  await expect(card).toBeVisible();
  const select = card.getByLabel('배정 팀');
  const value = await select.locator('option', { hasText: '팀 A' }).getAttribute('value');
  await select.selectOption(value!);
  await card.getByRole('button', { name: '배정', exact: true }).click();
  await expect(page.getByTestId('team-팀 A')).toContainText(shipmentCode);
});

test('5. 기사: 배송 시작 → 도착 → 사진/수령확인 → 완료', async ({ page }) => {
  await login(page, 'driver@example.test');
  page.on('dialog', (d) => d.accept());
  await page.goto(`/driver?date=${bookingDate}`);
  const start = page.getByRole('button', { name: '상차 완료 · 배송 시작' });
  if (await start.isVisible()) await start.click();
  const stop = page.getByTestId(`stop-${shipmentCode}`);
  await expect(stop.getByTestId('stop-arrive')).toBeVisible();
  await stop.getByTestId('stop-arrive').click();
  await expect(stop.getByTestId('stop-status')).toHaveText('도착');
  await stop.getByTestId('stop-complete-open').click();
  await stop.getByTestId('mock-photo').check();
  await stop.getByTestId('receiver-confirm').check();
  await stop.getByTestId('stop-complete-submit').click();
  await expect(stop.getByTestId('stop-status')).toHaveText('완료');
});

test('6. 고객/판매사: 배송 완료 확인', async ({ page }) => {
  await page.context().clearCookies();
  await page.goto(bookingUrl.replace(/^https?:\/\/[^/]+/, ''));
  await expect(page.getByTestId('shipment-status')).toContainText('배송 완료');
  await login(page, 'merchant@example.test');
  await page.goto('/merchant/orders?status=DELIVERED');
  await expect(page.getByRole('link', { name: shipmentCode })).toBeVisible();
});
