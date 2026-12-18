import { test, expect, type Page, type Browser } from '@playwright/test';

/**
 * Consumiciones / cortesías digitales de punta a punta:
 * organizador carga tope y códigos → DJ pide desde el celular con su link → la barra entrega ($0)
 * → comanda impresa, stock descontado, caja intacta, Z y panel con las cortesías aparte.
 */
const KEY = 'e2e-key';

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

async function newCaja(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  await page.addInitScript(fakeSerial);
  await page.goto('/');
  return { ctx, page };
}

test('cortesías: tope global, link de WhatsApp, entrega en barra, plan B, anulación, caja, Z y panel', async ({ browser, request }) => {
  test.setTimeout(240_000);
  // la base de e2e se comparte entre specs: arrancar con la nube limpia y sin códigos previos
  const H = { 'x-tt-key': KEY };
  expect((await request.post('/api/admin/reset', { headers: H, data: { confirm: 'BORRAR' } })).ok()).toBe(true);
  for (const v of (await (await request.get('/api/vouchers', { headers: H })).json()).vouchers)
    await request.post('/api/vouchers/delete', { headers: H, data: { id: v.id } });
  await request.put('/api/vouchers/config', { headers: H, data: { enabled: true, globalMax: null } });
  const { page } = await newCaja(browser);
  await page.getByTestId('user-admin').click();
  await page.keyboard.type('1234');

  // nube + impresora + pedidos del celular
  await page.getByTestId('tab-ajustes').click();
  await page.getByTestId('transport-serial').click();
  await page.getByTestId('printer-connect').click();
  await page.getByTestId('cloud-key').fill(KEY);
  await page.getByTestId('cloud-code').fill('A');
  await page.getByTestId('cloud-save').click();
  await page.getByTestId('cloud-toggle').check();
  await expect(page.getByTestId('cloud-status')).toHaveText('Sincronizado');
  await page.getByTestId('qrorders-toggle').check();
  await page.getByTestId('cloud-push-catalog').click();
  await expect(page.getByText('Carta publicada')).toBeVisible();

  await page.getByTestId('tab-pos').click();
  await page.getByTestId('open-amount').fill('10000');
  await page.getByTestId('open-submit').click();

  // stock: no quedan Heineken, 10 aguas
  await page.getByTestId('tab-stock').click();
  await page.getByTestId('count-cerveza-heineken').fill('0');
  await page.getByTestId('save-cerveza-heineken').click();
  await page.getByTestId('count-agua-mineral').fill('10');
  await page.getByTestId('save-agua-mineral').click();
  await page.getByTestId('cloud-pill').click(); // sube el stock ya

  // ---------- organizador: tope 3 y códigos ----------
  await page.getByTestId('tab-cortesias').click();
  await page.getByTestId('courtesy-cap').fill('3');
  await page.getByTestId('courtesy-cap-save').click();
  await expect(page.getByText('Tope guardado')).toBeVisible();
  await page.getByTestId('voucher-name').fill('Mateo - DJ 02hs');
  await page.getByTestId('voucher-code').fill('mateo');
  await page.getByTestId('voucher-quota').fill('5');
  await page.getByTestId('voucher-create').click();
  await expect(page.getByTestId('voucher-MATEO')).toContainText('0/5');
  await page.getByTestId('voucher-bulk').fill('Franco - Caja, 2, FRANCO1\nSonido, 1');
  await page.getByTestId('voucher-bulk-create').click();
  await expect(page.getByText('2 personas cargadas')).toBeVisible();
  await expect(page.getByTestId('voucher-FRANCO1')).toContainText('0/2');
  await expect(page.getByTestId('vouchers-table')).toContainText(/SONIDO-[A-Z0-9]{2}/);
  // +1 / -1
  await page.getByTestId('voucher-plus-FRANCO1').click();
  await expect(page.getByTestId('voucher-FRANCO1')).toContainText('0/3');
  await page.getByTestId('voucher-minus-FRANCO1').click();
  await expect(page.getByTestId('voucher-FRANCO1')).toContainText('0/2');
  await page.screenshot({ path: 'test-results/30-cortesias-admin.png', fullPage: true });

  // ---------- DJ con el link de WhatsApp ----------
  await expect
    .poll(async () => (await (await request.get('/api/public/voucher?c=MATEO')).json()).productIds, { timeout: 20_000 })
    .not.toContain('heineken');
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const phone = await phoneCtx.newPage();
  await phone.goto('/pedir?c=mateo');
  await expect(phone.getByTestId('voucher-head')).toContainText('Hola Mateo - DJ 02hs');
  await expect(phone.getByTestId('voucher-left')).toContainText('Te quedan 5 de 5');
  await expect(phone.getByTestId('pedir-fernet')).toContainText('Cortesía');
  await expect(phone.getByTestId('pedir-heineken')).toHaveCount(0); // sin stock
  await expect(phone.getByTestId('pedir-promo-tardeo-schneider')).toHaveCount(0); // promos excluidas
  await phone.getByTestId('pedir-fernet').click();
  await phone.getByTestId('pedir-fernet').click();
  await expect(phone.getByTestId('pedir-send')).toContainText('$0');
  await phone.getByTestId('pedir-send').click();
  await expect(phone.getByTestId('pedir-courtesy-ok')).toHaveText('CORTESÍA VALIDADA · $0');
  await expect(phone.getByTestId('pedir-left')).toHaveText('Te quedan 3 consumiciones');
  const code = (await phone.getByTestId('pedir-code').innerText()).trim();
  await phone.screenshot({ path: 'test-results/31-pedir-cortesia.png' });

  // ---------- barra: lo ve como cortesía y lo entrega sin cobrar ----------
  await page.getByTestId('tab-pos').click();
  await expect(page.getByTestId('qr-orders')).toContainText('(1)', { timeout: 15_000 });
  await page.getByTestId('qr-orders').click();
  await expect(page.getByTestId(`qr-courtesy-${code}`)).toContainText('CORTESÍA · Mateo - DJ 02hs');
  await page.getByTestId(`qr-load-${code}`).click();
  await expect(page.getByTestId('cart-courtesy')).toContainText('Mateo');
  await expect(page.getByTestId('cart-total')).toHaveText('$0');
  await expect(page.getByTestId('pay-efectivo')).toHaveCount(0);
  await page.getByTestId('tile-coca').click(); // no se puede agrandar una cortesía
  await expect(page.getByText('no se pueden sumar productos')).toBeVisible();
  await page.keyboard.press('F1'); // ni cobrarla por teclado
  await expect(page.getByTestId('cash-exact')).toHaveCount(0);
  await page.getByTestId('deliver-courtesy').click();
  await expect(page.getByTestId('flash')).toContainText('#A-0001');
  await expect(page.getByTestId('flash')).toContainText('Cortesía · Mateo - DJ 02hs');
  await expect.poll(async () => (await jobs(page)).find((j) => j.includes('#A-0001')) ?? '').toContain('CORTESIA');
  const comanda = (await jobs(page)).find((j) => j.includes('#A-0001'))!;
  expect(comanda).toContain('Mateo - DJ 02hs');
  expect(comanda).toMatch(/TOTAL\s+\$0/);
  await expect(phone.getByTestId('pedir-delivered')).toHaveText('ENTREGADO', { timeout: 15_000 });
  await phone.screenshot({ path: 'test-results/32-pedir-entregado.png' });
  await expect(page.getByTestId('flash')).toHaveCount(0, { timeout: 5000 });

  // ---------- tope global: queda 1 en todo el evento ----------
  await phone.getByTestId('pedir-new').click();
  await expect(phone.getByTestId('voucher-left')).toContainText('Te quedan 3 de 5');
  await phone.getByTestId('pedir-agua').click();
  await phone.getByTestId('pedir-agua').click(); // la 2ª pasaría el tope
  await expect(phone.getByTestId('pedir-error')).toContainText('Te queda 1 consumición');
  await phone.getByTestId('pedir-send').click();
  const code2 = (await phone.getByTestId('pedir-code').innerText()).trim();
  await phone.getByTestId('pedir-new').click();
  await expect(phone.getByTestId('voucher-blocked')).toContainText('límite de consumiciones del evento');

  // la barra cancela ese pedido: vuelve el crédito
  await expect(page.getByTestId('qr-orders')).toContainText('(1)', { timeout: 15_000 });
  await page.getByTestId('qr-orders').click();
  await page.getByTestId(`qr-order-${code2}`).getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByTestId('qr-orders')).toContainText('(0)', { timeout: 10_000 });
  await page.keyboard.press('Escape');
  await phone.reload();
  await expect(phone.getByTestId('voucher-left')).toContainText('Te quedan 3 de 5');
  await expect(phone.getByTestId('voucher-blocked')).toHaveCount(0);

  // ---------- plan B en el mostrador: con código ----------
  await page.getByTestId('tile-agua').click();
  await page.getByTestId('pay-cortesia').click();
  await page.getByTestId('courtesy-code').fill('nadie');
  await page.getByTestId('courtesy-code-ok').click();
  await expect(page.getByTestId('courtesy-error')).toContainText('inexistente');
  await page.getByTestId('courtesy-code').fill('franco1');
  await page.getByTestId('courtesy-code-ok').click();
  await expect(page.getByTestId('flash')).toContainText('#A-0002');
  await expect(page.getByTestId('flash')).toContainText('Franco - Caja');
  await expect(page.getByTestId('flash')).toHaveCount(0, { timeout: 5000 });

  // tope alcanzado (3/3): otro código ya no puede
  await page.getByTestId('tile-agua').click();
  await page.getByTestId('pay-cortesia').click();
  await page.getByTestId('courtesy-code').fill('franco1');
  await page.getByTestId('courtesy-code-ok').click();
  await expect(page.getByTestId('courtesy-error')).toContainText('límite de consumiciones del evento');

  // ---------- plan B sin código: PIN admin (pasa el tope, queda registrado) ----------
  await page.getByTestId('courtesy-mode-admin').click();
  await page.getByTestId('courtesy-name').fill('Sonidista 2');
  await page.getByTestId('courtesy-name').blur();
  await page.keyboard.type('0000'); // cajero no autoriza
  await expect(page.getByText(/PIN incorrecto/)).toBeVisible();
  await page.keyboard.type('1234');
  await expect(page.getByTestId('flash')).toContainText('#A-0003');
  await expect.poll(async () => (await jobs(page)).find((j) => j.includes('#A-0003')) ?? '').toContain('Autorizo:');
  await expect(page.getByTestId('flash')).toHaveCount(0, { timeout: 5000 });

  // ---------- anular la cortesía de Franco: vuelve su crédito y el stock ----------
  await page.getByTestId('tab-caja').click();
  await page.getByTestId('void-2').click();
  await page.getByTestId('void-reason').fill('Error de carga');
  await page.getByTestId('void-confirm').click();
  await expect(page.getByText('el crédito vuelve a Franco - Caja')).toBeVisible();

  // caja: sin plata, cortesías aparte
  const report = page.getByTestId('shift-report');
  await expect(report).toContainText('Cortesías entregadas');
  await expect(page.getByTestId('courtesy-report')).toContainText('Cortesías entregadas: 3 unidades');
  await expect(report.locator('.stat').filter({ hasText: 'Total vendido' })).toContainText('$0');
  await expect(report.locator('.stat').filter({ hasText: 'Efectivo esperado' })).toContainText('$10.000');
  await expect(page.getByTestId('stock-table')).toContainText('Fernet Branca con Coca');
  await page.screenshot({ path: 'test-results/33-caja-cortesias.png', fullPage: true });

  await page.getByTestId('tab-stock').click();
  await expect(page.getByTestId('left-agua-mineral')).toHaveText('9'); // 10 - 1 (admin); la anulada vuelve

  await page.getByTestId('cloud-pill').click();
  await page.getByTestId('tab-cortesias').click();
  await expect(page.getByTestId('voucher-FRANCO1')).toContainText('0/2', { timeout: 20_000 });
  await expect(page.getByTestId('voucher-MATEO')).toContainText('2/5');
  await expect(page.getByTestId('vouchers-log')).toContainText('Sonidista 2');
  await expect(page.getByTestId('vouchers-log')).toContainText('Devuelto');

  // ---------- panel en vivo ----------
  const panelCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const panel = await panelCtx.newPage();
  await panel.goto('/panel');
  await panel.getByTestId('panel-key').fill(KEY);
  await panel.getByTestId('panel-enter').click();
  await expect(panel.getByTestId('panel-courtesy')).toContainText('Cortesías: 3 / 3', { timeout: 20_000 });
  await panel.screenshot({ path: 'test-results/34-panel-cortesias.png', fullPage: true });

  // ---------- cierre: arqueo intacto, Z con cortesías ----------
  await page.getByTestId('tab-caja').click();
  await page.getByTestId('close-shift').click();
  await page.getByTestId('count-efectivo').fill('10000');
  await page.getByTestId('count-mp').fill('0');
  await page.getByTestId('count-tarjeta').fill('0');
  await page.getByTestId('close-next').click();
  await page.getByTestId('close-confirm').click();
  await expect(page.getByTestId('diff-total')).toHaveText('$0');
  await expect.poll(async () => (await jobs(page)).find((j) => j.includes('CIERRE DE CAJA')) ?? '').toContain('CORTESIAS ($0, NO SUMAN A CAJA)');
  const z = (await jobs(page)).find((j) => j.includes('CIERRE DE CAJA'))!;
  expect(z).toMatch(/Cortesias entregadas:\s+3 u\./);
});
