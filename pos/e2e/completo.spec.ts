import { test, expect, type Page, type BrowserContext, type Browser } from '@playwright/test';

const KEY = 'e2e-key';

/** Impresora serie simulada (bytes en window.__jobs) + permiso persistente. */
const fakeSerial = () => {
  const w = window as any;
  w.__jobs = [];
  const port = {
    writable: null as any,
    getInfo: () => ({}),
    async open() {
      this.writable = new WritableStream({ write: (c: Uint8Array) => w.__jobs.push(String.fromCharCode(...Array.from(c))) });
    },
    async close() {
      this.writable = null;
    },
  };
  Object.defineProperty(navigator, 'serial', {
    value: { getPorts: async () => (sessionStorage.getItem('granted') ? [port] : []), requestPort: async () => (sessionStorage.setItem('granted', '1'), port) },
  });
};
const jobs = (page: Page) => page.evaluate(() => (window as any).__jobs as string[]);

async function newCaja(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  await page.addInitScript(fakeSerial);
  await page.goto('/');
  return { ctx, page };
}

async function login(page: Page, user: string, pin: string) {
  await page.getByTestId(`user-${user}`).click();
  await page.keyboard.type(pin);
}

async function setupCloud(page: Page, code: string, opts: { mp?: boolean; qr?: boolean } = {}) {
  await page.getByTestId('tab-ajustes').click();
  await page.getByTestId('transport-serial').click();
  await page.getByTestId('printer-connect').click();
  await page.getByTestId('cloud-key').fill(KEY);
  await page.getByTestId('cloud-code').fill(code);
  await page.getByTestId('cloud-save').click();
  await page.getByTestId('cloud-test').click();
  await expect(page.getByTestId('toast-ok').filter({ hasText: 'Nube OK' })).toBeVisible();
  await page.getByTestId('cloud-toggle').check();
  await expect(page.getByTestId('cloud-status')).toHaveText('Sincronizado');
  if (opts.mp) await page.getByTestId('mp-toggle').check();
  if (opts.qr) await page.getByTestId('qrorders-toggle').check();
}

async function openShift(page: Page, amount = '10000') {
  await page.getByTestId('tab-pos').click();
  await page.getByTestId('open-amount').fill(amount);
  await page.getByTestId('open-submit').click();
  await expect(page.getByText(/Caja #\d+ abierta/)).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test('nube completa: 2 cajas, carta compartida, MP QR, pedido desde el celular, panel en vivo, offline', async ({ browser, request }) => {
  test.setTimeout(180_000);
  // ---------- Caja A (admin) ----------
  const A = await newCaja(browser);
  await login(A.page, 'admin', '1234');
  await setupCloud(A.page, 'A', { mp: true, qr: true });
  await A.page.getByTestId('cloud-push-catalog').click();
  await expect(A.page.getByText('Carta publicada')).toBeVisible();
  await openShift(A.page, '20000');
  await expect(A.page.getByText('Próx. #A-0001')).toBeVisible();

  // venta en efectivo con vuelto
  await A.page.getByTestId('tile-fernet').click();
  await A.page.getByTestId('tile-coca').click(); // 15.000
  await A.page.getByTestId('pay-efectivo').click();
  await A.page.getByTestId('cash-sug-20000').click();
  await expect(A.page.getByTestId('cash-change')).toHaveText('$5.000');
  await A.page.getByTestId('cash-confirm').click();
  await expect(A.page.getByTestId('flash')).toContainText('#A-0001');
  await expect(A.page.getByTestId('flash-change')).toHaveText('VUELTO $5.000');
  await expect.poll(async () => (await jobs(A.page)).find((j) => j.includes('#A-0001')) ?? '').toContain('Vuelto:');

  // cobro con QR de Mercado Pago (monto exacto, se confirma solo)
  await A.page.getByTestId('tile-gin-tonic').click();
  await A.page.getByTestId('pay-mp').click();
  const qr = A.page.getByTestId('mp-qr');
  await expect(qr).toBeVisible();
  expect(await qr.getAttribute('data-url')).toContain('mercadopago');
  const ref = await qr.getAttribute('data-ref');
  await expect(A.page.getByTestId('flash')).toHaveCount(0); // todavía no pagó
  const paid = await request.post(`/api/mp/mock-pay?ref=${ref}`, { headers: { 'x-tt-key': KEY } });
  expect(paid.ok()).toBe(true);
  await expect(A.page.getByTestId('flash')).toContainText('#A-0002', { timeout: 10_000 });
  await expect.poll(async () => (await jobs(A.page)).find((j) => j.includes('#A-0002')) ?? '').toContain('Op. MP:');

  // ---------- Cliente con el celular (/pedir) ----------
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const phone = await phoneCtx.newPage();
  await phone.goto('/pedir');
  await expect(phone.getByText('Voyant Groove Vol. 4')).toBeVisible();
  await phone.getByTestId('pedir-schneider').click();
  await phone.getByTestId('pedir-schneider').click();
  await phone.getByTestId('pedir-promo-tardeo-fernet-vodka').click();
  await phone.getByRole('button', { name: '2 Vodka Pomelo' }).click();
  await phone.getByTestId('pedir-send').click();
  const code = (await phone.getByTestId('pedir-code').innerText()).trim();
  expect(code).toMatch(/^[A-Z]\d{2}$/);
  await phone.screenshot({ path: 'test-results/10-pedir-codigo.png' });

  // la caja lo ve, lo carga y lo cobra
  await expect(A.page.getByTestId('qr-orders')).toContainText('(1)', { timeout: 15_000 });
  await A.page.getByTestId('qr-orders').click();
  await A.page.getByTestId(`qr-load-${code}`).click();
  await expect(A.page.getByTestId('cart-total')).toHaveText('$28.000'); // 2x6.500 + 15.000
  await A.page.getByTestId('pay-tarjeta').click();
  await expect(A.page.getByTestId('flash')).toContainText('#A-0003');
  await expect(phone.getByTestId('pedir-taken')).toBeVisible({ timeout: 15_000 });
  await expect(A.page.getByTestId('qr-orders')).toContainText('(0)');

  // ---------- Caja B (cajero, otra notebook) ----------
  const B = await newCaja(browser);
  await login(B.page, 'admin', '1234'); // el admin configura la caja una vez…
  await setupCloud(B.page, 'B');
  await B.page.getByTestId('logout').click();
  await login(B.page, 'cajero', '0000'); // …y opera el cajero
  // A cambia un precio y B lo recibe solo
  await A.page.getByTestId('tab-carta').click();
  await A.page.getByTestId('edit-agua').click();
  await A.page.getByTestId('pe-price').fill('5500');
  await A.page.getByTestId('pe-save').click();
  await B.page.getByTestId('cloud-pill').click();
  await openShift(B.page, '5000');
  await expect(B.page.getByTestId('tile-agua')).toContainText('$5.500', { timeout: 20_000 });
  await B.page.getByTestId('tile-agua').click();
  await B.page.getByTestId('pay-tarjeta').click();
  await expect(B.page.getByTestId('flash')).toContainText('#B-0001');

  // B se queda sin Internet: vende igual y sube después
  await B.ctx.setOffline(true);
  await B.page.getByTestId('tile-heineken').click();
  await B.page.getByTestId('pay-tarjeta').click();
  await expect(B.page.getByTestId('flash')).toContainText('#B-0002');
  await B.page.getByTestId('cloud-pill').click();
  await expect(B.page.getByTestId('cloud-pill')).toContainText('pend', { timeout: 10_000 });
  await B.ctx.setOffline(false);
  await B.page.getByTestId('cloud-pill').click();
  await expect(B.page.getByTestId('cloud-pill')).toContainText('OK', { timeout: 15_000 });

  // ---------- Panel en vivo del organizador ----------
  await A.page.getByTestId('tab-pos').click();
  await A.page.waitForTimeout(500);
  const panel = await phoneCtx.newPage();
  await panel.goto('/panel');
  await panel.getByTestId('panel-key').fill('mal');
  await panel.getByTestId('panel-enter').click();
  await expect(panel.getByText('Clave incorrecta')).toBeVisible();
  await panel.getByTestId('panel-key').fill(KEY);
  await panel.getByTestId('panel-enter').click();
  // 15.000 + 12.000 + 28.000 (A) + 5.500 + 8.000 (B) = 68.500
  await expect(panel.getByTestId('panel')).toContainText('$68.500', { timeout: 20_000 });
  await expect(panel.getByText('Caja A')).toBeVisible();
  await expect(panel.getByText('Caja B')).toBeVisible();
  await expect(panel.getByTestId('panel-units')).toContainText('Vodka Skyy + Pomelo');
  await panel.setViewportSize({ width: 1280, height: 900 });
  await panel.screenshot({ path: 'test-results/11-panel.png', fullPage: true });

  // anular en A se refleja en el panel
  await A.page.getByTestId('tab-caja').click();
  await A.page.getByTestId('void-2').click();
  await A.page.getByTestId('void-reason').fill('Prueba');
  await A.page.getByTestId('void-confirm').click();
  await A.page.getByTestId('tab-ajustes').click();
  await A.page.getByTestId('cloud-sync').click();
  await expect(panel.getByTestId('panel')).toContainText('$56.500', { timeout: 25_000 });

  await A.ctx.close();
  await B.ctx.close();
  await phoneCtx.close();
});

test('stock con alertas, copias de comanda, vuelto por teclado y backup automático', async ({ browser }) => {
  const { ctx, page } = await newCaja(browser);
  await login(page, 'admin', '1234');
  await page.getByTestId('tab-ajustes').click();
  await page.getByTestId('transport-serial').click();
  await page.getByTestId('printer-connect').click();
  await page.getByTestId('copies').selectOption('2');
  await page.getByLabel('o cada cuántas ventas').fill('5');
  await openShift(page);

  // stock: 5 Schneider, avisar con 3
  await page.getByTestId('tab-stock').click();
  await page.getByTestId('count-cerveza-schneider').fill('5');
  await page.getByTestId('stockrow-cerveza-schneider').locator('input').nth(1).fill('3');
  await page.getByTestId('save-cerveza-schneider').click();
  await expect(page.getByTestId('left-cerveza-schneider')).toHaveText('5');
  await page.screenshot({ path: 'test-results/12-stock.png', fullPage: true });

  await page.getByTestId('tab-pos').click();
  await page.getByTestId('tile-last-call').click(); // 2 Schneider
  await page.getByTestId('pay-tarjeta').click();
  await expect(page.getByTestId('stock-schneider')).toHaveText('quedan 3');
  await expect(page.getByTestId('stock-last-call')).toHaveText('quedan 1');
  // 2 copias: CLIENTE y BARRA
  await expect.poll(async () => (await jobs(page)).length).toBe(2);
  const [c1, c2] = await jobs(page);
  expect(c1).toContain('-- CLIENTE --');
  expect(c2).toContain('-- BARRA --');

  await page.getByTestId('tile-schneider').click();
  await page.getByTestId('tile-schneider').click();
  await page.getByTestId('tile-schneider').click();
  await page.keyboard.press('F1'); // efectivo -> calculadora
  await expect(page.getByTestId('cash-exact')).toBeVisible();
  await page.keyboard.press('Enter'); // exacto
  await expect(page.getByTestId('flash')).toContainText('#0002');
  await expect(page.getByTestId('stock-schneider')).toHaveText('SIN STOCK');
  await page.screenshot({ path: 'test-results/13-pos-stock.png' });
  await page.getByTestId('tab-stock').click();
  await expect(page.getByTestId('left-cerveza-schneider')).toHaveText('0');

  // backup automático a las 5 ventas
  await page.getByTestId('tab-pos').click();
  const dl = page.waitForEvent('download');
  for (let i = 0; i < 3; i++) {
    await page.getByTestId('tile-agua').click();
    await page.getByTestId('pay-tarjeta').click();
    await expect(page.getByTestId('flash')).toContainText(`#000${3 + i}`);
    await page.getByTestId('flash').click();
  }
  expect((await dl).suggestedFilename()).toMatch(/^tutrago-autobackup-.*\.json$/);

  // reporte por hora + ticket promedio en Caja (admin)
  await page.getByTestId('tab-caja').click();
  await expect(page.getByTestId('hourbars')).toBeVisible();
  await expect(page.getByTestId('shift-report')).toContainText('promedio');
  await page.screenshot({ path: 'test-results/14-caja-reporte.png', fullPage: true });
  await ctx.close();
});

test('MP: recarga a mitad del cobro retoma, cancelar con pago ya entrado lo registra, nunca duplica', async ({ browser, request }) => {
  const { ctx, page } = await newCaja(browser);
  await login(page, 'admin', '1234');
  await setupCloud(page, 'C', { mp: true, qr: true });
  await page.getByTestId('cloud-push-catalog').click();
  await openShift(page);

  // 1) se recarga la página con el QR en pantalla: al volver retoma el MISMO cobro
  await page.getByTestId('tile-gin-soda').click();
  await page.getByTestId('pay-mp').click();
  const ref1 = await page.getByTestId('mp-qr').getAttribute('data-ref');
  await page.reload();
  await expect(page.getByText('Se retomó un cobro de MP')).toBeVisible();
  expect(await page.getByTestId('mp-qr').getAttribute('data-ref')).toBe(ref1);
  await request.post(`/api/mp/mock-pay?ref=${ref1}`, { headers: { 'x-tt-key': KEY } });
  await expect(page.getByTestId('flash')).toContainText('#C-0001', { timeout: 10_000 });
  await page.getByTestId('flash').click();

  // 2) el cliente paga y el cajero toca Cancelar antes de que lo detecte: se registra igual
  await page.getByTestId('tile-coca').click();
  await page.getByTestId('pay-mp').click();
  const ref2 = await page.getByTestId('mp-qr').getAttribute('data-ref');
  await request.post(`/api/mp/mock-pay?ref=${ref2}`, { headers: { 'x-tt-key': KEY } });
  await page.getByTestId('mp-cancel').click();
  await expect(page.getByTestId('flash')).toContainText('#C-0002', { timeout: 10_000 });
  await page.getByTestId('flash').click();

  // 3) confirmación manual + pago que entra después: UNA sola venta
  await page.getByTestId('tile-agua').click();
  await page.getByTestId('pay-mp').click();
  const ref3 = await page.getByTestId('mp-qr').getAttribute('data-ref');
  await page.getByTestId('mp-manual').click();
  await expect(page.getByTestId('flash')).toContainText('#C-0003');
  await request.post(`/api/mp/mock-pay?ref=${ref3}`, { headers: { 'x-tt-key': KEY } });
  await page.waitForTimeout(5000); // más que el intervalo de consulta
  await expect(page.getByText('Próx. #C-0004')).toBeVisible();

  // 4) pedido QR cargado y vaciado sin cobrar: vuelve a la lista y la venta siguiente no lo toca
  const phone = await ctx.newPage();
  await phone.goto('/pedir');
  await phone.getByTestId('pedir-coca').click();
  await phone.getByTestId('pedir-send').click();
  const code = (await phone.getByTestId('pedir-code').innerText()).trim();
  await expect(page.getByTestId('qr-orders')).toContainText('(1)', { timeout: 15_000 });
  await page.getByTestId('qr-orders').click();
  await page.getByTestId(`qr-load-${code}`).click();
  await expect(page.getByTestId('qr-orders')).toContainText('(0)', { timeout: 10_000 }); // reservado para esta caja
  await page.getByRole('button', { name: 'Restar' }).click(); // queda vacío con "−"
  await expect(page.getByTestId('qr-orders')).toContainText('(1)', { timeout: 15_000 }); // liberado
  await page.getByTestId('tile-heineken').click();
  await page.getByTestId('pay-tarjeta').click();
  await expect(page.getByTestId('flash')).toContainText('#C-0004');
  await page.waitForTimeout(6000);
  await expect(phone.getByTestId('pedir-code')).toBeVisible(); // el cliente sigue "pendiente", no "cobrado"
  await page.getByTestId('tab-caja').click();
  await expect(page.getByTestId('sales-list').locator('.sale-row')).toHaveCount(4);
  await ctx.close();
});
