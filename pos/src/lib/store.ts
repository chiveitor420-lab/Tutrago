import { getAll, getAllByIndex, kvGet, kvSet, put, reqP, tx, uid, STORES, type StoreName } from './db';
import { seedProducts, seedUsers } from './seed';
import { VOYANT_DEPOT_INVENTORY, VOYANT_PRODUCTS, VOYANT_STOCK, type DepotItem } from './voyant';
import {
  DEFAULT_SETTINGS,
  type Counted,
  type Movement,
  type Product,
  type SaleMethod,
  type Sale,
  type SaleItem,
  type SaleTarifa,
  type Settings,
  type Shift,
  type StockEntry,
  type Tarifa,
  type User,
} from './types';

const SEED_REV = 2;
const GIN_PRODUCT_IDS = new Set(['gin-tonic', 'gin-soda', 'promo-tardeo-fernet-gin']);
const GIN_STOCK_KEYS = ['Gin Tonic', 'Gin Soda'];

function buildInitialStock(now = new Date().toISOString()): Record<string, StockEntry> {
  const out: Record<string, StockEntry> = {};
  for (const [item, e] of Object.entries(VOYANT_STOCK)) {
    out[item] = { count: e.count, alert: e.alert, setAt: now };
  }
  return out;
}

/** Carga carta, usuarios, stock e inventario inicial; migra revisiones previas (baja de Gin). */
export async function ensureSeeded(): Promise<void> {
  const seeded = await kvGet<boolean>('seeded');
  const now = new Date().toISOString();
  if (!seeded) {
    await tx(['kv', 'users', 'products'], 'readwrite', async (t) => {
      for (const u of seedUsers()) t.objectStore('users').put(u);
      for (const p of seedProducts()) t.objectStore('products').put(p);
      const kv = t.objectStore('kv');
      kv.put({ key: 'settings', value: DEFAULT_SETTINGS });
      kv.put({ key: 'nextTicket', value: 1 });
      kv.put({ key: 'nextShift', value: 1 });
      kv.put({ key: 'stock', value: buildInitialStock(now) });
      kv.put({ key: 'depotStock', value: structuredClone(VOYANT_DEPOT_INVENTORY) });
      kv.put({ key: 'seedRev', value: SEED_REV });
      kv.put({ key: 'seeded', value: true });
    });
    return;
  }

  const rev = (await kvGet<number>('seedRev')) ?? 0;
  if (rev >= SEED_REV) return;

  await tx(['kv', 'products'], 'readwrite', async (t) => {
    const pos = t.objectStore('products');
    const existing = (await reqP(pos.getAll())) as Product[];
    for (const p of existing) {
      if (GIN_PRODUCT_IDS.has(p.id)) {
        pos.put({ ...p, deleted: true, available: false });
      }
    }
    const promoFernet = VOYANT_PRODUCTS.find((p) => p.id === 'promo-tardeo-fernet');
    if (promoFernet && !existing.some((p) => p.id === 'promo-tardeo-fernet')) {
      pos.put(structuredClone(promoFernet));
    }

    const kv = t.objectStore('kv');
    const stRow = (await reqP(kv.get('stock'))) as { value?: Record<string, StockEntry> } | undefined;
    const curStock = stRow?.value;
    if (!curStock || Object.keys(curStock).length === 0) {
      kv.put({ key: 'stock', value: buildInitialStock(now) });
    } else {
      const nextStock: Record<string, StockEntry> = { ...curStock };
      for (const k of GIN_STOCK_KEYS) delete nextStock[k];
      for (const k of ['Fernet Branca con Coca', 'Coca-Cola']) {
        if (!nextStock[k] && VOYANT_STOCK[k]) {
          nextStock[k] = { count: VOYANT_STOCK[k].count, alert: VOYANT_STOCK[k].alert, setAt: now };
        }
      }
      kv.put({ key: 'stock', value: nextStock });
    }

    const depotRow = (await reqP(kv.get('depotStock'))) as { value?: DepotItem[] } | undefined;
    if (!depotRow?.value || depotRow.value.length === 0) {
      kv.put({ key: 'depotStock', value: structuredClone(VOYANT_DEPOT_INVENTORY) });
    }
    kv.put({ key: 'seedRev', value: SEED_REV });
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

export async function openShift(openingCash: number, user: User, operator: string, device = ''): Promise<Shift> {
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
      device: device || undefined,
      dirty: 1,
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
      dirty: 1,
    };
    t.objectStore('shifts').put(closed);
    return closed;
  });
}

export interface CartLine {
  key: string; // productId|variantLabel[|vaso]
  productId: string;
  qty: number;
  variantLabel?: string;
  tarifa?: Tarifa;
}

export function cartLineKey(productId: string, variantLabel?: string, tarifa?: Tarifa) {
  return `${productId}|${variantLabel ?? ''}${tarifa === 'vaso_voyant' ? '|vaso' : ''}`;
}

export function unitPriceFor(p: Product, t?: Tarifa): { unitPrice: number; tarifa: Tarifa; discount: number } {
  if (t === 'vaso_voyant' && typeof p.priceVaso === 'number') {
    return {
      unitPrice: p.priceVaso,
      tarifa: 'vaso_voyant',
      discount: Math.max(0, p.price - p.priceVaso),
    };
  }
  return { unitPrice: p.price, tarifa: 'general', discount: 0 };
}

export function saleTarifa(items: Pick<SaleItem, 'qty' | 'tarifa' | 'discount'>[]): { tarifa: SaleTarifa; discount: number } {
  let hasGeneral = false;
  let hasVaso = false;
  let discount = 0;
  for (const it of items) {
    if (it.tarifa === 'vaso_voyant') hasVaso = true;
    else hasGeneral = true;
    discount += (it.discount ?? 0) * it.qty;
  }
  const tarifa: SaleTarifa = hasGeneral && hasVaso ? 'mixta' : hasVaso ? 'vaso_voyant' : 'general';
  return { tarifa, discount };
}

export function resolveCart(cart: CartLine[], products: Product[]): SaleItem[] {
  const out: SaleItem[] = [];
  for (const line of cart) {
    const p = products.find((x) => x.id === line.productId);
    if (!p || line.qty <= 0) continue;
    const variant =
      p.variants.find((v) => v.label === (line.variantLabel ?? '')) ?? (p.variants.length === 1 ? p.variants[0] : undefined);
    const pr = unitPriceFor(p, line.tarifa);
    out.push({
      productId: p.id,
      name: p.name,
      unitPrice: pr.unitPrice,
      qty: line.qty,
      variantLabel: line.variantLabel || undefined,
      components: variant?.components?.length ? variant.components : [{ item: p.name, qty: 1 }],
      tarifa: pr.tarifa,
      discount: pr.discount,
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
  method: SaleMethod,
  user: User,
  operator: string,
  extra: Pick<Sale, 'device' | 'mpPaymentId' | 'qrOrderId' | 'cashGiven' | 'courtesy'> = {}
): Promise<Sale> {
  if (!items.length) throw new Error('El pedido está vacío');
  if (method === 'cortesia') {
    if (!extra.courtesy?.name) throw new Error('Falta a quién se le da la cortesía');
    items = courtesyItems(items);
    extra = { ...extra, cashGiven: undefined, mpPaymentId: undefined };
  } else if (extra.courtesy) throw new Error('Una cortesía no lleva medio de pago');
  const tarifaMeta = method === 'cortesia' ? {} : saleTarifa(items);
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
      ...tarifaMeta,
      printed: false,
      ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined && v !== '')),
      dirty: 1,
    };
    kv.put({ key: 'nextTicket', value: ticketNo + 1 });
    t.objectStore('sales').add(sale);
    return sale;
  });
}

/** Ítems de cortesía: $0, con el precio de carta GENERAL guardado aparte (para el valor equivalente). */
export function courtesyItems(items: SaleItem[]): SaleItem[] {
  return items.map(({ tarifa: _t, discount: _d, ...i }) => ({
    ...i,
    listPrice: i.listPrice ?? i.unitPrice + (_d ?? 0),
    unitPrice: 0,
  }));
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
    const v: Sale = { ...s, voided: { at: new Date().toISOString(), by, reason: reason.trim() }, dirty: 1 };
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
  const m: Movement = { id: uid(), shiftId, type, amount: amt, reason: reason.trim(), at: new Date().toISOString(), by, dirty: 1 };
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

// ------------------------------------------------------------------
// Stock físico (por unidad: "Cerveza Schneider", "Speed (lata)"…)
// ------------------------------------------------------------------

export async function loadStock(): Promise<Record<string, StockEntry>> {
  return (await kvGet<Record<string, StockEntry>>('stock')) ?? {};
}

export async function setStock(item: string, count: number, alert: number): Promise<void> {
  const st = await loadStock();
  st[item] = { count: Math.max(0, Math.round(count)), alert: Math.max(0, Math.round(alert)), setAt: new Date().toISOString() };
  await kvSet('stock', st);
}

export async function removeStock(item: string): Promise<void> {
  const st = await loadStock();
  delete st[item];
  await kvSet('stock', st);
}

export async function loadAllSales(): Promise<Sale[]> {
  return getAll<Sale>('sales');
}

/** Unidades restantes = contadas - vendidas (no anuladas) desde que se contaron. */
export function stockRemaining(stock: Record<string, StockEntry>, sales: Sale[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [item, e] of Object.entries(stock)) out[item] = e.count;
  for (const s of sales) {
    if (s.voided) continue;
    for (const it of s.items)
      for (const c of it.components) {
        const e = stock[c.item];
        if (e && s.createdAt >= e.setAt) out[c.item] -= c.qty * it.qty;
      }
  }
  return out;
}

/** Todas las unidades físicas que aparecen en la carta. */
export function stockItems(products: Product[]): string[] {
  const set = new Set<string>();
  for (const p of products) {
    if (!p.variants.length) set.add(p.name);
    for (const v of p.variants) for (const c of v.components) set.add(c.item);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

/** Cuántos productos se pueden armar con el stock restante (Infinity si no se controla). */
export function productAvailability(p: Product, remaining: Record<string, number>): number {
  const variants = p.variants.length ? p.variants : [{ label: '', components: [{ item: p.name, qty: 1 }] }];
  let best = 0;
  let tracked = false;
  for (const v of variants) {
    let n = Infinity;
    for (const c of v.components) {
      if (remaining[c.item] === undefined) continue;
      tracked = true;
      n = Math.min(n, Math.floor(remaining[c.item] / c.qty));
    }
    best = Math.max(best, n);
  }
  return tracked ? best : Infinity;
}

// ------------------------------------------------------------------
// Sincronización con la nube (outbox por flag "dirty")
// ------------------------------------------------------------------

export async function collectDirty(): Promise<{ sales: Sale[]; movements: Movement[]; shifts: Shift[] }> {
  const [sales, movements, shifts] = await Promise.all([getAll<Sale>('sales'), getAll<Movement>('movements'), getAll<Shift>('shifts')]);
  return { sales: sales.filter((x) => x.dirty), movements: movements.filter((x) => x.dirty), shifts: shifts.filter((x) => x.dirty) };
}

/** Limpia el flag sólo si el registro no cambió mientras se enviaba. */
export async function clearDirty(sent: { sales: Sale[]; movements: Movement[]; shifts: Shift[] }): Promise<void> {
  await tx(['sales', 'movements', 'shifts'], 'readwrite', async (t) => {
    for (const [store, rows] of [['sales', sent.sales], ['movements', sent.movements], ['shifts', sent.shifts]] as const) {
      const os = t.objectStore(store);
      for (const row of rows as { id: string }[]) {
        const cur = (await reqP(os.get(row.id))) as any;
        if (cur && JSON.stringify(cur) === JSON.stringify(row)) {
          delete cur.dirty;
          os.put(cur);
        }
      }
    }
  });
}

export async function markAllDirty(): Promise<void> {
  await tx(['sales', 'movements', 'shifts'], 'readwrite', async (t) => {
    for (const store of ['sales', 'movements', 'shifts'] as const) {
      const os = t.objectStore(store);
      const rows = (await reqP(os.getAll())) as any[];
      for (const r of rows) os.put({ ...r, dirty: 1 });
    }
  });
}

/** Reemplaza la carta local por la publicada en la nube. */
export async function replaceProducts(products: Product[], version: number): Promise<void> {
  await tx(['products', 'kv'], 'readwrite', async (t) => {
    const os = t.objectStore('products');
    os.clear();
    for (const p of products) os.put(p);
    t.objectStore('kv').put({ key: 'catalogVersion', value: version });
  });
}

export async function getCatalogVersion(): Promise<number> {
  return (await kvGet<number>('catalogVersion')) ?? 0;
}

export async function setCatalogVersion(v: number): Promise<void> {
  await kvSet('catalogVersion', v);
}

export async function loadAllProducts(): Promise<Product[]> {
  return getAll<Product>('products');
}

export async function loadAutoBackupState(): Promise<{ at: string; salesAt: number } | undefined> {
  return kvGet('autoBackup');
}
export async function saveAutoBackupState(v: { at: string; salesAt: number }): Promise<void> {
  await kvSet('autoBackup', v);
}

/** Reemplaza la carta local por la carta definitiva Voyant Groove Vol. 4 (marca los anteriores como borrados). */
export async function applyVoyantCatalog(): Promise<void> {
  const keepIds = new Set(VOYANT_PRODUCTS.map((p) => p.id));
  await tx(['products'], 'readwrite', async (t) => {
    const os = t.objectStore('products');
    const existing = (await reqP(os.getAll())) as Product[];
    for (const p of existing) {
      if (!keepIds.has(p.id)) {
        os.put({ ...p, deleted: true, available: false });
      }
    }
    for (const p of VOYANT_PRODUCTS) {
      os.put(structuredClone(p));
    }
  });
}

/** Carga el stock inicial oficial de Voyant Groove Vol. 4 sin Gin (limpia claves viejas de Gin). */
export async function applyVoyantStock(): Promise<void> {
  const current = await loadStock();
  const now = new Date().toISOString();
  const next: Record<string, StockEntry> = { ...current };
  for (const k of GIN_STOCK_KEYS) delete next[k];
  for (const [item, e] of Object.entries(VOYANT_STOCK)) {
    next[item] = { count: e.count, alert: e.alert, setAt: now };
  }
  await kvSet('stock', next);
  await kvSet('depotStock', structuredClone(VOYANT_DEPOT_INVENTORY));
}

export async function loadDepotStock(): Promise<DepotItem[]> {
  const cur = await kvGet<DepotItem[]>('depotStock');
  if (!cur || !cur.length) return structuredClone(VOYANT_DEPOT_INVENTORY);
  return cur;
}

export async function saveDepotItem(id: string, qty: number): Promise<DepotItem[]> {
  const list = await loadDepotStock();
  const next = list.map((it) => (it.id === id ? { ...it, qty: Math.max(0, Math.round(qty)) } : it));
  await kvSet('depotStock', next);
  return next;
}
