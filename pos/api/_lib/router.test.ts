import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { route } from './router.js';
import { closeDb, sql } from './db.js';
import { resetVoucherMigration } from './vouchers.js';

const KEY = 'test-key';
const URL_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:tt@localhost:54329/tt';
let dbOk = true;

const call = async (method: string, path: string, body?: unknown, key: string | null = KEY) => {
  const r = await route(
    new Request(`http://x/api/${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(key ? { 'x-tt-key': key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  );
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};

beforeAll(async () => {
  process.env.DATABASE_URL = URL_DB;
  process.env.POS_API_KEY = KEY;
  process.env.MP_MOCK = '1';
  process.env.PANEL_KEY = 'panel-key';
  try {
    await sql().unsafe(
      'drop table if exists tt_sales, tt_movements, tt_shifts, tt_devices, tt_kv, tt_qr_orders, tt_courtesy_config, tt_vouchers, tt_voucher_redemptions, tt_voucher_fails'
    );
    resetVoucherMigration();
  } catch {
    dbOk = false;
  }
});
afterAll(() => closeDb());

const sale = (id: string, ticketNo: number, extra: object = {}) => ({
  id, ticketNo, device: 'A', shiftId: 'sh1', createdAt: new Date().toISOString(), userId: 'u', operator: 'Juli',
  items: [{ productId: 'fernet', name: 'Fernet', unitPrice: 10000, qty: 2, components: [{ item: 'Fernet', qty: 1 }] }],
  total: 20000, method: 'efectivo', printed: true, dirty: 1, ...extra,
});

describe.runIf(() => dbOk)('API', () => {
  it('rechaza sin clave o con clave mala', async () => {
    expect((await call('GET', 'catalog', undefined, null)).status).toBe(401);
    expect((await call('GET', 'catalog', undefined, 'nope')).status).toBe(401);
    expect((await call('GET', 'health', undefined, null)).status).toBe(200);
    expect((await call('GET', 'inexistente')).status).toBe(404);
  });

  it('la clave de panel sólo lee', async () => {
    expect((await call('GET', 'data', undefined, 'panel-key')).status).toBe(200);
    expect((await call('GET', 'catalog', undefined, 'panel-key')).status).toBe(401);
    expect((await call('PUT', 'catalog', { products: [{ id: 'x' }] }, 'panel-key')).status).toBe(401);
    expect((await call('POST', 'sync', { device: { id: 'evil' }, sales: [] }, 'panel-key')).status).toBe(401);
  });

  it('sync es idempotente y refleja anulaciones', async () => {
    const dev = { id: 'dev1', name: 'Caja A', code: 'A' };
    const r1 = await call('POST', 'sync', { device: dev, sales: [sale('s1', 1), sale('s2', 2)], movements: [{ id: 'm1', shiftId: 'sh1', type: 'egreso', amount: 500, reason: 'hielo', at: new Date().toISOString(), by: 'x' }], shifts: [{ id: 'sh1', number: 1, status: 'open', openingCash: 0, device: 'A' }] });
    expect(r1.status).toBe(200);
    await call('POST', 'sync', { device: dev, sales: [sale('s1', 1)] }); // repetido
    await call('POST', 'sync', { device: dev, sales: [sale('s2', 2, { voided: { at: 'x', by: 'y', reason: 'error' } })] });
    const d = await call('GET', 'data');
    expect(d.body.sales).toHaveLength(2);
    expect(d.body.sales.find((s: any) => s.id === 's2').voided.reason).toBe('error');
    expect(d.body.sales[0].dirty).toBeUndefined();
    expect(d.body.movements).toHaveLength(1);
    expect(d.body.devices[0]).toMatchObject({ id: 'dev1', code: 'A' });
    // incremental
    const later = await call('GET', `data?since=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`);
    expect(later.body.sales).toHaveLength(0);
  });

  it('valida datos de sync: un registro roto no frena al resto', async () => {
    expect((await call('POST', 'sync', { sales: [] })).status).toBe(400);
    const r = await call('POST', 'sync', { device: { id: 'd' }, sales: [{ id: 'roto' }, sale('s3', 3)] });
    expect(r.status).toBe(200);
    expect(r.body.rejected).toEqual(['roto']);
    const d = await call('GET', 'data');
    expect(d.body.sales.map((x: any) => x.id)).toContain('s3');
    expect(d.body.sales.map((x: any) => x.id)).not.toContain('roto');
  });

  it('carta: la versión la asigna el servidor y gana la última publicada', async () => {
    const p = (price: number) => [{ id: 'fernet', name: 'Fernet', price, available: true, category: 'tragos', sort: 0, variants: [] },
      { id: 'promo', name: 'Promo', price: 15000, available: true, category: 'promos', sort: 1, variants: [{ label: '2 A', components: [] }, { label: '1 A + 1 B', components: [] }] },
      { id: 'agotado', name: 'Heineken', price: 8000, available: false, category: 'cervezas', sort: 2, variants: [] }];
    const v1 = (await call('PUT', 'catalog', { products: p(1), event: { eventName: 'Voyant' } })).body.version;
    const v2 = (await call('PUT', 'catalog', { version: 1, products: p(10000), event: { eventName: 'Voyant' } })).body.version;
    expect(v2).toBeGreaterThan(v1);
    const cat = (await call('GET', 'catalog')).body;
    expect(cat.products[0].price).toBe(10000);
    expect(cat.version).toBe(v2);
    expect((await call('PUT', 'catalog', { products: [] })).status).toBe(400);
    const menu = await call('GET', 'public/menu', undefined, null);
    expect(menu.body.products.map((x: any) => x.id)).toEqual(['fernet', 'promo']);
    expect(menu.body.event.eventName).toBe('Voyant');
  });

  it('pedido QR: precio del servidor, código, tomar una sola vez', async () => {
    const bad = await call('POST', 'public/order', { items: [{ productId: 'agotado', qty: 1 }] }, null);
    expect(bad.status).toBe(409);
    expect((await call('POST', 'public/order', { items: [{ productId: 'promo', qty: 1 }] }, null)).status).toBe(400); // falta opción
    const o = await call('POST', 'public/order', { items: [{ productId: 'fernet', qty: 2, unitPrice: 1 }, { productId: 'promo', qty: 1, variantLabel: '2 A' }] }, null);
    expect(o.status).toBe(200);
    expect(o.body.total).toBe(35000);
    expect(o.body.code).toMatch(/^[A-Z]\d{2}$/);
    const list = await call('GET', 'orders');
    expect(list.body.orders.map((x: any) => x.id)).toContain(o.body.id);
    // la caja A lo reserva: la B no puede
    expect((await call('POST', 'orders/claim', { id: o.body.id, device: 'A' })).status).toBe(200);
    expect((await call('POST', 'orders/claim', { id: o.body.id, device: 'B' })).status).toBe(409);
    expect((await call('GET', 'orders')).body.orders.map((x: any) => x.id)).not.toContain(o.body.id);
    expect((await call('GET', `public/order?id=${o.body.id}`, undefined, null)).body.status).toBe('pending');
    // la A lo suelta sin cobrar: vuelve a la lista
    await call('POST', 'orders/release', { id: o.body.id });
    expect((await call('GET', 'orders')).body.orders.map((x: any) => x.id)).toContain(o.body.id);
    expect((await call('POST', 'orders/take', { id: o.body.id, ticket: 'A-0003' })).status).toBe(200);
    expect((await call('POST', 'orders/take', { id: o.body.id })).body.already).toBe(true); // reintento idempotente
    expect((await call('GET', `public/order?id=${o.body.id}`, undefined, null)).body.status).toBe('taken');
    expect((await call('GET', 'orders')).body.orders.map((x: any) => x.id)).not.toContain(o.body.id);
  });

  it('pedido QR: límite por IP y códigos únicos', async () => {
    const mk = (ip: string) =>
      route(new Request('http://x/api/public/order', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ items: [{ productId: 'fernet', qty: 1 }] }) }));
    const codes: string[] = [];
    for (let i = 0; i < 6; i++) codes.push((await (await mk('9.9.9.9')).json()).code);
    expect((await mk('9.9.9.9')).status).toBe(429);
    expect((await mk('8.8.8.8')).status).toBe(200);
    expect(new Set(codes).size).toBe(6);
  });

  it('reset de la nube borra ventas y deja la carta', async () => {
    expect((await call('POST', 'admin/reset', {})).status).toBe(400);
    expect((await call('POST', 'admin/reset', { confirm: 'BORRAR' })).status).toBe(200);
    expect((await call('GET', 'data')).body.sales).toHaveLength(0);
    expect((await call('GET', 'catalog')).body.products.length).toBeGreaterThan(0);
  });

  it('Mercado Pago (simulado): crear, pendiente, aprobado', async () => {
    const c = await call('POST', 'mp/create', { ref: 'ref123', amount: 15000 });
    expect(c.body.url).toContain('mercadopago');
    expect((await call('GET', 'mp/status?ref=ref123')).body.status).toBe('pending');
    await call('POST', 'mp/mock-pay?ref=ref123');
    const st = await call('GET', 'mp/status?ref=ref123');
    expect(st.body).toMatchObject({ status: 'approved', amount: 15000 });
    expect((await call('POST', 'mp/create', { ref: 'x', amount: 0 })).status).toBe(400);
  });
});

// ------------------------------------------------------------------
// Consumiciones / cortesías
// ------------------------------------------------------------------
describe.runIf(() => dbOk)('API cortesías', () => {
  const comp = (item: string, qty = 1) => [{ label: '', components: [{ item, qty }] }];
  const CATALOG = [
    { id: 'fernet', name: 'Fernet', price: 10000, available: true, category: 'tragos', sort: 0, variants: [] },
    { id: 'heineken', name: 'Cerveza Heineken', price: 8000, available: true, category: 'cervezas', sort: 1, variants: [] },
    { id: 'agua', name: 'Agua', price: 4500, available: true, category: 'sinalcohol', sort: 2, variants: [] },
    { id: 'agotada', name: 'Coca', price: 5000, available: false, category: 'sinalcohol', sort: 3, variants: [] },
    { id: 'promo2', name: 'Promo 2x Schneider', price: 11000, available: true, category: 'promos', sort: 4, variants: comp('Cerveza Schneider', 2) },
  ];
  const order = (code: string, items: any[], ip = '1.1.1.1') =>
    route(new Request('http://x/api/public/order', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ code, items }) })).then(
      async (r) => ({ status: r.status, body: (await r.json()) as any })
    );
  const one = (productId = 'fernet') => [{ productId, qty: 1 }];
  const mk = async (items: any[]) => (await call('POST', 'vouchers', { items })).body.created as any[];
  const voucher = async (id: string) => (await call('GET', 'vouchers')).body.vouchers.find((v: any) => v.id === id);

  beforeAll(async () => {
    await call('POST', 'admin/reset', { confirm: 'BORRAR' });
    await call('PUT', 'catalog', { products: CATALOG, event: { eventName: 'Voyant' } });
  });

  it('alta de códigos: manual (sin importar mayúsculas), automático con sufijo y duplicados', async () => {
    const [m, a] = await mk([{ name: 'Mateo - DJ 02hs', quota: 2, code: 'mateo' }, { name: 'Franco', quota: 1 }]);
    expect(m.code).toBe('MATEO');
    expect(a.code).toMatch(/^FRANCO-[A-Z0-9]{2}$/);
    expect((await call('POST', 'vouchers', { items: [{ name: 'Otro', code: 'Mateo' }] })).status).toBe(409);
    expect((await call('POST', 'vouchers', { items: [{ name: 'x', code: 'a b' }] })).status).toBe(400);
    const pub = await call('GET', 'public/voucher?c=mAtEo', undefined, null);
    expect(pub.status).toBe(200);
    expect(pub.body).toMatchObject({ name: 'Mateo - DJ 02hs', quota: 2, remaining: 2, enabled: true, globalRemaining: null });
    // sólo carta individual disponible: ni promo ni agotada
    expect(pub.body.productIds.sort()).toEqual(['agua', 'fernet', 'heineken']);
    expect((await call('GET', 'public/voucher?c=NOEXISTE', undefined, null)).status).toBe(404);
    // los endpoints de gestión piden clave
    expect((await call('GET', 'vouchers', undefined, null)).status).toBe(401);
    expect((await call('POST', 'vouchers', { items: [{ name: 'x' }] }, 'panel-key')).status).toBe(401);
  });

  it('tope global 3 con cupo 5: la 4ª queda bloqueada; cancelar devuelve el crédito', async () => {
    const [v] = await mk([{ name: 'Tope', quota: 5, code: 'TOPE5' }]);
    const base = (await call('GET', 'vouchers')).body.stats.used;
    expect((await call('PUT', 'vouchers/config', { globalMax: base + 3 })).status).toBe(200);
    const ok: any[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await order('tope5', one());
      expect(r.status).toBe(200);
      ok.push(r.body);
    }
    expect(ok[0]).toMatchObject({ total: 0, courtesy: { name: 'Tope', quota: 5, remaining: 4 } });
    expect(ok[2].courtesy.remaining).toBe(2);
    const fourth = await order('TOPE5', one());
    expect(fourth.status).toBe(409);
    expect(fourth.body.error).toMatch(/límite de consumiciones del evento/);
    expect((await call('GET', 'public/voucher?c=TOPE5', undefined, null)).body.globalRemaining).toBe(0);
    // la barra lo ve como cortesía y lo cancela: vuelve el crédito al código y al tope
    const listed = (await call('GET', 'orders')).body.orders.find((o: any) => o.id === ok[0].id);
    expect(listed).toMatchObject({ total: 0, courtesy: { name: 'Tope', code: 'TOPE5' } });
    await call('POST', 'orders/cancel', { id: ok[0].id });
    await call('POST', 'orders/cancel', { id: ok[0].id }); // repetir no devuelve dos veces
    expect((await voucher(v.id)).used).toBe(2);
    expect((await call('GET', `public/order?id=${ok[0].id}`, undefined, null)).body.status).toBe('cancelled');
    expect((await order('TOPE5', one())).status).toBe(200);
    expect((await order('TOPE5', one())).status).toBe(409);
    await call('PUT', 'vouchers/config', { globalMax: null });
  });

  it('dos celulares a la vez con el mismo código: nunca se pasa del cupo', async () => {
    const [v] = await mk([{ name: 'Concurrente', quota: 5, code: 'CONC' }]);
    const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => order('CONC', one('agua'), `2.2.2.${i}`)));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(5);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(7);
    expect((await voucher(v.id)).used).toBe(5);
    expect((await call('GET', 'public/voucher?c=CONC', undefined, null)).body.remaining).toBe(0);
    const again = await order('CONC', one('agua'));
    expect(again.body.error).toMatch(/agotadas/);
  });

  it('un pedido de 2 con 1 de saldo se rechaza entero', async () => {
    await mk([{ name: 'Uno', quota: 1, code: 'UNO1' }]);
    const r = await order('UNO1', [{ productId: 'fernet', qty: 2 }]);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/queda 1/);
    expect((await order('UNO1', one())).status).toBe(200);
  });

  it('respeta qué puede pedir, promos, agotados y stock de las cajas', async () => {
    await mk([{ name: 'Sin alcohol', quota: 10, code: 'SINALC', allowedCategories: ['sinalcohol'] }]);
    expect((await order('SINALC', one('fernet'))).body.error).toMatch(/no está incluido/);
    expect((await order('SINALC', one('agotada'))).status).toBe(409);
    expect((await order('SINALC', one('agua'))).status).toBe(200);
    await mk([{ name: 'Promo no', quota: 10, code: 'PROMONO' }]);
    expect((await order('PROMONO', one('promo2'))).body.error).toMatch(/no está incluido/);
    // una caja informa que no quedan Heineken
    await call('POST', 'sync', { device: { id: 'barra1', code: 'A', stock: { 'Cerveza Heineken': 0, Fernet: 30 } } });
    const sinStock = await order('PROMONO', one('heineken'));
    expect(sinStock.status).toBe(409);
    expect(sinStock.body.error).toMatch(/stock/);
    expect((await call('GET', 'public/voucher?c=PROMONO', undefined, null)).body.productIds).not.toContain('heineken');
    // otra caja todavía tiene: se puede
    await call('POST', 'sync', { device: { id: 'barra2', code: 'B', stock: { 'Cerveza Heineken': 3 } } });
    expect((await order('PROMONO', one('heineken'))).status).toBe(200);
  });

  it('pausado (persona o evento) no canjea', async () => {
    const [v] = await mk([{ name: 'Pausa', quota: 3, code: 'PAUSA' }]);
    await call('POST', 'vouchers/update', { id: v.id, active: false });
    expect((await order('PAUSA', one())).body.error).toMatch(/pausado/);
    await call('POST', 'vouchers/update', { id: v.id, active: true });
    await call('PUT', 'vouchers/config', { enabled: false });
    expect((await order('PAUSA', one())).body.error).toMatch(/pausadas/);
    await call('PUT', 'vouchers/config', { enabled: true });
    expect((await order('PAUSA', one())).status).toBe(200);
  });

  it('+1 / -1: el cupo nunca baja de lo usado; sólo se borran códigos sin uso', async () => {
    const [v] = await mk([{ name: 'Ajuste', quota: 1, code: 'AJUSTE' }]);
    expect((await call('POST', 'vouchers/update', { id: v.id, quotaDelta: 1 })).body.voucher.quota).toBe(2);
    await order('AJUSTE', [{ productId: 'agua', qty: 2 }]);
    expect((await call('POST', 'vouchers/update', { id: v.id, quotaDelta: -1 })).status).toBe(409);
    expect((await call('POST', 'vouchers/delete', { id: v.id })).status).toBe(409);
    const [w] = await mk([{ name: 'Borrar', quota: 1 }]);
    expect((await call('POST', 'vouchers/delete', { id: w.id })).status).toBe(200);
  });

  it('entrega en barra, anulación por sync devuelve el crédito una sola vez', async () => {
    const [v] = await mk([{ name: 'DJ', quota: 2, code: 'DJ02' }]);
    const o = (await order('DJ02', one())).body;
    const listed = (await call('GET', 'orders')).body.orders.find((x: any) => x.id === o.id);
    await call('POST', 'orders/claim', { id: o.id, device: 'A' });
    expect((await call('POST', 'orders/take', { id: o.id, ticket: 'A-0010' })).status).toBe(200);
    expect((await call('GET', `public/order?id=${o.id}`, undefined, null)).body).toMatchObject({ status: 'taken', total: 0, courtesy: { name: 'DJ', remaining: 1 } });
    const csale = (extra: object = {}) =>
      sale('cs1', 10, {
        method: 'cortesia', total: 0,
        items: [{ productId: 'fernet', name: 'Fernet', unitPrice: 0, listPrice: 10000, qty: 1, components: [{ item: 'Fernet', qty: 1 }] }],
        courtesy: { source: 'pedir', name: 'DJ', redemptionId: listed.courtesy.redemptionId }, ...extra,
      });
    await call('POST', 'sync', { device: { id: 'dev1', code: 'A' }, sales: [csale()] });
    let log = (await call('GET', 'vouchers/log')).body.log.find((r: any) => r.id === listed.courtesy.redemptionId);
    expect(log).toMatchObject({ status: 'delivered', units: 1, listValue: 10000, name: 'DJ', orderCode: o.code });
    expect((await voucher(v.id)).used).toBe(1);
    const voided = csale({ voided: { at: 'x', by: 'y', reason: 'error' } });
    await call('POST', 'sync', { device: { id: 'dev1', code: 'A' }, sales: [voided] });
    await call('POST', 'sync', { device: { id: 'dev1', code: 'A' }, sales: [{ ...voided, printed: false }] });
    expect((await voucher(v.id)).used).toBe(0);
    log = (await call('GET', 'vouchers/log')).body.log.find((r: any) => r.id === listed.courtesy.redemptionId);
    expect(log.status).toBe('refunded');
    // una cortesía con plata se rechaza
    const r = await call('POST', 'sync', { device: { id: 'dev1' }, sales: [sale('cs-mal', 11, { method: 'cortesia', total: 500 })] });
    expect(r.body.rejected).toEqual(['cs-mal']);
  });

  it('mostrador: canje con código idempotente, devolución, y cortesía con PIN admin suma al contador', async () => {
    const [v] = await mk([{ name: 'Staff', quota: 3, code: 'STAFF1' }]);
    const before = (await call('GET', 'vouchers')).body.stats;
    const r1 = await call('POST', 'vouchers/redeem', { id: 'red-1', code: 'staff1', items: one() });
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ units: 1, listValue: 10000, voucher: { name: 'Staff', quota: 3, used: 1 } });
    const r2 = await call('POST', 'vouchers/redeem', { id: 'red-1', code: 'staff1', items: one() }); // reintento
    expect(r2.body.already).toBe(true);
    expect((await voucher(v.id)).used).toBe(1);
    expect((await call('POST', 'vouchers/refund', { id: 'red-1' })).body.refunded).toBe(true);
    expect((await call('POST', 'vouchers/refund', { id: 'red-1' })).body.refunded).toBe(false);
    expect((await voucher(v.id)).used).toBe(0);
    expect((await call('POST', 'vouchers/redeem', { id: 'red-1', code: 'staff1', items: one() })).status).toBe(409);
    // PIN admin (sin código, cargada offline): llega por sync
    const adminSale = sale('adm1', 20, {
      method: 'cortesia', total: 0,
      items: [{ productId: 'agua', name: 'Agua', unitPrice: 0, listPrice: 4500, qty: 2, components: [{ item: 'Agua', qty: 1 }] }],
      courtesy: { source: 'pos-admin', name: 'Sonidista', authorizedBy: 'Admin' },
    });
    await call('POST', 'sync', { device: { id: 'dev1', code: 'A' }, sales: [adminSale] });
    await call('POST', 'sync', { device: { id: 'dev1', code: 'A' }, sales: [adminSale] });
    const d = (await call('GET', 'data', undefined, 'panel-key')).body.courtesy;
    expect(d.used).toBe(before.used + 2);
    expect(d.listValue).toBe(before.listValue + 9000);
    await call('POST', 'sync', { device: { id: 'dev1', code: 'A' }, sales: [{ ...adminSale, voided: { at: 'x', by: 'y', reason: 'z' } }] });
    expect((await call('GET', 'data')).body.courtesy.used).toBe(before.used);
  });

  it('reset de la nube deja los códigos con el cupo entero', async () => {
    await call('POST', 'admin/reset', { confirm: 'BORRAR' });
    const g = (await call('GET', 'vouchers')).body;
    expect(g.stats.used).toBe(0);
    expect(g.vouchers.every((v: any) => v.used === 0)).toBe(true);
    expect(g.vouchers.length).toBeGreaterThan(5);
  });

  it('BAR1 solo permite coca, piso de agua < 200 bloquea cortesías y public/menu incluye hours', async () => {
    await call('PUT', 'catalog', {
      products: [
        { id: 'fernet', name: 'Fernet', category: 'tragos', price: 14000, available: true, sort: 0, variants: [] },
        { id: 'coca', name: 'Coca-Cola', category: 'sinalcohol', price: 6500, available: true, sort: 1, variants: [] },
        { id: 'agua', name: 'Agua Mineral', category: 'sinalcohol', price: 6000, available: true, sort: 2, variants: [] },
        { id: 'promo-tardeo', name: 'Tardeo', category: 'promos', price: 22000, hours: '18:00-21:00', available: true, sort: 3, variants: [] },
      ],
    });
    const menu = (await call('GET', 'public/menu', undefined, null)).body;
    expect(menu.products.find((p: any) => p.id === 'promo-tardeo').hours).toBe('18:00-21:00');
    await mk([{ name: 'Bartender 1', quota: 3, code: 'BAR1', allowedCategories: [], allowedProductIds: ['coca'], allowPromos: false }]);
    expect((await order('BAR1', one('fernet'))).status).toBe(409);
    expect((await order('BAR1', one('agua'))).status).toBe(409);
    expect((await order('BAR1', one('coca'))).status).toBe(200);
    await mk([{ name: 'General', quota: 5, code: 'GEN1' }]);
    await call('POST', 'sync', { device: { id: 'barra-agua', code: 'A', stock: { 'Agua Mineral': 199 } } });
    expect((await order('GEN1', one('agua'))).status).toBe(409);
    await call('POST', 'sync', { device: { id: 'barra-agua', code: 'A', stock: { 'Agua Mineral': 250 } } });
    expect((await order('GEN1', one('agua'))).status).toBe(200);
  });
});
