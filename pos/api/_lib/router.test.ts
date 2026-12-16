import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { route } from './router.js';
import { closeDb, sql } from './db.js';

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
    await sql().unsafe('drop table if exists tt_sales, tt_movements, tt_shifts, tt_devices, tt_kv, tt_qr_orders');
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
