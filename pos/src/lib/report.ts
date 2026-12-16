import type { Counted, Movement, PayMethod, Sale, Shift } from './types';

export interface ProductCount {
  name: string;
  variantLabel?: string;
  qty: number;
  amount: number;
}

export interface ShiftSummary {
  salesCount: number;
  voidedCount: number;
  voidedAmount: number;
  firstTicket?: number;
  lastTicket?: number;
  byMethod: Record<PayMethod, { count: number; amount: number }>;
  totalSales: number;
  ingresos: number;
  egresos: number;
  expected: Counted;
  /** Unidades vendidas tal cual se cobraron (promos como promo). */
  byProduct: ProductCount[];
  /** Unidades físicas por bebida: promos desglosadas en sus componentes (para cruzar con stock). */
  byItem: { item: string; qty: number }[];
  /** Ventas por hora (hora local), en orden cronológico: la noche cruza las 00. */
  byHour: { key: string; label: string; count: number; amount: number }[];
  avgTicket: number;
}

function hourKey(iso: string): { key: string; label: string } {
  const d = new Date(iso);
  const p = (n: number) => n.toString().padStart(2, '0');
  return { key: `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}`, label: `${p(d.getHours())}h` };
}

export function summarize(shift: Shift, sales: Sale[], movements: Movement[]): ShiftSummary {
  const byMethod: ShiftSummary['byMethod'] = {
    efectivo: { count: 0, amount: 0 },
    mp: { count: 0, amount: 0 },
    tarjeta: { count: 0, amount: 0 },
  };
  const prod = new Map<string, ProductCount>();
  const items = new Map<string, number>();
  let salesCount = 0;
  let voidedCount = 0;
  let voidedAmount = 0;
  const hours = new Map<string, { key: string; label: string; count: number; amount: number }>();
  let first: number | undefined;
  let last: number | undefined;

  for (const s of sales) {
    first = first === undefined ? s.ticketNo : Math.min(first, s.ticketNo);
    last = last === undefined ? s.ticketNo : Math.max(last, s.ticketNo);
    if (s.voided) {
      voidedCount++;
      voidedAmount += s.total;
      continue;
    }
    salesCount++;
    const hk = hourKey(s.createdAt);
    const h = hours.get(hk.key) ?? { ...hk, count: 0, amount: 0 };
    h.count++;
    h.amount += s.total;
    hours.set(hk.key, h);
    byMethod[s.method].count++;
    byMethod[s.method].amount += s.total;
    for (const it of s.items) {
      const key = `${it.name}|${it.variantLabel ?? ''}`;
      const pc = prod.get(key) ?? { name: it.name, variantLabel: it.variantLabel, qty: 0, amount: 0 };
      pc.qty += it.qty;
      pc.amount += it.qty * it.unitPrice;
      prod.set(key, pc);
      for (const c of it.components) items.set(c.item, (items.get(c.item) ?? 0) + c.qty * it.qty);
    }
  }

  const ingresos = movements.filter((m) => m.type === 'ingreso').reduce((a, m) => a + m.amount, 0);
  const egresos = movements.filter((m) => m.type === 'egreso').reduce((a, m) => a + m.amount, 0);
  const totalSales = byMethod.efectivo.amount + byMethod.mp.amount + byMethod.tarjeta.amount;

  return {
    salesCount,
    voidedCount,
    voidedAmount,
    firstTicket: first,
    lastTicket: last,
    byMethod,
    totalSales,
    ingresos,
    egresos,
    expected: {
      efectivo: shift.openingCash + byMethod.efectivo.amount + ingresos - egresos,
      mp: byMethod.mp.amount,
      tarjeta: byMethod.tarjeta.amount,
    },
    byProduct: [...prod.values()].sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name)),
    byHour: [...hours.values()].sort((a, b) => a.key.localeCompare(b.key)),
    avgTicket: salesCount ? Math.round(totalSales / salesCount) : 0,
    byItem: [...items.entries()].map(([item, qty]) => ({ item, qty })).sort((a, b) => b.qty - a.qty || a.item.localeCompare(b.item)),
  };
}

export function diff(counted: Counted, expected: Counted): Counted {
  return {
    efectivo: counted.efectivo - expected.efectivo,
    mp: counted.mp - expected.mp,
    tarjeta: counted.tarjeta - expected.tarjeta,
  };
}
