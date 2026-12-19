/**
 * Consumiciones / cortesías digitales (DJs, staff, organización).
 *
 *  Reglas:
 *  - 1 consumición = 1 unidad de un producto individual (las promos quedan afuera salvo allow_promos).
 *  - Todo canje pasa por una transacción que bloquea la fila de configuración (FOR UPDATE):
 *    los canjes se serializan y nunca se pasan del cupo de la persona ni del tope global.
 *  - Si el pedido se cancela, vence o la venta se anula, el crédito vuelve (una sola vez).
 *  - Las cortesías nunca tocan plata: total 0, método "cortesia".
 *
 *  Con clave de caja:
 *    GET  /api/vouchers            config + códigos + usadas/tope + valor carta
 *    PUT  /api/vouchers/config     { enabled?, globalMax? }
 *    POST /api/vouchers            { items: [{ name, quota, code?, allowedCategories?, allowedProductIds?, allowPromos? }] }
 *    POST /api/vouchers/update     { id, quotaDelta?, quota?, active?, name?, code?, allowed... }
 *    POST /api/vouchers/delete     { id }  (sólo si no usó nada)
 *    GET  /api/vouchers/log        últimos canjes
 *    POST /api/vouchers/redeem     { id, code, items }  canje en el mostrador (POS)
 *    POST /api/vouchers/refund     { id }  devuelve un canje (si la venta local falló)
 *  Públicas:
 *    GET  /api/public/voucher?c=   saldo y qué puede pedir
 *    (POST /api/public/order con { code } crea el pedido de cortesía: ver createCourtesyOrder)
 */
import { HttpError, ready } from './db.js';

type Db = Awaited<ReturnType<typeof ready>>;
type Tx = any;
type Handler = (req: Request, url: URL) => Promise<unknown>;

export const VOUCHER_TABLES = ['tt_courtesy_config', 'tt_vouchers', 'tt_voucher_redemptions', 'tt_voucher_fails'];

let migrated: Promise<void> | null = null;

/** Igual que ready(), más las tablas de cortesías. */
export async function vready(): Promise<Db> {
  const db = await ready();
  migrated ??= (async () => {
    await db.unsafe(`
      create table if not exists tt_courtesy_config (
        id int primary key default 1 check (id = 1), enabled boolean not null default true, global_max int,
        updated_at timestamptz not null default now());
      insert into tt_courtesy_config (id) values (1) on conflict do nothing;
      create table if not exists tt_vouchers (
        id text primary key, name text not null, code text not null,
        quota int not null default 1, used int not null default 0,
        allowed_categories jsonb not null default '[]', allowed_product_ids jsonb not null default '[]',
        allow_promos boolean not null default false, active boolean not null default true,
        note text not null default '',
        created_at timestamptz not null default now(), updated_at timestamptz not null default now());
      alter table tt_vouchers add column if not exists note text not null default '';
      create unique index if not exists tt_vouchers_code on tt_vouchers (upper(code));
      create table if not exists tt_voucher_redemptions (
        id text primary key, voucher_id text, name text not null, code text, source text not null,
        order_id text, sale_id text, units int not null, list_value int not null, items jsonb not null,
        status text not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
      create index if not exists tt_vr_voucher on tt_voucher_redemptions(voucher_id);
      create index if not exists tt_vr_created on tt_voucher_redemptions(created_at);
      create unique index if not exists tt_vr_order on tt_voucher_redemptions(order_id) where order_id is not null;
      create table if not exists tt_voucher_fails (ip text not null, at timestamptz not null default now());
    `);
  })().catch((e) => {
    migrated = null;
    throw e;
  });
  await migrated;
  return db;
}

/** Sólo para tests. */
export function resetVoucherMigration() {
  migrated = null;
}

// ------------------------------------------------------------------
// helpers
// ------------------------------------------------------------------

async function body<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, 'JSON inválido');
  }
}

export function normCode(c: unknown): string {
  return String(c ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 20);
}

const SUFFIX = 'ACDEFHJKLMNPRTUVWXY3479'; // sin caracteres confusos
function autoCode(name: string): string {
  const base = normCode(name.split(/[\s,·-]+/)[0] || 'STAFF').slice(0, 8) || 'STAFF';
  let s = '';
  for (let i = 0; i < 2; i++) s += SUFFIX[Math.floor(Math.random() * SUFFIX.length)];
  return `${base}-${s}`;
}

const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, 100) : []);

function voucherOut(v: any) {
  return {
    id: v.id,
    name: v.name,
    code: v.code,
    quota: v.quota,
    used: v.used,
    active: v.active,
    allowedCategories: v.allowed_categories ?? [],
    allowedProductIds: v.allowed_product_ids ?? [],
    allowPromos: v.allow_promos,
    note: v.note ?? '',
    listValue: Number(v.list_value ?? 0),
    createdAt: v.created_at,
  };
}

async function catalogProducts(t: Tx): Promise<any[]> {
  const [row] = await t`select value from tt_kv where key = 'catalog'`;
  return row?.value?.products ?? [];
}

/** ¿El beneficiario puede pedir este producto? (sin mirar stock). */
function allowedFor(v: any, p: any): boolean {
  if (!p || !p.available || p.deleted) return false;
  if (p.category === 'promos' && !v.allow_promos) return false;
  const cats: string[] = v.allowed_categories ?? [];
  const ids: string[] = v.allowed_product_ids ?? [];
  if (!cats.length && !ids.length) return true; // toda la carta individual
  return cats.includes(p.category) || ids.includes(p.id);
}

function components(p: any, variantLabel?: string): { item: string; qty: number }[] {
  const vs = p.variants ?? [];
  const v = vs.find((x: any) => x.label === (variantLabel ?? '')) ?? (vs.length === 1 ? vs[0] : undefined);
  return v?.components?.length ? v.components : [{ item: p.name, qty: 1 }];
}

/**
 * Stock que informan las cajas en el sync (tt_devices.info.stock = unidades restantes).
 * Una unidad está disponible si alguna caja en línea que la controla tiene suficiente.
 */
async function stockSnapshot(t: Tx): Promise<Record<string, number>[]> {
  const rows = await t`select info from tt_devices where last_seen > now() - interval '30 minutes' and info ? 'stock'`;
  return rows.map((r: any) => r.info.stock ?? {});
}

function stockFor(snap: Record<string, number>[], item: string): number {
  let tracked = false;
  let best = -Infinity;
  for (const s of snap) {
    if (typeof s[item] !== 'number') continue;
    tracked = true;
    best = Math.max(best, s[item]);
  }
  return tracked ? best : Infinity;
}

/** Piso de stock para habilitar cortesías (mantener en sync con src/lib/voyant.ts). */
const COURTESY_STOCK_FLOOR: Record<string, number> = { 'Agua Mineral': 200 };

function stockTotal(snap: Record<string, number>[], item: string): number {
  let tracked = false;
  let sum = 0;
  for (const s of snap) {
    if (typeof s[item] !== 'number') continue;
    tracked = true;
    sum += s[item];
  }
  return tracked ? sum : Infinity;
}

function courtesyFloorOk(snap: Record<string, number>[], item: string): boolean {
  const floor = COURTESY_STOCK_FLOOR[item];
  if (floor === undefined) return true;
  return stockTotal(snap, item) >= floor;
}

function productInStock(snap: Record<string, number>[], p: any): boolean {
  const vs = (p.variants ?? []).length ? p.variants : [{ label: '', components: [{ item: p.name, qty: 1 }] }];
  return vs.some((v: any) => v.components.every((c: any) => stockFor(snap, c.item) >= c.qty && courtesyFloorOk(snap, c.item)));
}

interface ReqItem {
  productId: string;
  qty: number;
  variantLabel?: string;
}

/** Valida los ítems pedidos contra la carta publicada, el perfil del código y el stock. */
function resolveItems(products: any[], v: any | null, reqItems: ReqItem[], snap: Record<string, number>[]) {
  if (!Array.isArray(reqItems) || !reqItems.length) throw new HttpError(400, 'El pedido está vacío');
  if (reqItems.length > 30) throw new HttpError(400, 'Pedido demasiado grande');
  const need = new Map<string, number>();
  let units = 0;
  let listValue = 0;
  const items = reqItems.map((it) => {
    const p = products.find((x) => x.id === it.productId && x.available && !x.deleted);
    const qty = Math.floor(Number(it.qty));
    if (!p) throw new HttpError(409, 'Un producto ya no está disponible. Actualizá la carta.');
    if (v && !allowedFor(v, p)) throw new HttpError(409, `${p.name} no está incluido en tu consumición`);
    if (!(qty >= 1 && qty <= 20)) throw new HttpError(400, 'Cantidad inválida');
    if ((p.variants ?? []).length > 1 && !p.variants.some((x: any) => x.label === it.variantLabel)) throw new HttpError(400, `Elegí una opción para ${p.name}`);
    const variantLabel = (p.variants ?? []).length > 1 ? it.variantLabel : undefined;
    for (const c of components(p, variantLabel)) need.set(c.item, (need.get(c.item) ?? 0) + c.qty * qty);
    units += qty;
    listValue += p.price * qty;
    return { productId: p.id, name: p.name, qty, unitPrice: 0, listPrice: p.price, variantLabel };
  });
  for (const [item, n] of need) {
    if (v && !courtesyFloorOk(snap, item)) {
      throw new HttpError(409, `${item} no está disponible para cortesías (stock protegido). Elegí otra bebida.`);
    }
    if (stockFor(snap, item) < n) throw new HttpError(409, `No queda stock de ${item}. Elegí otra bebida.`);
  }
  return { items, units, listValue };
}

async function globalUsage(t: Tx): Promise<{ units: number; listValue: number }> {
  const [r] = await t`select coalesce(sum(units), 0)::int as units, coalesce(sum(list_value), 0)::bigint as lv
    from tt_voucher_redemptions where status <> 'refunded'`;
  return { units: Number(r.units), listValue: Number(r.lv) };
}

/**
 * Canje atómico: bloquea config + código, valida cupo/tope/carta/stock, registra y descuenta.
 * Debe llamarse dentro de una transacción (t = db.begin).
 */
export async function redeem(
  t: Tx,
  o: { id: string; code: string; items: ReqItem[]; source: 'pedir' | 'pos-codigo'; orderId?: string; status: 'reserved' | 'delivered' }
) {
  const [cfg] = await t`select enabled, global_max from tt_courtesy_config where id = 1 for update`;
  if (!cfg?.enabled) throw new HttpError(409, 'Las consumiciones están pausadas. Consultá con la organización.');
  const code = normCode(o.code);
  const [v] = await t`select * from tt_vouchers where upper(code) = ${code} for update`;
  if (!v) throw new HttpError(404, 'Código de consumición inexistente');
  if (!v.active) throw new HttpError(409, 'Tu código está pausado. Consultá con la organización.');
  const products = await catalogProducts(t);
  const r = resolveItems(products, v, o.items, await stockSnapshot(t));
  const left = v.quota - v.used;
  if (left <= 0) throw new HttpError(409, 'Consumiciones agotadas: ya usaste todas las tuyas.');
  if (r.units > left) throw new HttpError(409, `Te ${left === 1 ? 'queda 1 consumición' : `quedan ${left} consumiciones`}: sacá algo del pedido.`);
  if (cfg.global_max !== null) {
    const g = await globalUsage(t);
    if (g.units + r.units > cfg.global_max) throw new HttpError(409, 'Se alcanzó el límite de consumiciones del evento.');
  }
  await t`insert into tt_voucher_redemptions (id, voucher_id, name, code, source, order_id, units, list_value, items, status)
    values (${o.id}, ${v.id}, ${v.name}, ${v.code}, ${o.source}, ${o.orderId ?? null}, ${r.units}, ${r.listValue}, ${t.json(r.items)}, ${o.status})`;
  await t`update tt_vouchers set used = used + ${r.units}, updated_at = now() where id = ${v.id}`;
  return { redemptionId: o.id, voucher: { id: v.id, name: v.name, code: v.code, quota: v.quota, used: v.used + r.units }, ...r };
}

/** Devuelve créditos (idempotente: un canje se devuelve una sola vez). */
export async function refund(t: Tx, where: { id?: string; orderIds?: string[] }) {
  const rows = where.id
    ? await t`update tt_voucher_redemptions set status = 'refunded', updated_at = now()
        where id = ${where.id} and status <> 'refunded' returning voucher_id, units`
    : where.orderIds?.length
      ? await t`update tt_voucher_redemptions set status = 'refunded', updated_at = now()
          where order_id in ${t(where.orderIds)} and status <> 'refunded' returning voucher_id, units`
      : [];
  for (const r of rows) if (r.voucher_id) await t`update tt_vouchers set used = greatest(0, used - ${r.units}), updated_at = now() where id = ${r.voucher_id}`;
  return rows.length;
}

/** Pedido QR entregado en barra. */
export async function markDelivered(t: Tx, orderId: string) {
  await t`update tt_voucher_redemptions set status = 'delivered', updated_at = now() where order_id = ${orderId} and status = 'reserved'`;
}

/** Vence pedidos QR viejos y devuelve sus créditos. */
export async function expireOld(db: Db) {
  await db.begin(async (t: Tx) => {
    const rows = await t`update tt_qr_orders set status = 'expired', updated_at = now()
      where status in ('pending', 'claimed') and created_at < now() - interval '6 hours' returning id`;
    if (rows.length) await refund(t, { orderIds: rows.map((r: any) => r.id) });
  });
}

/**
 * Ventas de cortesía que llegan por sync (dentro de la transacción del sync):
 *  - con canje en la nube: si se anuló, se devuelve el crédito; si no, queda entregado.
 *  - autorizadas con PIN admin (sin código): se registran para el contador global.
 */
export async function syncCourtesySales(t: Tx, sales: any[]) {
  for (const s of sales) {
    if (s?.method !== 'cortesia' || !s.id) continue;
    const c = s.courtesy ?? {};
    const units = (s.items ?? []).reduce((a: number, i: any) => a + (Number(i.qty) || 0), 0);
    const lv = (s.items ?? []).reduce((a: number, i: any) => a + (Number(i.listPrice) || 0) * (Number(i.qty) || 0), 0);
    if (c.redemptionId) {
      if (s.voided) await refund(t, { id: String(c.redemptionId) });
      else await t`update tt_voucher_redemptions set status = 'delivered', sale_id = ${s.id}, updated_at = now() where id = ${String(c.redemptionId)} and status = 'reserved'`;
      await t`update tt_voucher_redemptions set sale_id = ${s.id} where id = ${String(c.redemptionId)} and sale_id is null`;
      continue;
    }
    const items = (s.items ?? []).map((i: any) => ({ productId: i.productId, name: i.name, qty: i.qty, listPrice: i.listPrice ?? 0, variantLabel: i.variantLabel }));
    await t`insert into tt_voucher_redemptions (id, voucher_id, name, code, source, sale_id, units, list_value, items, status, created_at)
      values (${'sale:' + s.id}, null, ${String(c.name ?? 'Cortesía')}, null, 'pos-admin', ${s.id}, ${units}, ${lv}, ${t.json(items)},
              ${s.voided ? 'refunded' : 'delivered'}, ${s.createdAt ?? new Date().toISOString()})
      on conflict (id) do update set status = excluded.status, updated_at = now()
      where tt_voucher_redemptions.status is distinct from excluded.status`;
  }
}

/** Resumen para /panel y la pestaña Cortesías. */
export async function courtesyStats(db: Db | Tx) {
  const [cfg] = await db`select enabled, global_max from tt_courtesy_config where id = 1`;
  const g = await globalUsage(db);
  const [d] = await db`select coalesce(sum(units), 0)::int as units from tt_voucher_redemptions where status = 'delivered'`;
  return { enabled: !!cfg?.enabled, globalMax: cfg?.global_max ?? null, used: g.units, delivered: Number(d.units), listValue: g.listValue };
}

const FAIL_LIMIT = 30;
async function checkFails(db: Db, ip: string) {
  const [{ n }] = await db`select count(*)::int as n from tt_voucher_fails where ip = ${ip} and at > now() - interval '10 minutes'`;
  if (n >= FAIL_LIMIT) throw new HttpError(429, 'Demasiados códigos incorrectos. Esperá unos minutos.');
}
async function addFail(db: Db, ip: string) {
  await db`insert into tt_voucher_fails (ip) values (${ip})`;
  await db`delete from tt_voucher_fails where at < now() - interval '1 hour'`;
}
export const clientIp = (req: Request) => (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'local';

/** Info pública de un código (saldo, qué puede pedir que tenga stock). */
async function publicVoucher(db: Db, code: string) {
  const [v] = await db`select * from tt_vouchers where upper(code) = ${normCode(code)}`;
  if (!v) return null;
  const stats = await courtesyStats(db);
  const products = await catalogProducts(db);
  const snap = await stockSnapshot(db);
  const productIds = products.filter((p) => allowedFor(v, p) && productInStock(snap, p)).map((p) => p.id);
  return {
    code: v.code,
    name: v.name,
    quota: v.quota,
    used: v.used,
    remaining: Math.max(0, v.quota - v.used),
    active: v.active,
    enabled: stats.enabled,
    globalRemaining: stats.globalMax === null ? null : Math.max(0, stats.globalMax - stats.used),
    productIds,
  };
}

/** POST public/order con { code }: canje + pedido QR de $0 en una sola transacción. */
export async function createCourtesyOrder(req: Request, b: { code: string; items: ReqItem[] }, randomCode: () => string) {
  const db = await vready();
  const ip = clientIp(req);
  await checkFails(db, ip);
  await expireOld(db);
  const [{ n_all }] = await db`select count(*) filter (where status in ('pending', 'claimed')) as n_all
    from tt_qr_orders where created_at > now() - interval '6 hours'`;
  if (Number(n_all) >= 300) throw new HttpError(503, 'La barra tiene muchos pedidos pendientes. Acercate directo a la barra.');
  const id = crypto.randomUUID();
  for (let attempt = 0; attempt < 30; attempt++) {
    const code = randomCode();
    try {
      const out = await db.begin(async (t: Tx) => {
        const r = await redeem(t, { id: 'r-' + id, code: b.code, items: b.items, source: 'pedir', orderId: id, status: 'reserved' });
        const ins = await t`insert into tt_qr_orders (id, code, status, total, data)
          values (${id}, ${code}, 'pending', 0, ${t.json({ items: r.items, ip, courtesy: { voucherId: r.voucher.id, name: r.voucher.name, code: r.voucher.code, redemptionId: r.redemptionId } })})
          on conflict do nothing returning id`;
        if (!ins.length) throw new RetryCode();
        return {
          id,
          code,
          total: 0,
          items: r.items,
          status: 'pending',
          courtesy: { name: r.voucher.name, quota: r.voucher.quota, remaining: r.voucher.quota - r.voucher.used },
        };
      });
      return out;
    } catch (e) {
      if (e instanceof RetryCode) continue;
      if (e instanceof HttpError && e.status === 404) await addFail(db, ip);
      throw e;
    }
  }
  throw new HttpError(503, 'No se pudo generar el código, probá de nuevo');
}
class RetryCode extends Error {}

// ------------------------------------------------------------------
// rutas
// ------------------------------------------------------------------

async function listVouchers(db: Db) {
  const rows = await db`select v.*, coalesce((select sum(r.list_value) from tt_voucher_redemptions r where r.voucher_id = v.id and r.status <> 'refunded'), 0) as list_value
    from tt_vouchers v order by v.created_at, v.name`;
  return rows.map(voucherOut);
}

function validManualCode(code: string) {
  if (!/^[A-Z0-9-]{3,20}$/.test(code)) throw new HttpError(400, `Código inválido "${code}": usá de 3 a 20 letras, números o guiones`);
  return code;
}

export const voucherRoutes: Record<string, Handler> = {
  'GET vouchers': async () => {
    const db = await vready();
    await expireOld(db);
    const [stats, vouchers] = await Promise.all([courtesyStats(db), listVouchers(db)]);
    return { config: { enabled: stats.enabled, globalMax: stats.globalMax }, stats, vouchers };
  },

  'PUT vouchers/config': async (req) => {
    const b = await body<{ enabled?: boolean; globalMax?: number | null }>(req);
    const db = await vready();
    const gm = b.globalMax === undefined ? undefined : b.globalMax === null || (b.globalMax as any) === '' ? null : Math.floor(Number(b.globalMax));
    if (gm !== undefined && gm !== null && !(gm >= 0 && gm <= 100000)) throw new HttpError(400, 'Tope inválido');
    await db.begin(async (t: Tx) => {
      await t`select 1 from tt_courtesy_config where id = 1 for update`;
      if (b.enabled !== undefined) await t`update tt_courtesy_config set enabled = ${!!b.enabled}, updated_at = now() where id = 1`;
      if (gm !== undefined) await t`update tt_courtesy_config set global_max = ${gm}, updated_at = now() where id = 1`;
    });
    return { ok: true, stats: await courtesyStats(db) };
  },

  'POST vouchers': async (req) => {
    const b = await body<{ items: { name: string; quota?: number; code?: string; allowedCategories?: string[]; allowedProductIds?: string[]; allowPromos?: boolean; note?: string; active?: boolean }[] }>(req);
    if (!Array.isArray(b?.items) || !b.items.length) throw new HttpError(400, 'No hay personas para cargar');
    if (b.items.length > 300) throw new HttpError(400, 'Máximo 300 por carga');
    const db = await vready();
    const created: any[] = [];
    await db.begin(async (t: Tx) => {
      for (const it of b.items) {
        const name = String(it.name ?? '').trim().slice(0, 60);
        if (!name) throw new HttpError(400, 'Falta el nombre');
        const quota = Math.floor(Number(it.quota ?? 1));
        if (!(quota >= 0 && quota <= 1000)) throw new HttpError(400, `Cantidad inválida para ${name}`);
        const note = String(it.note ?? '').trim().slice(0, 80);
        const active = it.active === undefined ? true : !!it.active;
        const manual = it.code ? validManualCode(normCode(it.code)) : '';
        let row: any;
        for (let attempt = 0; attempt < 20 && !row; attempt++) {
          const code = manual || autoCode(name);
          const [dup] = await t`select 1 from tt_vouchers where upper(code) = ${code}`;
          if (dup) {
            if (manual) throw new HttpError(409, `El código ${manual} ya existe`);
            continue;
          }
          [row] = await t`insert into tt_vouchers (id, name, code, quota, allowed_categories, allowed_product_ids, allow_promos, active, note)
            values (${crypto.randomUUID()}, ${name}, ${code}, ${quota}, ${t.json(strList(it.allowedCategories))}, ${t.json(strList(it.allowedProductIds))}, ${!!it.allowPromos}, ${active}, ${note})
            returning *`;
        }
        if (!row) throw new HttpError(503, 'No se pudo generar un código único');
        created.push(voucherOut(row));
      }
    });
    return { ok: true, created };
  },

  'POST vouchers/update': async (req) => {
    const b = await body<{ id: string; quotaDelta?: number; quota?: number; active?: boolean; name?: string; code?: string; allowedCategories?: string[]; allowedProductIds?: string[]; allowPromos?: boolean; note?: string }>(req);
    if (!b?.id) throw new HttpError(400, 'Falta id');
    const db = await vready();
    return db.begin(async (t: Tx) => {
      const [v] = await t`select * from tt_vouchers where id = ${b.id} for update`;
      if (!v) throw new HttpError(404, 'Código inexistente');
      let quota = v.quota;
      if (b.quotaDelta !== undefined) quota += Math.floor(Number(b.quotaDelta));
      if (b.quota !== undefined) quota = Math.floor(Number(b.quota));
      if (!(quota >= 0 && quota <= 1000)) throw new HttpError(400, 'Cantidad inválida');
      if (quota < v.used) throw new HttpError(409, `${v.name} ya usó ${v.used}: el cupo no puede ser menor`);
      let code = v.code;
      if (b.code !== undefined && normCode(b.code) !== v.code) {
        code = validManualCode(normCode(b.code));
        const [dup] = await t`select 1 from tt_vouchers where upper(code) = ${code} and id <> ${v.id}`;
        if (dup) throw new HttpError(409, `El código ${code} ya existe`);
      }
      const name = b.name !== undefined ? String(b.name).trim().slice(0, 60) || v.name : v.name;
      const note = b.note !== undefined ? String(b.note).trim().slice(0, 80) : (v.note ?? '');
      const [row] = await t`update tt_vouchers set quota = ${quota}, code = ${code}, name = ${name},
          active = ${b.active === undefined ? v.active : !!b.active},
          allowed_categories = ${t.json(b.allowedCategories === undefined ? v.allowed_categories : strList(b.allowedCategories))},
          allowed_product_ids = ${t.json(b.allowedProductIds === undefined ? v.allowed_product_ids : strList(b.allowedProductIds))},
          allow_promos = ${b.allowPromos === undefined ? v.allow_promos : !!b.allowPromos},
          note = ${note},
          updated_at = now()
        where id = ${v.id} returning *`;
      return { ok: true, voucher: voucherOut(row) };
    });
  },

  'POST vouchers/delete': async (req) => {
    const b = await body<{ id: string }>(req);
    const db = await vready();
    const rows = await db`delete from tt_vouchers where id = ${b?.id ?? ''} and used = 0 returning id`;
    if (!rows.length) throw new HttpError(409, 'Sólo se borran códigos sin consumiciones usadas: pausalo en su lugar');
    return { ok: true };
  },

  'GET vouchers/log': async () => {
    const db = await vready();
    const rows = await db`select r.id, r.name, r.code, r.source, r.units, r.list_value, r.items, r.status, r.created_at, r.updated_at, o.code as order_code
      from tt_voucher_redemptions r left join tt_qr_orders o on o.id = r.order_id
      order by r.created_at desc limit 500`;
    return {
      log: rows.map((r: any) => ({
        id: r.id,
        name: r.name,
        code: r.code,
        source: r.source,
        units: r.units,
        listValue: Number(r.list_value),
        items: r.items,
        status: r.status,
        orderCode: r.order_code,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    };
  },

  /** Canje en el mostrador. Idempotente por id (si se corta la red, se reintenta con el mismo id). */
  'POST vouchers/redeem': async (req) => {
    const b = await body<{ id: string; code: string; items: ReqItem[] }>(req);
    if (!b?.id || !b.code) throw new HttpError(400, 'Falta id o código');
    const db = await vready();
    const [prev] = await db`select r.*, v.quota, v.used from tt_voucher_redemptions r left join tt_vouchers v on v.id = r.voucher_id where r.id = ${b.id}`;
    if (prev) {
      if (prev.status === 'refunded') throw new HttpError(409, 'Ese canje ya fue devuelto');
      return { ok: true, already: true, redemptionId: prev.id, voucher: { id: prev.voucher_id, name: prev.name, code: prev.code, quota: prev.quota, used: prev.used }, items: prev.items, units: prev.units, listValue: Number(prev.list_value) };
    }
    return db.begin((t: Tx) => redeem(t, { id: b.id, code: b.code, items: b.items, source: 'pos-codigo', status: 'delivered' })).then((r: any) => ({ ok: true, ...r }));
  },

  'POST vouchers/refund': async (req) => {
    const b = await body<{ id: string }>(req);
    if (!b?.id) throw new HttpError(400, 'Falta id');
    const db = await vready();
    const n = await db.begin((t: Tx) => refund(t, { id: b.id }));
    return { ok: true, refunded: n > 0 };
  },

  'GET public/voucher': async (req, url) => {
    const code = normCode(url.searchParams.get('c'));
    if (!code) throw new HttpError(400, 'Ingresá tu código');
    const db = await vready();
    const ip = clientIp(req);
    await checkFails(db, ip);
    const v = await publicVoucher(db, code);
    if (!v) {
      await addFail(db, ip);
      throw new HttpError(404, 'Código de consumición inexistente. Revisalo y probá de nuevo.');
    }
    return v;
  },
};

export const PUBLIC_VOUCHER_ROUTES = ['GET public/voucher'];

/** Para el estado público del pedido. */
export async function courtesyStatusFor(db: Db, data: any) {
  const c = data?.courtesy;
  if (!c?.voucherId) return undefined;
  const [v] = await db`select quota, used from tt_vouchers where id = ${c.voucherId}`;
  return { name: c.name, quota: v?.quota ?? 0, remaining: v ? Math.max(0, v.quota - v.used) : 0 };
}
