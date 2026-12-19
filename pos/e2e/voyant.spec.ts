import { test, expect, type Page } from '@playwright/test';

async function loginAndOpen(page: Page) {
  await page.goto('/');
  await page.getByTestId('user-cajero').click();
  await page.keyboard.type('0000');
  await page.getByTestId('open-amount').fill('0');
  await page.getByTestId('open-submit').click();
  await expect(page.getByTestId('tarifa-general')).toBeVisible();
}

test('tarifa GENERAL por defecto, Carpano $13k/$10k y vuelta automática tras cobrar', async ({ page }) => {
  await loginAndOpen(page);
  await expect(page.getByTestId('tarifa-general')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('tarifa-vaso')).toHaveAttribute('aria-checked', 'false');

  // (b) Vermut Carpano GENERAL = $13.000
  await page.getByTestId('tile-vermut').click();
  await expect(page.getByTestId('cart-total')).toHaveText('$13.000');

  // (a) cambiar a CON VASO / STAFF -> Carpano $10.000
  await page.getByTestId('tarifa-vaso').click();
  await expect(page.getByTestId('tarifa-vaso')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('cart-total')).toHaveText('$10.000');

  // confirmar venta -> vuelve automáticamente a GENERAL (FREE)
  await page.getByTestId('pay-tarjeta').click();
  await expect(page.getByTestId('flash')).toBeVisible();
  await expect(page.getByTestId('tarifa-general')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('tarifa-vaso')).toHaveAttribute('aria-checked', 'false');
});

test('pedido mixto por línea (3 Fernet -> 2 GRAL + 1 VASO = $39.000) y vaciar resetea a GENERAL', async ({ page }) => {
  await loginAndOpen(page);
  await page.getByTestId('tile-fernet').click();
  await page.getByTestId('tile-fernet').click();
  await page.getByTestId('tile-fernet').click();
  await expect(page.getByTestId('cart-total')).toHaveText('$42.000');

  await page.getByTestId('line-tarifa-fernet-general').click();
  await expect(page.getByTestId('cart-total')).toHaveText('$39.000');
  await expect(page.getByTestId('cart-discount')).toContainText('$3.000');

  await page.getByTestId('tarifa-vaso').click();
  await expect(page.getByTestId('cart-total')).toHaveText('$33.000');
  await page.getByTestId('cart-clear').click();
  await expect(page.getByTestId('tarifa-general')).toHaveAttribute('aria-checked', 'true');
});

test('franja horaria de promo Tardeo (19:00 habilitada, 22:00 bloqueada)', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 19, 19, 0, 0));
  await loginAndOpen(page);
  await page.getByTestId('tile-promo-tardeo-vermut').click();
  await expect(page.getByTestId('cart-total')).toHaveText('$22.000');

  await page.clock.setFixedTime(new Date(2026, 11, 19, 22, 0, 0));
  await page.goto('/');
  await page.getByTestId('cart-clear').click();
  await page.getByTestId('tile-promo-tardeo-vermut').click();
  await expect(page.getByTestId('cart-total')).toHaveText('$0');
  await expect(page.getByTestId('toast-info')).toContainText('18:00 a 21:00');
});

test('sin Gin en carta, stock precargado y nómina de 37 cortesías visible sin nube', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('user-admin').click();
  await page.keyboard.type('1234');
  await page.getByTestId('open-amount').fill('0');
  await page.getByTestId('open-submit').click();

  await expect(page.getByTestId('tile-gin-tonic')).toHaveCount(0);
  await expect(page.getByTestId('tile-gin-soda')).toHaveCount(0);
  await expect(page.getByTestId('tile-promo-tardeo-fernet')).toBeVisible();

  await page.getByTestId('tab-stock').click();
  await expect(page.getByTestId('left-fernet-branca-con-coca')).toHaveText('1020');
  await expect(page.getByTestId('left-agua-mineral')).toHaveText('300');
  await expect(page.getByTestId('left-coca-cola')).toHaveText('379');
  await expect(page.getByTestId('depot-inventory')).toBeVisible();
  await expect(page.getByTestId('depot-gin_blu_700')).toContainText('NO COMPRADO');

  await page.getByTestId('tab-cortesias').click();
  await expect(page.getByTestId('vouchers-table-local')).toBeVisible();
  await expect(page.getByTestId('vouchers-table-local').locator('tbody tr')).toHaveCount(37);
  await expect(page.getByTestId('cortesias')).toContainText('0 / 160');
});
