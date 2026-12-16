import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';

/** Web Serial simulado: captura los bytes ESC/POS que mandaría a la impresora. */
const fakeSerial = () => {
  (window as any).__serialJobs = [];
  const port = {
    writable: null as any,
    getInfo: () => ({}),
    async open() {
      this.writable = new WritableStream({
        write(chunk: Uint8Array) {
          (window as any).__serialJobs.push(Array.from(chunk));
        },
      });
    },
    async close() {
      this.writable = null;
    },
  };
  Object.defineProperty(navigator, 'serial', {
    // como Chrome real: un puerto ya autorizado vuelve en getPorts() después de recargar
    value: {
      getPorts: async () => (sessionStorage.getItem('granted') ? [port] : []),
      requestPort: async () => (sessionStorage.setItem('granted', '1'), port),
    },
  });
};

const jobs = (page: Page) => page.evaluate(() => ((window as any).__serialJobs as number[][]).map((b) => String.fromCharCode(...b)));

async function login(page: Page, user: string, pin: string) {
  await page.getByTestId(`user-${user}`).click();
  await page.keyboard.type(pin);
}

test.beforeEach(async ({ page }) => {
  page.on('dialog', (d) => d.accept());
  await page.addInitScript(fakeSerial);
});

test('recorrido completo del festival', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('event-name')).toHaveText('Voyant Groove Vol. 4');
  await page.screenshot({ path: 'test-results/01-login.png' });

  // 1. login cajero + apertura
  await login(page, 'cajero', '0000');
  await page.getByTestId('open-amount').fill('50000');
  await page.getByTestId('open-operator').fill('Juli');
  await page.getByTestId('open-submit').click();
  await expect(page.getByText('Caja #1 abierta')).toBeVisible();

  // 2. impresora + ticket de prueba (Web Serial)
  await page.getByTestId('tab-ajustes').click();
  await page.getByTestId('transport-serial').click();
  await page.getByTestId('printer-connect').click();
  await expect(page.getByTestId('printer-status')).toHaveText('Puerto serie / BT');
  await page.getByTestId('print-test').click();
  await expect.poll(async () => (await jobs(page)).length).toBe(1);
  const testTicket = (await jobs(page))[0];
  expect(testTicket).toContain('TICKET DE PRUEBA');
  expect(testTicket.startsWith('\x1b@')).toBe(true);
  await page.screenshot({ path: 'test-results/02-ajustes.png', fullPage: true });

  // 3. ventas con los 3 medios de pago
  await page.getByTestId('tab-pos').click();
  await page.getByTestId('tile-fernet').click();
  await page.getByTestId('tile-fernet').click();
  await page.getByTestId('tile-schneider').click();
  await expect(page.getByTestId('cart-total')).toHaveText('$26.500');
  await page.screenshot({ path: 'test-results/03-pos-carrito.png' });
  await page.getByTestId('pay-efectivo').click();
  await page.getByTestId('cash-exact').click();
  await expect(page.getByTestId('flash')).toContainText('#0001');
  await page.screenshot({ path: 'test-results/04-cobrado.png' });
  await expect.poll(async () => (await jobs(page)).length).toBe(2);
  const t1 = (await jobs(page))[1];
  expect(t1).toContain('#0001');
  expect(t1).toContain('EFECTIVO');
  expect(t1).toContain('$26.500');
  expect(t1).toContain('2x Fernet Branca con');

  await page.getByTestId('tile-promo-tardeo-fernet-vodka').click();
  await page.getByTestId('variant-1 Fernet + 1 Vodka Pomelo').click();
  await expect(page.getByTestId('cart-total')).toHaveText('$15.000');
  await page.getByTestId('pay-mp').click();
  await expect(page.getByTestId('flash')).toContainText('#0002');

  await page.getByTestId('tile-last-call').click();
  await page.getByTestId('tile-coca').click();
  await page.keyboard.press('F3'); // atajo Posnet
  await expect(page.getByTestId('flash')).toContainText('#0003');

  await page.getByTestId('tile-gin-tonic').click();
  await page.getByTestId('pay-efectivo').click();
  await page.getByTestId('cash-exact').click();
  await expect(page.getByTestId('flash')).toContainText('#0004');
  await expect.poll(async () => (await jobs(page)).length).toBe(5);
  expect((await jobs(page))[2]).toContain('MERCADO PAGO QR');
  expect((await jobs(page))[2]).toContain('> 1 Fernet + 1 Vodka Pomelo');
  expect((await jobs(page))[3]).toContain('POSNET / TARJETA');

  // pedido a medio armar + recarga: no se pierde nada
  await page.getByTestId('tile-agua').click();
  await page.reload();
  await expect(page.getByText('Próx. #0005')).toBeVisible();
  await expect(page.getByTestId('cart-total')).toHaveText('$4.500');
  await expect(page.getByTestId('printer-pill')).toContainText('OK');
  await page.getByTestId('cart-clear').click();

  // agotar producto
  await page.getByTestId('soldout-toggle').click();
  await page.getByTestId('tile-heineken').click();
  await page.getByTestId('soldout-toggle').click();
  await expect(page.getByTestId('tile-heineken')).toContainText('AGOTADO');
  await page.getByTestId('tile-heineken').click();
  await expect(page.getByTestId('cart-total')).toHaveText('$0');

  // 4. anulación + egreso
  await page.getByTestId('tab-caja').click();
  await expect(page.getByText('Arqueo ciego')).toBeVisible(); // cajero no ve totales
  await page.getByTestId('void-4').click();
  await page.getByTestId('void-reason').fill('Cobrado de más');
  await page.getByTestId('void-confirm').click();
  await expect(page.getByTestId('sale-4')).toContainText('ANULADA: Cobrado de más');
  await page.getByTestId('mov-egreso').click();
  await page.getByTestId('mov-amount').fill('8000');
  await page.getByTestId('mov-reason').fill('Pago de hielo');
  await page.getByTestId('mov-submit').click();
  await expect(page.getByText('Pago de hielo')).toBeVisible();
  await page.screenshot({ path: 'test-results/05-caja.png', fullPage: true });

  // 5. cierre ciego + Ticket Z
  await page.getByTestId('close-shift').click();
  await expect(page.getByText('Sistema:')).toHaveCount(0);
  await page.getByTestId('count-efectivo').fill('68000'); // esperado 50.000 + 26.500 - 8.000 = 68.500
  await page.getByTestId('count-mp').fill('15000');
  await page.getByTestId('count-tarjeta').fill('15000');
  const download = page.waitForEvent('download');
  await page.getByTestId('close-next').click();
  await page.getByTestId('close-confirm').click();
  expect((await download).suggestedFilename()).toMatch(/caja1-ventas.*\.csv$/);
  await expect(page.getByTestId('diff-total')).toHaveText('-$500');
  // (los jobs capturados se reinician con la recarga; la impresora se reconectó sola)
  await expect.poll(async () => (await jobs(page)).length).toBe(1);
  const z = (await jobs(page))[0];
  for (const s of ['CIERRE DE CAJA (Z)', 'Efectivo (1)', '$26.500', 'Mercado Pago QR (1)', '$15.000', 'UNIDADES FISICAS', 'Anuladas:', '1 ($12.000)', '- Pago de hielo', '-$500'])
    expect(z, s).toContain(s);
  const stock = await page.getByTestId('stock-table').innerText();
  expect(stock).toMatch(/3\s+Cerveza Schneider/);
  expect(stock).toMatch(/3\s+Fernet Branca con Coca/);
  expect(stock).toMatch(/1\s+Vodka Skyy \+ Pomelo/);
  expect(stock).toMatch(/1\s+Coca-Cola/);
  expect(stock).not.toContain('Gin Tonic');
  await page.screenshot({ path: 'test-results/06-cierre.png', fullPage: true });
  fs.writeFileSync('test-results/ticket-z.txt', z);

  // reimprimir Z
  await page.getByTestId('print-z').click();
  await expect.poll(async () => (await jobs(page)).length).toBe(2);

  // después del cierre vuelve a pedir apertura; el correlativo sigue
  await page.getByTestId('closed-done').click();
  await page.getByTestId('tab-pos').click();
  await expect(page.getByTestId('open-submit')).toBeVisible();
  await expect(page.getByText('Próx. #0005')).toBeVisible();
});

test('admin: precios, PIN incorrecto, fallback de navegador y bridge', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('user-admin').click();
  await page.keyboard.type('9999');
  await expect(page.getByText('PIN incorrecto')).toBeVisible();
  await page.keyboard.type('1234');
  await expect(page.getByTestId('tab-carta')).toBeVisible();

  // editar precio al vuelo
  await page.getByTestId('tab-carta').click();
  await page.getByTestId('edit-gin-tonic').click();
  await page.getByTestId('pe-price').fill('13000');
  await page.getByTestId('pe-save').click();
  await expect(page.getByTestId('row-gin-tonic')).toContainText('$13.000');
  await page.screenshot({ path: 'test-results/07-carta.png', fullPage: true });

  // fallback navegador 58mm
  await page.getByTestId('tab-ajustes').click();
  await page.getByTestId('transport-system').click();
  await page.getByTestId('print-test').click();
  const html = await page.evaluate(() => (window as any).__lastPrintHtml as string);
  expect(html).toContain('@page { size: 58mm auto');
  expect(html).toContain('TICKET DE PRUEBA');

  // bridge local -> archivo
  await page.getByTestId('transport-bridge').click();
  await page.getByTestId('printer-connect').click();
  await expect(page.getByTestId('printer-status')).toContainText('Bridge');
  await page.getByTestId('print-test').click();
  await expect.poll(() => (fs.existsSync('test-results/bridge.bin') ? fs.readFileSync('test-results/bridge.bin', 'latin1') : '')).toContain('TICKET DE PRUEBA');

  // 80mm cambia columnas
  await page.getByTestId('paper-width').selectOption('80');
  await expect(page.getByTestId('test-preview')).toContainText('123456789012345678901234567890123456789012345678');

  // admin ve totales en caja abierta
  await page.getByTestId('transport-system').click();
  await page.getByTestId('tab-pos').click();
  await page.getByTestId('open-amount').fill('0');
  await page.getByTestId('open-submit').click();
  await page.getByTestId('tile-gin-tonic').click();
  await expect(page.getByTestId('cart-total')).toHaveText('$13.000');
  await page.getByTestId('pay-mp').click();
  await page.getByTestId('tab-caja').click();
  await expect(page.getByTestId('shift-report')).toContainText('$13.000');
});

test('celular vertical: layout usable', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 860 });
  await page.goto('/');
  await login(page, 'cajero', '0000');
  await page.getByTestId('open-amount').fill('1000');
  await page.getByTestId('open-submit').click();
  await page.getByTestId('tile-fernet').click();
  await expect(page.getByTestId('pay-efectivo')).toBeInViewport();
  await page.screenshot({ path: 'test-results/08-celular.png' });
});

test('sin Internet: la app abre y vende igual (service worker)', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); // ya controlada por el SW
  await context.setOffline(true);
  await page.reload();
  await login(page, 'cajero', '0000');
  await page.getByTestId('open-amount').fill('0');
  await page.getByTestId('open-submit').click();
  await expect(page.getByText('Sin red · OK')).toBeVisible();
  await page.getByTestId('tile-agua').click();
  await page.getByTestId('pay-tarjeta').dblclick(); // doble toque: una sola venta
  await expect(page.getByTestId('flash')).toContainText('#0001');
  await expect(page.getByText('Próx. #0002')).toBeVisible();
  await context.setOffline(false);
});
