import { describe, expect, it } from 'vitest';
import { ascii, receiptToText, saleReceipt, testReceipt, twoCol, wrap, zReceipt } from './receipt';
import { toEscPos } from './escpos';
import { DEFAULT_SETTINGS, type Sale, type Shift } from './types';
import { summarize } from './report';

const S = DEFAULT_SETTINGS;

const sale: Sale = {
  id: 's1',
  ticketNo: 42,
  shiftId: 'sh',
  createdAt: '2026-12-19T23:15:00.000Z',
  userId: 'cajero',
  operator: 'Cajero Barra',
  method: 'mp',
  printed: false,
  total: 47000,
  items: [
    { productId: 'fernet', name: 'Fernet Branca con Coca', unitPrice: 10000, qty: 2, components: [{ item: 'Fernet Branca con Coca', qty: 1 }] },
    {
      productId: 'promo',
      name: 'Promo Tardeo: 2x Fernet o Vodka Pomelo',
      unitPrice: 15000,
      qty: 1,
      variantLabel: '1 Fernet + 1 Vodka Pomelo',
      components: [
        { item: 'Fernet Branca con Coca', qty: 1 },
        { item: 'Vodka Skyy + Pomelo', qty: 1 },
      ],
    },
    { productId: 'gin', name: 'Gin Tonic', unitPrice: 12000, qty: 1, components: [{ item: 'Gin Tonic', qty: 1 }] },
  ],
};

function widthOk(r: ReturnType<typeof saleReceipt>) {
  for (const l of r.lines) {
    if (l.kind !== 'text') continue;
    const max = Math.floor(r.columns / (l.w ?? 1));
    expect(l.text.length, `línea "${l.text}" excede ${max}`).toBeLessThanOrEqual(max);
    expect(/^[\x20-\x7e]*$/.test(l.text), `no ASCII: ${l.text}`).toBe(true);
  }
}

describe('maquetado 58mm', () => {
  it('ascii quita acentos y ñ', () => {
    expect(ascii('Añejo – Limón ¡Sí!')).toBe('Anejo - Limon Si!');
  });

  it('wrap respeta ancho y parte palabras largas', () => {
    for (const l of wrap('Supercalifragilisticoespialidoso con hielo y limón', 10)) expect(l.length).toBeLessThanOrEqual(10);
  });

  it('twoCol alinea el precio al borde derecho', () => {
    const lines = twoCol('2x Fernet Branca con Coca', '$20.000', 32, 3);
    expect(lines.every((l) => l.length <= 32)).toBe(true);
    expect(lines[lines.length - 1].endsWith('$20.000')).toBe(true);
    expect(lines[lines.length - 1].length).toBe(32);
  });

  it('nombres largos se parten con sangría sin pisar el precio', () => {
    const lines = twoCol('1x Promo Tardeo: 2x Fernet o Vodka Pomelo', '$15.000', 32, 3);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[1].startsWith('   ')).toBe(true);
    expect(lines.at(-1)!.endsWith('$15.000')).toBe(true);
    expect(lines.every((l) => l.length <= 32)).toBe(true);
  });

  it('valor más largo que media línea no rompe el ancho', () => {
    const lines = twoCol('Conexion:', 'Serie / Bluetooth clasico (Web Serial)', 32);
    expect(lines.every((l) => l.length <= 32)).toBe(true);
    expect(lines[0]).toBe('Conexion:');
  });

  it('ticket de venta: todo entra en 32 columnas, número grande, pago y fecha', () => {
    const r = saleReceipt(sale, S);
    widthOk(r);
    const big = r.lines.find((l) => l.kind === 'text' && l.text === '#0042');
    expect(big).toMatchObject({ w: 3, h: 3, bold: true });
    const txt = receiptToText(r);
    expect(txt).toContain('MERCADO PAGO QR');
    expect(txt).toContain('$47.000');
    expect(txt).toContain('> 1 Fernet + 1 Vodka Pomelo');
    expect(txt).toMatch(/\d{2}\/\d{2}\/2026 \d{2}:\d{2}:\d{2}/);
    console.log('\n' + txt);
  });

  it('ticket de prueba y Z también entran en 32 y en 48 columnas', () => {
    for (const cols of [32, 48]) {
      const s = { ...S, columns: cols };
      widthOk(testReceipt(s, 'Serie / Bluetooth clasico (Web Serial)'));
      const shift: Shift = { id: 'sh', number: 1, openedAt: sale.createdAt, openedBy: 'x', operator: 'Cajero Barra', openingCash: 50000, status: 'closed', closedAt: sale.createdAt, counted: { efectivo: 50000, mp: 47000, tarjeta: 0 } };
      const sum = summarize(shift, [sale], [{ id: 'm', shiftId: 'sh', type: 'egreso', amount: 8000, reason: 'Pago de hielo (bolsas 10kg)', at: sale.createdAt, by: 'x' }]);
      const z = zReceipt(shift, sum, [], s);
      widthOk(z);
      if (cols === 32) console.log('\n' + receiptToText(z));
    }
  });
});

describe('ESC/POS', () => {
  it('genera init, tamaño grande, avance de papel y sin corte por defecto', () => {
    const bytes = Array.from(toEscPos(saleReceipt(sale, S)));
    expect(bytes.slice(0, 2)).toEqual([0x1b, 0x40]);
    // GS ! 0x22 (3x3) para el número de ticket
    const i = bytes.findIndex((b, k) => b === 0x1d && bytes[k + 1] === 0x21 && bytes[k + 2] === 0x22);
    expect(i).toBeGreaterThan(0);
    // feed final ESC d 4
    expect(bytes.slice(-3)).toEqual([0x1b, 0x64, 4]);
    // sin GS V (corte)
    expect(bytes.some((b, k) => b === 0x1d && bytes[k + 1] === 0x56)).toBe(false);
    expect(bytes.every((b) => b <= 0xff)).toBe(true);
  });

  it('agrega corte si está habilitado', () => {
    const bytes = Array.from(toEscPos(saleReceipt(sale, { ...S, cut: true })));
    expect(bytes.slice(-4)).toEqual([0x1d, 0x56, 0x42, 0x00]);
  });
});
