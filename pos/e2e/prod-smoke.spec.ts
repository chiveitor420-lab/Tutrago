/**
 * Prueba de humo contra el deploy real: E2E_BASE_URL=https://tutrago-pos.vercel.app E2E_KEY=... E2E_PANEL_KEY=... npx playwright test e2e/prod-smoke.spec.ts
 * Al final borra los datos de la nube (deja la carta publicada).
 */
import { test, expect } from '@playwright/test';

const KEY = process.env.E2E_KEY!;
const PANEL = process.env.E2E_PANEL_KEY!;

test('producción: nube, carta, venta, pedido QR, panel', async ({ browser, request }) => {
  test.setTimeout(150_000);
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'BORRAR' : undefined));
  await page.goto('/');
  await page.getByTestId('user-admin').click();
  await page.keyboard.type('1234');
  await page.getByTestId('tab-ajustes').click();
  await page.getByTestId('cloud-key').fill(KEY);
  await page.getByTestId('cloud-code').fill('Z');
  await page.getByTestId('cloud-save').click();
  await page.getByTestId('cloud-test').click();
  await expect(page.getByTestId('toast-ok').filter({ hasText: 'Nube OK' })).toContainText('base de datos OK');
  await page.getByTestId('cloud-toggle').check();
  await page.getByTestId('qrorders-toggle').check();
  await expect(page.getByTestId('cloud-status')).toHaveText('Sincronizado', { timeout: 20_000 });
  await page.getByTestId('cloud-push-catalog').click();
  await expect(page.getByText('Carta publicada')).toBeVisible();

  await page.getByTestId('tab-pos').click();
  await page.getByTestId('open-amount').fill('1000');
  await page.getByTestId('open-submit').click();
  await page.getByTestId('tile-fernet').click();
  await page.getByTestId('pay-tarjeta').click();
  await expect(page.getByTestId('flash')).toContainText('#Z-0001');

  const phone = await ctx.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.goto('/pedir');
  await phone.getByTestId('pedir-agua').click();
  await phone.getByTestId('pedir-send').click();
  const code = (await phone.getByTestId('pedir-code').innerText()).trim();
  await expect(page.getByTestId('qr-orders')).toContainText('(1)', { timeout: 20_000 });
  await page.getByTestId('qr-orders').click();
  await page.getByTestId(`qr-load-${code}`).click();
  await page.getByTestId('pay-tarjeta').click();
  await expect(page.getByTestId('flash')).toContainText('#Z-0002');
  await expect(phone.getByTestId('pedir-taken')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('cloud-pill').click();

  const panel = await ctx.newPage();
  await panel.goto('/panel');
  await panel.getByTestId('panel-key').fill(PANEL);
  await panel.getByTestId('panel-enter').click();
  await expect(panel.getByTestId('panel')).toContainText('$20.000', { timeout: 30_000 });
  await panel.screenshot({ path: 'test-results/prod-panel.png', fullPage: true });

  // limpieza: la nube arranca en cero para el evento
  const r = await request.post('/api/admin/reset', { headers: { 'x-tt-key': KEY }, data: { confirm: 'BORRAR' } });
  expect(r.ok()).toBe(true);
  const d = await (await request.get('/api/data', { headers: { 'x-tt-key': PANEL } })).json();
  expect(d.sales).toHaveLength(0);
  await ctx.close();
});
