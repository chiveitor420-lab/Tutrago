/**
 * Modelo de ticket independiente de la impresora. Se arma una lista de líneas ya
 * maquetadas a N columnas (32 para 58 mm) y después se convierte a bytes ESC/POS
 * o a HTML para el fallback de impresión del navegador. Así lo que sale por
 * ESC/POS y lo que sale por el fallback es exactamente igual.
 */
import { dateTime, money, signedMoney } from './format';
import { diff, type ShiftSummary } from './report';
import { methodLabel, ticketLabel, type Movement, type Sale, type Settings, type Shift } from './types';

export type Align = 'left' | 'center' | 'right';

export type RLine =
  | { kind: 'text'; text: string; align?: Align; bold?: boolean; w?: number; h?: number }
  | { kind: 'feed'; n: number };

export interface Receipt {
  columns: number;
  lines: RLine[];
  feed: number;
  cut: boolean;
}

/** Las térmicas baratas no traen bien los acentos: pasamos todo a ASCII. */
export function ascii(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ñ/g, 'n')
    .replace(/Ñ/g, 'N')
    .replace(/[¡¿]/g, '')
    .replace(/[“”«»]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7e]/g, '?');
}

/** Corta texto en renglones de `width` respetando palabras (parte palabras muy largas). */
export function wrap(text: string, width: number): string[] {
  const clean = ascii(text);
  const lead = (clean.match(/^ */)?.[0] ?? '').slice(0, Math.max(0, width - 4));
  const words = clean.split(/\s+/).filter(Boolean);
  if (lead && words.length) words[0] = lead + words[0];
  const lines: string[] = [];
  let cur = '';
  for (let w of words) {
    while (w.length > width) {
      if (cur) {
        lines.push(cur);
        cur = '';
      }
      lines.push(w.slice(0, width));
      w = w.slice(width);
    }
    if (!w) continue;
    if (!cur) cur = w;
    else if (cur.length + 1 + w.length <= width) cur += ' ' + w;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur || !lines.length) lines.push(cur);
  return lines;
}

/**
 * Texto a la izquierda + valor alineado a la derecha, sin desalinear columnas.
 * Si no entra, el texto se parte y el valor va en el último renglón (o en uno propio).
 * `indent` = sangría de los renglones de continuación.
 */
export function twoCol(left: string, right: string, width: number, indent = 0): string[] {
  right = ascii(right);
  if (right.length > width - 10) {
    // valor muy largo: etiqueta en su renglón y el valor abajo, alineado a la derecha
    const out = wrap(left, width);
    for (const l of wrap(right, width)) out.push(' '.repeat(width - l.length) + l);
    return out;
  }
  const avail = width - right.length - 1;
  const first = wrap(left, Math.max(8, avail));
  const out: string[] = [];
  // re-envolver las continuaciones con sangría
  const head = first[0];
  const rest = first.slice(1).join(' ');
  out.push(head);
  if (rest) {
    for (const l of wrap(rest, Math.max(8, avail - indent))) out.push(' '.repeat(indent) + l);
  }
  const last = out[out.length - 1];
  if (last.length + 1 + right.length <= width) {
    out[out.length - 1] = last + ' '.repeat(width - last.length - right.length) + right;
  } else {
    out.push(' '.repeat(Math.max(0, width - right.length)) + right);
  }
  return out;
}

class Builder {
  lines: RLine[] = [];
  constructor(public cols: number) {}
  text(text: string, opts: { align?: Align; bold?: boolean; w?: number; h?: number } = {}) {
    const w = opts.w ?? 1;
    for (const l of wrap(text, Math.floor(this.cols / w))) this.lines.push({ kind: 'text', text: l, ...opts });
    return this;
  }
  raw(text: string, opts: { align?: Align; bold?: boolean; w?: number; h?: number } = {}) {
    this.lines.push({ kind: 'text', text: ascii(text).slice(0, Math.floor(this.cols / (opts.w ?? 1))), ...opts });
    return this;
  }
  pair(left: string, right: string, opts: { bold?: boolean; h?: number; indent?: number } = {}) {
    for (const l of twoCol(left, right, this.cols, opts.indent ?? 0)) this.lines.push({ kind: 'text', text: l, bold: opts.bold, h: opts.h });
    return this;
  }
  rule(ch = '-') {
    this.lines.push({ kind: 'text', text: ch.repeat(this.cols) });
    return this;
  }
  blank() {
    this.lines.push({ kind: 'text', text: '' });
    return this;
  }
  title(s: string) {
    return this.rule('=').text(s, { align: 'center', bold: true }).rule('=');
  }
  build(settings: Settings): Receipt {
    return { columns: this.cols, lines: this.lines, feed: settings.feedLines, cut: settings.cut };
  }
}

function header(b: Builder, s: Settings) {
  b.text(s.eventName.toUpperCase(), { align: 'center', bold: true });
  if (s.eventSubtitle) b.text(s.eventSubtitle, { align: 'center' });
  if (s.barName) b.text(s.barName, { align: 'center' });
}

export function saleReceipt(sale: Sale, s: Settings, opts: { reprint?: boolean; copy?: string } = {}): Receipt {
  const b = new Builder(s.columns);
  header(b, s);
  b.rule('=');
  b.text(opts.reprint ? 'COMANDA (REIMPRESION)' : 'COMANDA', { align: 'center', bold: true });
  if (opts.copy) b.text(`-- ${opts.copy} --`, { align: 'center', bold: true });
  // Número bien grande: 3x ancho y alto
  b.raw(`#${ticketLabel(sale)}`, { align: 'center', bold: true, w: 3, h: 3 });
  const free = sale.method === 'cortesia';
  if (free) {
    b.raw('CORTESIA', { align: 'center', bold: true, w: 2, h: 2 });
    b.text(sale.courtesy?.name ?? '', { align: 'center', bold: true, h: 2 });
  }
  b.rule('-');
  for (const it of sale.items) {
    const prefix = `${it.qty}x `;
    const suffix = !free && it.tarifa === 'vaso_voyant' ? ' (VASO)' : '';
    // ítem en doble alto para que la barra lo lea de lejos
    for (const l of twoCol(prefix + it.name + suffix, money(it.unitPrice * it.qty), b.cols, prefix.length))
      b.lines.push({ kind: 'text', text: l, bold: true, h: 2 });
    if (it.variantLabel) b.text(`   > ${it.variantLabel}`);
  }
  b.rule('-');
  if (!free && sale.discount !== undefined && sale.discount > 0) {
    b.pair('Beneficio Vaso/Staff:', `-${money(sale.discount)}`);
  }
  b.pair('TOTAL', money(sale.total), { bold: true, h: 2 });
  b.pair('Pago:', methodLabel(sale.method).toUpperCase(), { bold: true });
  if (free) {
    if (sale.courtesy?.code) b.pair('Codigo:', sale.courtesy.code);
    if (sale.courtesy?.authorizedBy) b.pair('Autorizo:', sale.courtesy.authorizedBy);
    b.pair('Valor carta:', money(sale.items.reduce((a, i) => a + (i.listPrice ?? 0) * i.qty, 0)));
  }
  b.pair('Fecha:', dateTime(sale.createdAt));
  b.pair('Caja:', sale.operator);
  if (sale.mpPaymentId) b.pair('Op. MP:', sale.mpPaymentId);
  if (sale.qrOrderId) b.pair('Pedido QR:', sale.qrOrderId.slice(0, 8));
  if (sale.cashGiven !== undefined && sale.cashGiven > sale.total) {
    b.pair('Paga con:', money(sale.cashGiven));
    b.pair('Vuelto:', money(sale.cashGiven - sale.total), { bold: true });
  }
  if (sale.voided) {
    b.rule('*');
    b.text('*** VENTA ANULADA ***', { align: 'center', bold: true });
    b.text(`Motivo: ${sale.voided.reason}`);
  }
  b.rule('-');
  if (s.ticketFooter) b.text(s.ticketFooter, { align: 'center' });
  return b.build(s);
}

export function testReceipt(s: Settings, transportLabel: string): Receipt {
  const b = new Builder(s.columns);
  header(b, s);
  b.title('TICKET DE PRUEBA');
  b.raw('#0000', { align: 'center', bold: true, w: 3, h: 3 });
  b.text('Regla de columnas:');
  b.raw('12345678901234567890123456789012345678901234567890'.slice(0, s.columns));
  b.rule('-');
  b.pair('1x Fernet Branca con Coca', money(10000), { bold: true, h: 2, indent: 3 });
  b.pair('2x Promo Tardeo: 2x Fernet o Vodka Pomelo', money(30000), { bold: true, h: 2, indent: 3 });
  b.rule('-');
  b.pair('TOTAL', money(40000), { bold: true, h: 2 });
  b.text('Doble tamano', { w: 2, h: 2, align: 'center' });
  b.text('Izquierda');
  b.text('Centro', { align: 'center' });
  b.text('Derecha', { align: 'right' });
  b.rule('-');
  b.pair('Papel:', `${s.paperWidth} mm / ${s.columns} col`);
  b.pair('Conexion:', transportLabel);
  b.pair('Fecha:', dateTime(new Date().toISOString()));
  b.text('Si ves todo alineado y sin cortes, la impresora esta OK.', { align: 'center' });
  return b.build(s);
}

export function zReceipt(shift: Shift, sum: ShiftSummary, movements: Movement[], s: Settings): Receipt {
  const b = new Builder(s.columns);
  header(b, s);
  b.title(shift.status === 'closed' ? 'CIERRE DE CAJA (Z)' : 'PARCIAL DE CAJA (X)');
  b.pair('Turno:', `#${shift.number}`);
  b.pair('Cajero:', shift.operator);
  b.pair('Apertura:', dateTime(shift.openedAt));
  if (shift.closedAt) b.pair('Cierre:', dateTime(shift.closedAt));
  if (shift.closedBy) b.pair('Cerro:', shift.closedBy);
  if (sum.firstTicket !== undefined) b.pair('Tickets:', `#${ticketLabel({ ticketNo: sum.firstTicket, device: shift.device })} a #${ticketLabel({ ticketNo: sum.lastTicket!, device: shift.device })}`);
  b.pair('Ventas validas:', String(sum.salesCount));
  b.pair('Anuladas:', `${sum.voidedCount} (${money(sum.voidedAmount)})`);

  b.rule('-').text('VENTAS POR MEDIO DE PAGO', { bold: true });
  b.pair(`Efectivo (${sum.byMethod.efectivo.count})`, money(sum.byMethod.efectivo.amount));
  b.pair(`Mercado Pago QR (${sum.byMethod.mp.count})`, money(sum.byMethod.mp.amount));
  b.pair(`Posnet/Tarjeta (${sum.byMethod.tarjeta.count})`, money(sum.byMethod.tarjeta.amount));
  b.pair('TOTAL VENTAS', money(sum.totalSales), { bold: true, h: 2 });
  b.pair('Ticket promedio', money(sum.avgTicket));
  b.pair(`Tarifa GENERAL: ${sum.byTarifa.general.units} u.`, money(sum.byTarifa.general.amount));
  b.pair(`Con VASO/STAFF: ${sum.byTarifa.vaso_voyant.units} u.`, money(sum.byTarifa.vaso_voyant.amount));
  b.pair('Descontado vaso:', money(sum.byTarifa.vaso_voyant.discount));

  b.rule('-').text('CORTESIAS ($0, NO SUMAN A CAJA)', { bold: true });
  b.pair('Cortesias entregadas:', `${sum.courtesy.units} u.`, { bold: true });
  b.pair('Valor carta', money(sum.courtesy.listValue));
  for (const p of sum.courtesy.byProduct) {
    b.pair(`${p.qty}x ${p.name}`, money(p.amount), { indent: `${p.qty}x `.length });
    if (p.variantLabel) b.text(`   > ${p.variantLabel}`);
  }
  if (sum.courtesy.byPerson.length) {
    b.text('Por persona:');
    for (const p of sum.courtesy.byPerson) b.pair(`  ${p.name}`, `${p.units} u.`, { indent: 4 });
  }

  b.rule('-').text('EFECTIVO EN CAJA', { bold: true });
  b.pair('Fondo inicial', money(shift.openingCash));
  b.pair('+ Ventas efectivo', money(sum.byMethod.efectivo.amount));
  b.pair('+ Ingresos', money(sum.ingresos));
  b.pair('- Egresos', money(sum.egresos));
  b.pair('= Esperado', money(sum.expected.efectivo), { bold: true });

  if (movements.length) {
    b.rule('-').text('MOVIMIENTOS', { bold: true });
    for (const m of movements) b.pair(`${m.type === 'ingreso' ? '+' : '-'} ${m.reason}`, money(m.amount), { indent: 2 });
  }

  if (shift.counted) {
    const d = diff(shift.counted, sum.expected);
    b.rule('-').text('ARQUEO (sistema / contado)', { bold: true });
    const row = (label: string, exp: number, cnt: number, df: number) => {
      b.text(label, { bold: true });
      b.pair('  Sistema', money(exp));
      b.pair('  Contado', money(cnt));
      b.pair('  Diferencia', signedMoney(df), { bold: true });
    };
    row('Efectivo', sum.expected.efectivo, shift.counted.efectivo, d.efectivo);
    row('Mercado Pago QR', sum.expected.mp, shift.counted.mp, d.mp);
    row('Posnet/Tarjeta', sum.expected.tarjeta, shift.counted.tarjeta, d.tarjeta);
    b.pair('DIFERENCIA TOTAL', signedMoney(d.efectivo + d.mp + d.tarjeta), { bold: true, h: 2 });
    if (shift.notes) b.text(`Obs: ${shift.notes}`);
  }

  if (sum.byHour.length) {
    b.rule('-').text('VENTAS POR HORA', { bold: true });
    for (const h of sum.byHour) b.pair(`${h.label}  (${h.count})`, money(h.amount));
  }

  b.rule('-').text('UNIDADES POR PRODUCTO', { bold: true });
  if (!sum.byProduct.length) b.text('(sin ventas)');
  for (const p of sum.byProduct) {
    b.pair(`${p.qty}x ${p.name}`, money(p.amount), { indent: `${p.qty}x `.length });
    if (p.variantLabel) b.text(`   > ${p.variantLabel}`);
  }

  b.rule('-').text('UNIDADES FISICAS (STOCK)', { bold: true });
  b.text('Promos desglosadas por bebida, incluye cortesias');
  for (const i of sum.byItem) b.pair(i.item, String(i.qty), { indent: 2 });

  b.rule('=');
  b.pair('Impreso:', dateTime(new Date().toISOString()));
  b.blank().blank().text('Firma cajero: ____________', { align: 'left' }).blank().text('Firma control: ___________', { align: 'left' });
  return b.build(s);
}

/** Representación en texto plano (para tests, preview y export). */
export function receiptToText(r: Receipt): string {
  return r.lines
    .map((l) => {
      if (l.kind === 'feed') return '\n'.repeat(l.n - 1);
      const width = Math.floor(r.columns / (l.w ?? 1));
      const t = l.text;
      if (l.align === 'center') return ' '.repeat(Math.max(0, Math.floor((width - t.length) / 2))) + t;
      if (l.align === 'right') return ' '.repeat(Math.max(0, width - t.length)) + t;
      return t;
    })
    .join('\n');
}
