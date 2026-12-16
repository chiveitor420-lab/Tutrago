import { getAll, getAllByIndex, kvGet, kvSet, put, reqP, tx, uid, STORES, type StoreName } from './db';
import { seedProducts, seedUsers } from './seed';
import {
  DEFAULT_SETTINGS,
  type Counted,
  type Movement,
  type PayMethod,
  type Product,
  type Sale,
  type SaleItem,
  type Settings,
  type Shift,
  type User,
} from './types';

/** Carga carta, usuarios y configuración la primera vez que se abre la app. */
export async function ensureSeeded(): Promise<void> {
  const seeded = await kvGet<boolean>('seeded');
  if (seeded) return;
  await tx(['kv', 'users', 'products'], 'readwrite', async (t) => {
    for (const u of seedUsers()) t.objectStore('users').put(u);
    for (const p of seedProducts()) t.objectStore('products').put(p);
    t.objectStore('kv').put({ key: 'settings', value: DEFAULT_SETTINGS });
    t.objectStore('kv').put({ key: 'nextTicket', value: 1 });
    t.objectStore('kv').put({ key: 'nextShift', value: 1 });
    t.objectStore('kv').put({ key: 'seeded', value: true });
  });
}

export async function loadSettings(): Promise<Settings> {
  const s = await kvGet<Settings>('settings');
  return { ...DEFAULT_SETTINGS, ...(s ?? {}) };
}

export async function saveSettings(s: Settings): Promise<void> {
  await kvSet('settings', s);
}

export async function loadUsers(): Promise<User[]> {
  return getAll<User>('users');
}

export async function saveUser(u: User): Promise<void> {
  await put('users', u);
}

export async function loadProducts(): Promise<Product[]> {
  const all = await getAll<Product>('products');
  return all.filter((p) => !p.deleted).sort((a, b) => a.sort - b.sort);
}

export async function saveProduct(p: Product): Promise<void> {
  await put('products', p);
}

export async function getOpenShift(): Promise<Shift | undefined> {
  const shifts = await getAll<Shift>('shifts');
  return shifts.find((s) => s.status === 'open');
}

export async function loadShifts(): Promise<Shift[]> {
  const shifts = await getAll<Shift>('shifts');
  return shifts.sort((a, b) => b.number - a.number);
}

export async function openShift(openingCash: number, user: User, operator: string): Promise<Shift> {
  return tx(['shifts', 'kv'], 'readwrite', async (t) => {
    const all = (await reqP(t.objectStore('shifts').getAll())) as Shift[];
    if (all.some((s) => s.status === 'open')) throw new Error('Ya hay una caja abierta');
    const kv = t.objectStore('kv');
    const row = (await reqP(kv.get('nextShift'))) as { value: number } | undefined;
    const number = row?.value ?? 1;
    const shift: Shift = {
      id: uid(),
      number,
      openedAt: new Date().toISOString(),
      openedBy: user.name,
      operator: operator.trim() || user.name,
      openingCash: Math.max(0, Math.round(openingCash)),
      status: 'open',
    };
    kv.put({ key: 'nextShift', value: number + 1 });
    t.objectStore('shifts').put(shift);
    return shift;
  });
}

export async function closeShift(shiftId: string, counted: Counted, user: User, notes: string): Promise<Shift> {
  return tx(['shifts'], 'readwrite', async (t) => {
    const s = (await reqP(t.objectStore('shifts').get(shiftId))) as Shift | undefined;
    if (!s) throw new Error('Turno inexistente');
    if (s.status !== 'open') throw new Error('El turno ya está cerrado');
    const closed: Shift = {
      ...s,
      status: 'closed',
      closedAt: new Date().toISOString(),
      closedBy: user.name,
      counted,
      notes: notes.trim() || undefined,
    };
    t.objectStore('shifts').put(closed);
    return closed;
  });
}

export interface CartLine {
  key: string; // productId|variantLabel
  productId: string;
  qty: number;
  variantLabel?: string;
}

export function cartLineKey(productId: string, variantLabel?: string) {
  return `${productId}|${variantLabel ?? ''}`;
}

export function resolveCart(cart: CartLine[], products: Product[]): SaleItem[] {
  const out: SaleItem[] = [];
  for (const line of cart) {
    const p = products.find((x) => x.id === line.productId);
    if (!p || line.qty <= 0) continue;
    const variant =
      p.variants.find((v) => v.label === (line.variantLabel ?? '')) ?? (p.variants.length === 1 ? p.variants[0] : undefined);
    out.push({
      productId: p.id,
      name: p.name,
      unitPrice: p.price,
      qty: line.qty,
      variantLabel: line.variantLabel || undefined,
      components: variant?.components?.length ? variant.components : [{ item: p.name, qty: 1 }],
    });
  }
  return out;
}

/**
 * Registra la venta y le asigna el número de ticket en la MISMA transacción:
 * el correlativo nunca se repite ni se saltea aunque se recargue la página.
 */
export async function createSale(
  shiftId: string,
  items: SaleItem[],
  method: PayMethod,
  user: User,
  operator: string
): Promise<Sale> {
  if (!items.length) throw new Error('El pedido está vacío');
  return tx(['sales', 'kv', 'shifts'], 'readwrite', async (t) => {
    const shift = (await reqP(t.objectStore('shifts').get(shiftId))) as Shift | undefined;
    if (!shift || shift.status !== 'open') throw new Error('No hay caja abierta');
    const kv = t.objectStore('kv');
    const row = (await reqP(kv.get('nextTicket'))) as { value: number } | undefined;
    const ticketNo = row?.value ?? 1;
    const sale: Sale = {
      id: uid(),
      ticketNo,
      shiftId,
      createdAt: new Date().toISOString(),
      userId: user.id,
      operator,
      items,
      total: items.reduce((a, i) => a + i.unitPrice * i.qty, 0),
      method,
      printed: false,
    };
    kv.put({ key: 'nextTicket', value: ticketNo + 1 });
    t.objectStore('sales').add(sale);
    return sale;
  });
}

export async function markPrinted(saleId: string, printed: boolean): Promise<void> {
  await tx(['sales'], 'readwrite', async (t) => {
    const s = (await reqP(t.objectStore('sales').get(saleId))) as Sale | undefined;
    if (s) t.objectStore('sales').put({ ...s, printed });
  });
}

export async function voidSale(saleId: string, reason: string, by: string): Promise<Sale> {
  if (!reason.trim()) throw new Error('Indicá el motivo de la anulación');
  return tx(['sales', 'shifts'], 'readwrite', async (t) => {
    const s = (await reqP(t.objectStore('sales').get(saleId))) as Sale | undefined;
    if (!s) throw new Error('Venta inexistente');
    if (s.voided) throw new Error('La venta ya estaba anulada');
    const shift = (await reqP(t.objectStore('shifts').get(s.shiftId))) as Shift | undefined;
    if (!shift || shift.status !== 'open') throw new Error('Sólo se anulan ventas del turno abierto');
    const v: Sale = { ...s, voided: { at: new Date().toISOString(), by, reason: reason.trim() } };
    t.objectStore('sales').put(v);
    return v;
  });
}

export async function addMovement(
  shiftId: string,
  type: Movement['type'],
  amount: number,
  reason: string,
  by: string
): Promise<Movement> {
  const amt = Math.round(amount);
  if (!(amt > 0)) throw new Error('Monto inválido');
  if (!reason.trim()) throw new Error('Indicá el motivo');
  const m: Movement = { id: uid(), shiftId, type, amount: amt, reason: reason.trim(), at: new Date().toISOString(), by };
  await put('movements', m);
  return m;
}

export async function loadShiftData(shiftId: string): Promise<{ sales: Sale[]; movements: Movement[] }> {
  const [sales, movements] = await Promise.all([
    getAllByIndex<Sale>('sales', 'shiftId', shiftId),
    getAllByIndex<Movement>('movements', 'shiftId', shiftId),
  ]);
  sales.sort((a, b) => a.ticketNo - b.ticketNo);
  movements.sort((a, b) => a.at.localeCompare(b.at));
  return { sales, movements };
}

export async function nextTicketNo(): Promise<number> {
  return (await kvGet<number>('nextTicket')) ?? 1;
}

/** Backup completo de la base (JSON). */
export async function exportAll(): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const s of STORES) out[s] = await getAll(s);
  return out;
}

export async function importAll(data: Record<string, unknown[]>): Promise<void> {
  for (const s of STORES) if (!Array.isArray(data[s])) throw new Error(`Backup inválido: falta "${s}"`);
  await tx([...STORES] as StoreName[], 'readwrite', async (t) => {
    for (const s of STORES) {
      const os = t.objectStore(s);
      os.clear();
      for (const row of data[s]) os.put(row);
    }
  });
}

export async function wipeAll(): Promise<void> {
  await tx([...STORES] as StoreName[], 'readwrite', async (t) => {
    for (const s of STORES) t.objectStore(s).clear();
  });
}
