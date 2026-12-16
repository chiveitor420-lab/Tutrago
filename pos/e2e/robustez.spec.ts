import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';

/**
 * Impresoras simuladas para los 3 drivers directos. Los bytes quedan en window.__jobs
 * (un string por envío). window.__fail = true hace fallar la próxima escritura.
 */
const fakePrinters = () => {
  const w = window as any;
  w.__jobs = [];
  w.__fail = false;
  const sink = (bytes: Uint8Array) => {
    if (w.__fail) throw new Error('Impresora apagada');
    w.__jobs.push(String.fromCharCode(...Array.from(bytes)));
  };
  // Web Serial
  const port = {
    writable: null as any,
    getInfo: () => ({}),
    async open() {
      this.writable = new WritableStream({ write: (c: Uint8Array) => sink(c) });
    },
    async close() {
      this.writable = null;
    },
  };
  Object.defineProperty(navigator, 'serial', {
    value: { getPorts: async () => (sessionStorage.getItem('granted') ? [port] : []), requestPort: async () => (sessionStorage.setItem('granted', '1'), port) },
  });
  // WebUSB (clase impresora, endpoint bulk OUT 2)
  const usbDev = {
    opened: false,
    productName: 'POS-58 USB',
    configuration: {
      interfaces: [{ interfaceNumber: 0, alternates: [{ interfaceClass: 7, endpoints: [{ direction: 'in', type: 'bulk', endpointNumber: 1 }, { direction: 'out', type: 'bulk', endpointNumber: 2 }] }] }],
    },
    async open() { this.opened = true; },
    async close() { this.opened = false; },
    async selectConfiguration() {},
    async claimInterface() {},
    async transferOut(ep: number, data: Uint8Array) {
      if (ep !== 2) throw new Error('endpoint equivocado');
      sink(data);
      return { status: 'ok' };
    },
  };
  Object.defineProperty(navigator, 'usb', {
    value: { getDevices: async () => (sessionStorage.getItem('usb') ? [usbDev] : []), requestDevice: async () => (sessionStorage.setItem('usb', '1'), usbDev) },
  });
  // Web Bluetooth (BLE, write without response, en pedazos de 20 bytes)
  w.__bleChunks = [];
  let buf: number[] = [];
  const ch = {
    properties: { writeWithoutResponse: true, write: false },
    async writeValueWithoutResponse(part: Uint8Array) {
      if (w.__fail) throw new Error('BLE desconectado');
      w.__bleChunks.push(part.length);
      buf.push(...Array.from(part));
      // un ticket termina con ESC d n (feed)
      if (buf.length >= 3 && buf[buf.length - 3] === 0x1b && buf[buf.length - 2] === 0x64) {
        w.__jobs.push(String.fromCharCode(...buf));
        buf = [];
      }
    },
  };
  const bleDev = {
    name: 'PT-210',
    addEventListener() {},
    gatt: { connected: true, connect: async () => ({ getPrimaryServices: async () => [{ getCharacteristics: async () => [ch] }] }), disconnect() {} },
  };
  Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async () => bleDev } });
};

const jobs = (page: Page) => page.evaluate(() => (window as any).__jobs as string[]);

async function login(page: Page, user: string, pin: string) {
  await page.getByTestId(`user-${user}`).click();
  await page.keyboard.type(pin);
}
async function openShift(page: Page, amount = '10000') {
  await page.getByTestId('tab-pos').click();
  await page.getByTestId('open-amount').fill(amount);
  await page.getByTestId('open-submit').click();
  await expect(page.getByText(/Caja #\d+ abierta/)).toBeVisible();
}
async function connect(page: Page, transport: string) {
  await page.getByTestId('tab-ajustes').click();
  await page.getByTestId(`transport-${transport}`).click();
  await page.getByTestId('printer-connect').click();
  await expect(page.getByTestId('printer-status')).not.toHaveText('Sin conectar');
}

test.beforeEach(async ({ page }) => {
  page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'BORRAR' : undefined));
  await page.addInitScript(fakePrinters);
});

for (const t of ['usb', 'ble', 'serial'] as const) {
  test(`driver ${t}: ticket de prueba y comanda llegan completos`, async ({ page }) => {
    await page.goto('/');
    await login(page, 'cajero', '0000');
    await openShift(page);
    await connect(page, t);
    await page.getByTestId('print-test').click();
    await expect.poll(async () => (await jobs(page)).length).toBe(1);
    expect((await jobs(page))[0]).toContain('TICKET DE PRUEBA');
    await page.getByTestId('tab-pos').click();
    await page.getByTestId('tile-heineken').click();
    await page.getByTestId('pay-tarjeta').click();
    await expect.poll(async () => (await jobs(page)).length).toBe(2);
    const j = (await jobs(page))[1];
    expect(j.startsWith('\x1b@')).toBe(true);
    expect(j).toContain('#0001');
    expect(j).toContain('Cerveza Heineken');
    expect(j).toContain('$8.000');
    if (t === 'ble') expect(Math.max(...(await page.evaluate(() => (window as any).__bleChunks)))).toBeLessThanOrEqual(20);
  });
}

test('impresora se apaga en plena venta: la venta queda, aviso rojo, reintentar', async ({ page }) => {
  await page.goto('/');
  await login(page, 'cajero', '0000');
  await openShift(page);
  await connect(page, 'usb');
  await page.getByTestId('tab-pos').click();
  await page.evaluate(() => ((window as any).__fail = true));
  await page.getByTestId('tile-fernet').click();
  await page.getByTestId('pay-efectivo').click();
  await page.getByTestId('cash-exact').click();
  await expect(page.getByTestId('toast-error')).toContainText('#1 NO se imprimió');
  await expect(page.getByTestId('printer-pill')).toContainText('Revisar');
  await expect(page.getByText('Próx. #0002')).toBeVisible(); // la venta se guardó igual
  await page.getByTestId('tab-caja').click();
  await expect(page.getByTestId('sale-1')).toContainText('sin imprimir');
  // vuelve la impresora
  await page.evaluate(() => ((window as any).__fail = false));
  await page.getByTestId('toast-error').getByRole('button', { name: 'Reintentar' }).click();
  await expect(page.getByTestId('sale-1')).not.toContainText('sin imprimir');
  const j = await jobs(page);
  expect(j.at(-1)).toContain('REIMPRESION');
  // reimprimir manual desde Caja
  await page.getByTestId('sale-1').getByRole('button', { name: 'Reimprimir' }).click();
  await expect.poll(async () => (await jobs(page)).length).toBe(j.length + 1);
});

test('admin: promo nueva con opciones, PIN para anular, arqueo visible, historial, backup y restore', async ({ page }) => {
  await page.goto('/');
  await login(page, 'admin', '1234');

  // ajustes de operación
  await page.getByTestId('tab-ajustes').click();
  await page.getByText('Anular venta requiere PIN de admin').click();

  // nueva promo con 2 opciones
  await page.getByTestId('tab-carta').click();
  await page.getByTestId('product-new').click();
  await page.getByTestId('pe-name').fill('Promo Gin x2');
  await page.getByTestId('pe-price').fill('20000');
  await page.locator('select').first().selectOption('promos');
  await page.locator('textarea').fill('2 Gin Tonic\n1 Gin Tonic + 1 Gin Soda');
  await page.getByTestId('pe-save').click();
  await expect(page.getByText('Promo Gin x2', { exact: true })).toBeVisible();

  await openShift(page, '20000');
  await page.getByText('Promo Gin x2', { exact: true }).click();
  await page.getByRole('button', { name: '1 Gin Tonic + 1 Gin Soda' }).click();
  await page.getByTestId('pay-mp').click();
  await expect(page.getByTestId('flash')).toContainText('#0001');
  await page.getByTestId('tile-agua').click();
  await page.getByTestId('pay-efectivo').click();
  await page.getByTestId('cash-exact').click();
  await expect(page.getByTestId('flash')).toContainText('#0002');

  // logout -> cajero anula con PIN admin
  await page.getByTestId('logout').click();
  await login(page, 'cajero', '0000');
  await page.getByTestId('tab-caja').click();
  await page.getByTestId('void-2').click();
  await page.getByTestId('void-reason').fill('Error de carga');
  await page.getByTestId('void-confirm').click();
  await page.keyboard.type('0000'); // PIN de cajero no autoriza
  await expect(page.getByText(/PIN incorrecto/)).toBeVisible();
  await page.keyboard.type('1234');
  await expect(page.getByTestId('sale-2')).toContainText('ANULADA');
  await expect(page.getByTestId('sale-2')).toContainText('autorizó Organizador');

  // admin cierra viendo lo esperado
  await page.getByTestId('logout').click();
  await login(page, 'admin', '1234');
  await page.getByTestId('tab-caja').click();
  await expect(page.getByTestId('shift-report')).toContainText('$20.000');
  const stock = await page.getByTestId('stock-table').innerText();
  expect(stock).toMatch(/1\s+Gin Tonic/);
  expect(stock).toMatch(/1\s+Gin Soda/);
  expect(stock).not.toContain('Agua');
  await page.getByTestId('close-shift').click();
  await expect(page.getByText('Sistema:').first()).toBeVisible();
  await page.getByTestId('count-efectivo').fill('20000');
  await page.getByTestId('count-mp').fill('20000');
  await page.getByTestId('count-tarjeta').fill('0');
  await page.getByTestId('close-next').click();
  await page.getByTestId('close-confirm').click();
  await expect(page.getByTestId('diff-total')).toHaveText('$0');
  await page.getByTestId('closed-done').click();
  await expect(page.getByText('Caja #1')).toBeVisible(); // historial

  // backup
  await page.getByTestId('tab-ajustes').click();
  const dl = page.waitForEvent('download');
  await page.getByTestId('backup').click();
  const path = 'test-results/backup.json';
  await (await dl).saveAs(path);
  const data = JSON.parse(fs.readFileSync(path, 'utf8'));
  expect(data.sales).toHaveLength(2);

  // reset de fábrica -> carta original, sin ventas
  await page.getByRole('button', { name: /Borrar todo/ }).click();
  await login(page, 'admin', '1234');
  await page.getByTestId('tab-carta').click();
  await expect(page.getByText('Promo Gin x2', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Próx. #0001')).toBeVisible();

  // restaurar backup -> vuelve todo
  await page.getByTestId('tab-ajustes').click();
  await page.locator('input[type=file]').setInputFiles(path);
  await expect(page.getByText('Backup restaurado')).toBeVisible();
  await expect(page.getByText('Próx. #0003')).toBeVisible();
  await page.getByTestId('tab-carta').click();
  await expect(page.getByText('Promo Gin x2', { exact: true })).toBeVisible();
});

test('PIN mal en login no entra; caja no se puede cerrar sin cargar los 3 montos', async ({ page }) => {
  await page.goto('/');
  await login(page, 'cajero', '1111');
  await expect(page.getByText('PIN incorrecto')).toBeVisible();
  await expect(page.getByTestId('tab-pos')).toHaveCount(0);
  await page.keyboard.type('0000');
  await openShift(page);
  await page.getByTestId('tab-caja').click();
  await page.getByTestId('close-shift').click();
  await page.getByTestId('count-efectivo').fill('10000');
  await expect(page.getByTestId('close-next')).toBeDisabled();
  await page.getByTestId('count-mp').fill('0');
  await page.getByTestId('count-tarjeta').fill('0');
  await expect(page.getByTestId('close-next')).toBeEnabled();
});
