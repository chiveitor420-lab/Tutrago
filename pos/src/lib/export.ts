import { dateTime } from './format';
import type { ShiftSummary } from './report';
import { methodLabel, ticketLabel, type Movement, type Sale, type Shift } from './types';

const csvCell = (v: unknown) => {
  const s = v === undefined || v === null ? '' : String(v);
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
// Excel en es-AR usa ";" como separador
const csv = (rows: unknown[][]) => '\ufeff' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n');

const method = methodLabel;

export function salesCsv(sales: Sale[]): string {
  const rows: unknown[][] = [
    ['ticket', 'fecha', 'cajero', 'medio_pago', 'producto', 'variante', 'cantidad', 'precio_unit', 'subtotal', 'total_ticket', 'anulada', 'motivo_anulacion', 'cortesia_para', 'precio_carta', 'tarifa', 'descuento'],
  ];
  for (const s of sales)
    for (const it of s.items)
      rows.push([
        ticketLabel(s),
        dateTime(s.createdAt),
        s.operator,
        method(s.method),
        it.name,
        it.variantLabel ?? '',
        it.qty,
        it.unitPrice,
        it.qty * it.unitPrice,
        s.total,
        s.voided ? 'SI' : 'NO',
        s.voided?.reason ?? '',
        s.courtesy?.name ?? '',
        it.listPrice ?? '',
        s.method === 'cortesia' ? '' : it.tarifa ?? s.tarifa ?? 'general',
        s.method === 'cortesia' ? '' : (it.discount ?? 0) * it.qty,
      ]);
  return csv(rows);
}

export function summaryCsv(shift: Shift, sum: ShiftSummary, movements: Movement[]): string {
  const rows: unknown[][] = [
    ['seccion', 'concepto', 'cantidad', 'monto'],
    ['turno', `#${shift.number} ${shift.operator}`, '', ''],
    ['turno', 'apertura', dateTime(shift.openedAt), shift.openingCash],
    ['turno', 'cierre', shift.closedAt ? dateTime(shift.closedAt) : '(abierto)', ''],
    ['ventas', 'Efectivo', sum.byMethod.efectivo.count, sum.byMethod.efectivo.amount],
    ['ventas', 'Mercado Pago QR', sum.byMethod.mp.count, sum.byMethod.mp.amount],
    ['ventas', 'Posnet/Tarjeta', sum.byMethod.tarjeta.count, sum.byMethod.tarjeta.amount],
    ['ventas', 'TOTAL', sum.salesCount, sum.totalSales],
    ['ventas', 'tarifa_general', sum.byTarifa.general.units, sum.byTarifa.general.amount],
    ['ventas', 'tarifa_vaso', sum.byTarifa.vaso_voyant.units, sum.byTarifa.vaso_voyant.amount],
    ['ventas', 'descuento_vaso', sum.byTarifa.vaso_voyant.sales, sum.byTarifa.vaso_voyant.discount],
    ['ventas', 'Anuladas', sum.voidedCount, sum.voidedAmount],
    ['cortesias', 'Cortesías entregadas (unidades / valor carta, no suman a caja)', sum.courtesy.units, sum.courtesy.listValue],
    ...movements.map((m) => ['movimiento', `${m.type}: ${m.reason}`, '', m.type === 'egreso' ? -m.amount : m.amount]),
    ['esperado', 'Efectivo', '', sum.expected.efectivo],
    ['esperado', 'Mercado Pago QR', '', sum.expected.mp],
    ['esperado', 'Posnet/Tarjeta', '', sum.expected.tarjeta],
  ];
  if (shift.counted) {
    rows.push(['contado', 'Efectivo', '', shift.counted.efectivo]);
    rows.push(['contado', 'Mercado Pago QR', '', shift.counted.mp]);
    rows.push(['contado', 'Posnet/Tarjeta', '', shift.counted.tarjeta]);
  }
  for (const h of sum.byHour) rows.push(['por_hora', h.label, h.count, h.amount]);
  rows.push(['ventas', 'Ticket promedio', '', sum.avgTicket]);
  for (const p of sum.byProduct) rows.push(['producto', p.variantLabel ? `${p.name} (${p.variantLabel})` : p.name, p.qty, p.amount]);
  for (const p of sum.courtesy.byProduct) rows.push(['cortesia_producto', p.variantLabel ? `${p.name} (${p.variantLabel})` : p.name, p.qty, p.amount]);
  for (const p of sum.courtesy.byPerson) rows.push(['cortesia_persona', p.name, p.units, p.listValue]);
  for (const i of sum.byItem) rows.push(['stock_unidades', i.item, i.qty, '']);
  return csv(rows);
}

export function download(filename: string, content: string | Blob, type = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

export function stamp() {
  const d = new Date();
  const p = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
