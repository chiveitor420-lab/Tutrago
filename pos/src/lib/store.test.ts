import { beforeEach, describe, expect, it } from 'vitest';
import { resetDbHandle } from './db';
import {
  addMovement, cartLineKey, closeShift, courtesyItems, createSale, ensureSeeded, exportAll, importAll, loadDepotStock, loadProducts, loadShiftData, loadStock, loadUsers,
  nextTicketNo, openShift, resolveCart, stockRemaining, voidSale, wipeAll,
} from './store';
import { summarize, diff } from './report';

beforeEach(async () => {
  resetDbHandle();
  await new Promise<void>((res) => {
    const r = indexedDB.deleteDatabase('tutrago-pos');
    r.onsuccess = r.onerror = r.onblocked = () => res();
  });
  resetDbHandle();
  await ensureSeeded();
});

describe('seed', () => {
  it('carga usuarios, carta definitiva Voyant sin Gin y stock inicial', async () => {
    const users = await loadUsers();
    expect(users.map((u) => u.role).sort()).toEqual(['admin', 'cajero']);
    const products = await loadProducts();
    expect(products).toHaveLength(13);
    expect(products.find((p) => p.id === 'gin-tonic')).toBeUndefined();
    expect(products.find((p) => p.id === 'gin-soda')).toBeUndefined();
    expect(products.find((p) => p.id === 'fernet')?.price).toBe(14000);
    expect(products.find((p) => p.id === 'fernet')?.priceVaso).toBe(11000);
    expect(products.find((p) => p.id === 'vermut')?.price).toBe(13000);
    expect(products.find((p) => p.id === 'vermut')?.priceVaso).toBe(10000);
    expect(products.find((p) => p.id === 'last-call')?.price).toBe(11000);
    const st = await loadStock();
    expect(Object.keys(st)).toHaveLength(8);
    expect(st['Fernet Branca con Coca'].count).toBe(1020);
    expect(st['Agua Mineral'].count).toBe(300);
    expect(st['Gin Tonic']).toBeUndefined();
    const depot = await loadDepotStock();
    expect(depot).toHaveLength(17);
    expect(depot.find((d) => d.id === 'gin_blu_700')?.qty).toBe(0);
    await ensureSeeded(); // idempotente
    expect(await loadProducts()).toHaveLength(13);
  });
});

describe('tarifas GENERAL vs CON VASO / STAFF', () => {
  it('resuelve precios por tarifa y mixtas, y valora cortesías a precio GENERAL', async () => {
    const [cajero] = await loadUsers();
    const products = await loadProducts();
    const shift = await openShift(0, cajero, 'Juan');

    const vermutVaso = resolveCart([{ key: cartLineKey('vermut', undefined, 'vaso_voyant'), productId: 'vermut', qty: 1, tarifa: 'vaso_voyant' }], products);
    expect(vermutVaso[0]).toMatchObject({ unitPrice: 10000, tarifa: 'vaso_voyant', discount: 3000 });

    const vermutGral = resolveCart([{ key: cartLineKey('vermut'), productId: 'vermut', qty: 1 }], products);
    expect(vermutGral[0]).toMatchObject({ unitPrice: 13000, tarifa: 'general', discount: 0 });

    const merchEnVaso = resolveCart([{ key: cartLineKey('vaso-merch', undefined, 'vaso_voyant'), productId: 'vaso-merch', qty: 1, tarifa: 'vaso_voyant' }], products);
    expect(merchEnVaso[0]).toMatchObject({ unitPrice: 5000, tarifa: 'general', discount: 0 });

    // comanda mixta: 2 Fernet general (28.000) + 1 Fernet vaso (11.000) = 39.000, desc 3.000
    const mix = resolveCart([
      { key: cartLineKey('fernet'), productId: 'fernet', qty: 2, tarifa: 'general' },
      { key: cartLineKey('fernet', undefined, 'vaso_voyant'), productId: 'fernet', qty: 1, tarifa: 'vaso_voyant' },
    ], products);
    const sMix = await createSale(shift.id, mix, 'efectivo', cajero, 'Juan');
    expect(sMix.total).toBe(39000);
    expect(sMix.tarifa).toBe('mixta');
    expect(sMix.discount).toBe(3000);

    const sVaso = await createSale(shift.id, vermutVaso, 'mp', cajero, 'Juan');
    expect(sVaso.tarifa).toBe('vaso_voyant');
    expect(sVaso.discount).toBe(3000);

    // cortesía desde ítem con tarifa vaso: siempre valorada a precio GENERAL y sin tarifa
    const cItems = courtesyItems(vermutVaso);
    expect(cItems[0].unitPrice).toBe(0);
    expect(cItems[0].listPrice).toBe(13000);
    expect(cItems[0].tarifa).toBeUndefined();
    expect(cItems[0].discount).toBeUndefined();
    const sFree = await createSale(shift.id, vermutVaso, 'cortesia', cajero, 'Juan', { courtesy: { source: 'pos-admin', name: 'DJ' } });
    expect(sFree.tarifa).toBeUndefined();
    expect(sFree.discount).toBeUndefined();
    expect(sFree.items[0].listPrice).toBe(13000);

    const { sales } = await loadShiftData(shift.id);
    const sum = summarize(shift, sales, []);
    expect(sum.byTarifa).toEqual({
      general: { sales: 0, units: 2, amount: 28000 },
      vaso_voyant: { sales: 1, units: 2, amount: 21000, discount: 6000 },
      mixtas: 1,
    });
  });
});

describe('turno completo', () => {
  it('apertura, ventas, anulación, egreso y arqueo', async () => {
    const [admin, cajero] = (await loadUsers()).sort((a) => (a.role === 'admin' ? -1 : 1));
    const products = await loadProducts();
    const shift = await openShift(50000, cajero, 'Juan');
    await expect(openShift(1, cajero, 'x')).rejects.toThrow(/abierta/);

    const items1 = resolveCart([{ key: 'a', productId: 'fernet', qty: 2 }, { key: 'b', productId: 'schneider', qty: 1 }], products);
    const s1 = await createSale(shift.id, items1, 'efectivo', cajero, 'Juan');
    expect(s1.total).toBe(36500);
    const items2 = resolveCart([{ key: 'c', productId: 'promo-tardeo-fernet', qty: 1 }], products);
    const s2 = await createSale(shift.id, items2, 'mp', cajero, 'Juan');
    const s3 = await createSale(shift.id, resolveCart([{ key: 'd', productId: 'last-call', qty: 2 }], products), 'tarjeta', cajero, 'Juan');
    const s4 = await createSale(shift.id, resolveCart([{ key: 'e', productId: 'vodka-speed', qty: 1 }], products), 'efectivo', cajero, 'Juan');
    expect([s1, s2, s3, s4].map((s) => s.ticketNo)).toEqual([1, 2, 3, 4]);

    await expect(voidSale(s4.id, '  ', 'Juan')).rejects.toThrow(/motivo/);
    await voidSale(s4.id, 'Cobrado dos veces', 'Juan');
    await expect(voidSale(s4.id, 'otra', 'Juan')).rejects.toThrow(/anulada/);
    await addMovement(shift.id, 'egreso', 8000, 'Hielo', 'Juan');
    await addMovement(shift.id, 'ingreso', 2000, 'Cambio extra', 'Juan');
    await expect(addMovement(shift.id, 'egreso', 0, 'x', 'Juan')).rejects.toThrow();

    const { sales, movements } = await loadShiftData(shift.id);
    const sum = summarize(shift, sales, movements);
    expect(sum.salesCount).toBe(3);
    expect(sum.voidedCount).toBe(1);
    expect(sum.voidedAmount).toBe(13000);
    expect(sum.byMethod.efectivo.amount).toBe(36500);
    expect(sum.byMethod.mp.amount).toBe(24000);
    expect(sum.byMethod.tarjeta.amount).toBe(22000);
    expect(sum.expected.efectivo).toBe(50000 + 36500 + 2000 - 8000);
    const items = Object.fromEntries(sum.byItem.map((i) => [i.item, i.qty]));
    expect(items).toEqual({ 'Cerveza Schneider': 5, 'Fernet Branca con Coca': 4 });

    const closed = await closeShift(shift.id, { efectivo: 80000, mp: 24000, tarjeta: 22000 }, admin, '');
    expect(diff(closed.counted!, sum.expected)).toEqual({ efectivo: -500, mp: 0, tarjeta: 0 });
    await expect(createSale(shift.id, items1, 'efectivo', cajero, 'Juan')).rejects.toThrow(/caja abierta/);
    await expect(voidSale(s1.id, 'x', 'Juan')).rejects.toThrow(/turno abierto/);

    const sh2 = await openShift(0, cajero, 'Ana');
    const s5 = await createSale(sh2.id, items1, 'efectivo', cajero, 'Ana');
    expect(s5.ticketNo).toBe(5);
    expect(sh2.number).toBe(2);
  });

  it('ventas concurrentes no repiten número de ticket', async () => {
    const [cajero] = await loadUsers();
    const products = await loadProducts();
    const shift = await openShift(0, cajero, 'x');
    const items = resolveCart([{ key: 'a', productId: 'agua', qty: 1 }], products);
    const sales = await Promise.all(Array.from({ length: 25 }, () => createSale(shift.id, items, 'efectivo', cajero, 'x')));
    expect(new Set(sales.map((s) => s.ticketNo)).size).toBe(25);
    expect(await nextTicketNo()).toBe(26);
  });

  it('cortesía: $0 con precio de carta, ticket correlativo, descuenta stock, no toca la caja', async () => {
    const [cajero] = await loadUsers();
    const products = await loadProducts();
    const shift = await openShift(10000, cajero, 'x');
    const items = resolveCart([{ key: 'a', productId: 'heineken', qty: 2 }], products);
    await expect(createSale(shift.id, items, 'cortesia', cajero, 'x')).rejects.toThrow(/a quién/);
    await expect(createSale(shift.id, items, 'efectivo', cajero, 'x', { courtesy: { source: 'pos-admin', name: 'x' } })).rejects.toThrow(/medio de pago/);
    const paid = await createSale(shift.id, items, 'efectivo', cajero, 'x');
    const free = await createSale(shift.id, items, 'cortesia', cajero, 'x', { courtesy: { source: 'pos-admin', name: 'Sonidista', authorizedBy: 'Admin' }, cashGiven: 99999 });
    expect(free.ticketNo).toBe(paid.ticketNo + 1);
    expect(free.total).toBe(0);
    expect(free.cashGiven).toBeUndefined();
    expect(free.items[0]).toMatchObject({ unitPrice: 0, listPrice: 10000, qty: 2 });
    const st = { 'Cerveza Heineken': { count: 10, alert: 2, setAt: new Date(0).toISOString() } };
    const { sales } = await loadShiftData(shift.id);
    expect(stockRemaining(st, sales)['Cerveza Heineken']).toBe(6);
    const sum = summarize(shift, sales, []);
    expect(sum.byMethod.efectivo).toEqual({ count: 1, amount: 20000 });
    expect(sum.expected.efectivo).toBe(30000);
    expect(sum.courtesy).toMatchObject({ units: 2, listValue: 20000 });
    await voidSale(free.id, 'error', 'x');
    const after = await loadShiftData(shift.id);
    expect(stockRemaining(st, after.sales)['Cerveza Heineken']).toBe(8);
    expect(summarize(shift, after.sales, []).courtesy.units).toBe(0);
  });

  it('backup export/import ida y vuelta', async () => {
    const [cajero] = await loadUsers();
    const shift = await openShift(1000, cajero, 'x');
    await createSale(shift.id, resolveCart([{ key: 'a', productId: 'agua', qty: 3 }], await loadProducts()), 'mp', cajero, 'x');
    const dump = await exportAll();
    await wipeAll();
    expect(await loadProducts()).toHaveLength(0);
    await importAll(JSON.parse(JSON.stringify(dump)));
    const { sales } = await loadShiftData(shift.id);
    expect(sales[0].total).toBe(18000);
    expect(await nextTicketNo()).toBe(2);
  });
});
