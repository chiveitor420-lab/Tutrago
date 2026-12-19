import { describe, expect, it } from 'vitest';
import { COURTESY_TOTAL, inHours, VOYANT_DEPOT_INVENTORY, VOYANT_PRODUCTS, VOYANT_STOCK, VOYANT_VOUCHERS } from './voyant';

describe('voyant catalog', () => {
  it('tiene 13 productos exactos sin Gin y excluye combos eliminados', () => {
    expect(VOYANT_PRODUCTS).toHaveLength(13);
    expect(VOYANT_PRODUCTS.find((p) => p.id === 'combo-madrugada')).toBeUndefined();
    expect(VOYANT_PRODUCTS.find((p) => p.id === 'promo-tardeo-fernet-vodka')).toBeUndefined();
    expect(VOYANT_PRODUCTS.find((p) => p.id === 'gin-tonic')).toBeUndefined();
    expect(VOYANT_PRODUCTS.find((p) => p.id === 'gin-soda')).toBeUndefined();
    expect(VOYANT_PRODUCTS.find((p) => p.id === 'promo-tardeo-fernet-gin')).toBeUndefined();
    expect(VOYANT_PRODUCTS.find((p) => p.id === 'promo-tardeo-fernet')).toMatchObject({ price: 24000, priceVaso: 18000, hours: '18:00-21:00' });
    expect(VOYANT_PRODUCTS.find((p) => p.id === 'vermut')).toMatchObject({ price: 13000, priceVaso: 10000 });
    expect(VOYANT_PRODUCTS.find((p) => p.id === 'last-call')?.available).toBe(false);
    expect(VOYANT_PRODUCTS.find((p) => p.id === 'vaso-merch')?.available).toBe(false);
  });

  it('incluye stock oficial de 8 bebidas activas sin Gin e inventario de depósito', () => {
    expect(Object.keys(VOYANT_STOCK)).toHaveLength(8);
    expect(VOYANT_STOCK['Gin Tonic']).toBeUndefined();
    expect(VOYANT_STOCK['Gin Soda']).toBeUndefined();
    expect(VOYANT_STOCK['Fernet Branca con Coca'].count).toBe(1020);
    expect(VOYANT_STOCK['Coca-Cola'].count).toBe(379);
    expect(VOYANT_STOCK['Agua Mineral'].count).toBe(300);
    expect(VOYANT_DEPOT_INVENTORY).toHaveLength(17);
    expect(VOYANT_DEPOT_INVENTORY.find((d) => d.id === 'gin_blu_700')?.qty).toBe(0);
  });

  it('respeta los descuentos oficiales por categoría', () => {
    const byId = (id: string) => VOYANT_PRODUCTS.find((p) => p.id === id)!;
    for (const id of ['fernet', 'vermut', 'vodka-speed', 'vodka-pomelo']) {
      expect(byId(id).price - byId(id).priceVaso!).toBe(3000);
    }
    for (const id of ['heineken', 'schneider', 'coca']) {
      expect(byId(id).price - byId(id).priceVaso!).toBe(1500);
    }
    expect(byId('agua').price - byId('agua').priceVaso!).toBe(1000);
    expect(byId('vaso-merch').priceVaso).toBeUndefined();
  });

  it('evalúa franjas horarias con fin exclusivo y cruce de medianoche', () => {
    const at = (h: number, m: number) => new Date(2026, 11, 19, h, m, 0);
    expect(inHours('18:00-21:00', at(18, 0))).toBe(true);
    expect(inHours('18:00-21:00', at(20, 59))).toBe(true);
    expect(inHours('18:00-21:00', at(21, 0))).toBe(false);
    expect(inHours('18:00-21:00', at(17, 59))).toBe(false);
    expect(inHours('22:00-02:00', at(23, 30))).toBe(true);
    expect(inHours('22:00-02:00', at(1, 59))).toBe(true);
    expect(inHours('22:00-02:00', at(2, 0))).toBe(false);
    expect(inHours('22:00-02:00', at(12, 0))).toBe(false);
    expect(inHours(undefined, at(12, 0))).toBe(true);
  });
});

describe('voyant vouchers', () => {
  it('carga 37 códigos únicos que suman exactamente 160', () => {
    expect(VOYANT_VOUCHERS).toHaveLength(37);
    expect(new Set(VOYANT_VOUCHERS.map((v) => v.code)).size).toBe(37);
    expect(VOYANT_VOUCHERS.reduce((a, v) => a + v.quota, 0)).toBe(COURTESY_TOTAL);
    expect(COURTESY_TOTAL).toBe(160);
  });

  it('aplica las restricciones de staff, VIP y promos', () => {
    expect(VOYANT_VOUCHERS.every((v) => v.allowPromos === false)).toBe(true);
    for (const code of ['BAR1', 'BAR2', 'CAJA1', 'PUERTA']) {
      const v = VOYANT_VOUCHERS.find((x) => x.code === code)!;
      expect(v.allowedCategories).toEqual([]);
      expect(v.allowedProductIds).toEqual(['coca']);
      expect(v.active).toBe(true);
    }
    const vips = VOYANT_VOUCHERS.filter((v) => v.code.startsWith('VIP'));
    expect(vips).toHaveLength(12);
    for (const v of vips) {
      expect(v.active).toBe(false);
      expect(v.allowedCategories).not.toContain('sinalcohol');
      expect(v.allowedProductIds).not.toContain('agua');
      expect(v.allowedProductIds).toContain('coca');
      expect(v.note).toMatch(/RESERVA/);
    }
  });
});
