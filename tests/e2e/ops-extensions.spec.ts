import { expect, test, type Page } from '@playwright/test';

/**
 * 운영 확장 기능 E2E (happy-path 이후 실행: 같은 테스트 DB 에 배송 완료 건이 존재한다고 가정).
 * - 375px 에서 신규 화면 가로 스크롤 없음
 * - 판매사 반품 요청 → 회수 일정 선택(실제 capacity)
 * - 운영자: 배차 보드에서 회수 건을 팀 A 로 드래그앤드롭 배정
 * - 기사: 위치 공유(live 모드, 브라우저 위치 mock) + 회수 stop 도착 → 회수 완료
 * - 운영자: 판매사 인계 완료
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
let returnCode = '';
let pickupDate = '';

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
  // 등록 시작만 하고 활성화하지 않는다 (QR 이 서버 생성 SVG 로 표시되는지 확인)
  await page.getByTestId('mfa-begin').click();
  await expect(page.getByTestId('mfa-qr')).toBeVisible();
  expect(await page.getByTestId('mfa-qr').getAttribute('src')).toMatch(/^data:image\/svg\+xml;base64,/);
  await noHorizontalOverflow(page);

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
  returnCode = (await link.innerText()).trim();
  await page.goto(returnShipmentPath);
  const panel = page.getByTestId('return-panel');
  await expect(panel).toBeVisible();
  await panel.getByLabel('반품 사유').fill('고객 단순 변심 (테스트)');
  await panel.getByTestId('return-request').click();
  await expect(panel.getByTestId('return-load-slots')).toBeVisible();
  await panel.getByTestId('return-load-slots').click();
  const slots = panel.getByTestId('return-slots');
  await expect(slots).toBeVisible();
  // happy-path 배송일(팀 A route 종료)과 겹치지 않도록 가장 늦은 회수 시간대를 고른다
  await slots.getByRole('button').last().click();
  await expect(panel.getByTestId('return-pickup')).toContainText('SCHEDULED');
  pickupDate = (await panel.getByTestId('return-pickup').innerText()).match(/\d{4}-\d{2}-\d{2}/)![0];
  await noHorizontalOverflow(page);
});

test('운영자: 배차 보드에서 회수 건을 팀 A 로 드래그앤드롭 배정', async ({ page }) => {
  await login(page, 'admin@example.test');
  page.on('dialog', (d) => d.accept()); // 근무시간/시간창 위반 시 강제 배정 확인
  await page.goto(`/admin/dispatch?date=${pickupDate}`);
  const pickups = page.getByTestId('return-pickups');
  await expect(pickups).toBeVisible();
  const item = pickups.getByTestId(`drag-${returnCode}`);
  await expect(item).toBeVisible();
  await item.dragTo(page.getByTestId('drop-team-팀 A'));
  await expect(page.getByTestId('dnd-status')).toContainText('완료');
  await expect(page.getByTestId('team-팀 A')).toContainText(returnCode);
  await expect(page.getByTestId('team-팀 A')).toContainText('회수');
});

test('기사: 위치 공유(live) + 회수 stop 도착 → 회수 완료', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 35.1631, longitude: 129.1635 }); // 부산 해운대구 부근 (테스트 좌표)
  await login(page, 'driver@example.test');
  page.on('dialog', (d) => d.accept());
  await page.goto('/driver/location');
  if ((await page.getByTestId('consent-state').innerText()) !== '동의함') {
    await page.getByRole('button', { name: '위치 공유 동의' }).click();
    await expect(page.getByTestId('consent-state')).toHaveText('동의함');
  }
  await page.goto(`/driver?date=${pickupDate}`);
  const start = page.getByRole('button', { name: '상차 완료 · 배송 시작' });
  if (await start.isVisible()) await start.click();
  const sent = page.waitForResponse((r) => r.url().endsWith('/api/driver/location') && r.request().method() === 'POST');
  await expect(page.getByTestId('live-location')).toBeVisible();
  expect((await sent).status()).toBe(200);
  await expect(page.getByTestId('live-location')).toContainText('전송됨');

  const stop = page.getByTestId(`stop-${returnCode}`);
  await expect(stop.getByTestId('stop-kind-pickup')).toBeVisible();
  await stop.getByTestId('stop-arrive').click();
  await expect(stop.getByTestId('stop-status')).toHaveText('도착');
  await stop.getByTestId('stop-complete-open').click();
  await stop.getByTestId('mock-photo').check();
  await stop.getByTestId('receiver-confirm').check();
  await stop.getByTestId('stop-complete-submit').click();
  await expect(stop.getByTestId('stop-status')).toHaveText('완료');
  await noHorizontalOverflow(page);
});

test('운영자: 반품 목록 확인 → 판매사 인계 완료', async ({ page }) => {
  await login(page, 'admin@example.test');
  await page.goto('/admin/returns');
  await expect(page.getByTestId('returns-list')).toBeVisible();
  const id = returnShipmentPath.split('/').pop()!;
  await page.goto(`/admin/shipments/${id}`);
  const panel = page.getByTestId('return-panel');
  await expect(panel.getByTestId('return-pickup')).toContainText('PICKED_UP'); // 기사가 현장 회수 완료
  await panel.getByTestId('return-complete').click();
  await expect(panel.getByTestId('return-pickup')).toContainText('COMPLETED');
});

test('재무: 정산 초안 생성', async ({ page }) => {
  await login(page, 'admin@example.test');
  await page.goto('/admin/settlements');
  await page.getByTestId('settlement-generate').click();
  await expect(page.getByRole('status')).toContainText('초안');
});
