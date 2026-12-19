/**
 * API de TuTrago POS. Una sola función: rutas por path.
 *
 *  Con clave de caja (header x-tt-key == POS_API_KEY):
 *    GET  /api/health
 *    POST /api/sync                 sube ventas/movimientos/turnos de una caja (idempotente)
 *    GET  /api/catalog              carta publicada  ·  PUT /api/catalog  publica carta
 *    GET  /api/data?since=ISO       datos para el panel en vivo (incremental)
 *    POST /api/mp/create            crea cobro Mercado Pago (link + QR)
 *    GET  /api/mp/status?ref=       estado del cobro
 *    GET  /api/orders               pedidos QR pendientes · POST /api/orders/take · POST /api/orders/cancel
 *  Públicas (cliente con el celular):
 *    GET  /api/public/menu          carta disponible
 *    POST /api/public/order         crea pedido -> código para retirar/pagar en barra
 *    GET  /api/public/order?id=     estado del pedido
 *  Consumiciones / cortesías: ver vouchers.ts
 */
import { HttpError, dbUrl } from './db.js';
import { mockPay, mpCreate, mpStatus } from './mp.js';
import {
  courtesyStats, courtesyStatusFor, createCourtesyOrder, expireOld, markDelivered, PUBLIC_VOUCHER_ROUTES, refund, syncCourtesySales,
  voucherRoutes, vready as ready,
} from './vouchers.js';

type Handler = (req: Request, url: URL) => Promise<unknown>;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors },
  });

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-tt-key, x-tt-device',
  'Access-Control-Max-Age': '86400',
};

/** Rutas que puede leer la clave de panel (sólo lectura). */
const PANEL_ROUTES = new Set(['GET data']);

function requireKey(req: Request, routeKey: string) {
  const key = process.env.POS_API_KEY;
  if (!key) throw new HttpError(503, 'Servidor sin POS_API_KEY configurada');
  const got = req.headers.get('x-tt-key');
  if (got === key) return;
  const panel = process.env.PANEL_KEY;
  if (panel && got === panel && PANEL_ROUTES.has(routeKey)) return;
  throw new HttpError(401, 'Clave incorrecta');
}

async function body<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, 'JSON inválido');
  }
}

const MAX_BATCH = 500;

/** Hora Argentina (UTC-3 fija). Mantener en sync con inHours en src/lib/voyant.ts. */
function inHoursAR(hours?: string, nowMs = Date.now()): boolean {
  if (!hours) return true;
  const m = String(hours).trim().match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
  if (!m) return true;
  const d = new Date(nowMs - 3 * 3600_000);
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  const cur = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (start === end) return true;
  if (start < end) return cur >= start && cur < end;
  return cur >= start || cur < end;
}

const routes: Record<string, Handler> = {
  'GET health': async () => ({ ok: true, db: !!dbUrl(), mp: !!process.env.MP_ACCESS_TOKEN || process.env.MP_MOCK === '1', time: new Date().toISOString() }),

  'POST sync': async (req) => {
    const b = await body<{ device: { id: string; name?: string; code?: string; stock?: Record<string, number> }; sales?: any[]; movements?: any[]; shifts?: any[] }>(req);
    if (!b?.device?.id) throw new HttpError(400, 'Falta device.id');
    const sales = b.sales ?? [];
    const movements = b.movements ?? [];
    const shifts = b.shifts ?? [];
    if (sales.length + movements.length + shifts.length > MAX_BATCH) throw new HttpError(413, `Máximo ${MAX_BATCH} registros por envío`);
    const db = await ready();
    const code = b.device.code ?? '';
    const rejected: string[] = [];
    await db.begin(async (t: any) => {
      await t`insert into tt_devices (id, name, code, last_seen) values (${b.device.id}, ${b.device.name ?? ''}, ${code}, now())
              on conflict (id) do update set name = excluded.name, code = excluded.code, last_seen = now()`;
      // stock restante de esta caja (lo usa /pedir para no ofrecer cortesías sin stock)
      const stock = b.device.stock;
      if (stock && typeof stock === 'object' && !Array.isArray(stock)) {
        const clean = Object.fromEntries(Object.entries(stock).filter(([k, v]) => k && typeof v === 'number' && Number.isFinite(v)).slice(0, 500));
        await t`update tt_devices set info = coalesce(info, '{}'::jsonb) || ${t.json({ stock: clean, stockAt: new Date().toISOString() } as any)} where id = ${b.device.id}`;
      }
      for (const s of sales) {
        if (!s?.id || typeof s.ticketNo !== 'number' || typeof s.total !== 'number' || !s.createdAt || !s.method) {
          if (s?.id) rejected.push(String(s.id));
          continue; // un registro roto no frena al resto
        }
        if (s.method === 'cortesia' && s.total !== 0) {
          rejected.push(String(s.id)); // una cortesía nunca lleva plata
          continue;
        }
        const data = { ...s, dirty: undefined, printed: undefined };
        await t`insert into tt_sales (id, device, shift_id, ticket_no, created_at, method, total, voided, data)
                values (${s.id}, ${s.device ?? code}, ${s.shiftId}, ${s.ticketNo}, ${s.createdAt}, ${s.method}, ${s.total}, ${!!s.voided}, ${t.json(data)})
                on conflict (id) do update set voided = excluded.voided, data = excluded.data, updated_at = now()
                where tt_sales.data is distinct from excluded.data`;
      }
      for (const m of movements) {
        if (!m?.id || !m.shiftId) {
          if (m?.id) rejected.push(String(m.id));
          continue;
        }
        await t`insert into tt_movements (id, device, shift_id, data) values (${m.id}, ${code}, ${m.shiftId}, ${t.json({ ...m, dirty: undefined })})
                on conflict (id) do update set data = excluded.data, updated_at = now() where tt_movements.data is distinct from excluded.data`;
      }
      for (const s of shifts) {
        if (!s?.id || !s.status) {
          if (s?.id) rejected.push(String(s.id));
          continue;
        }
        await t`insert into tt_shifts (id, device, status, data) values (${s.id}, ${s.device ?? code}, ${s.status}, ${t.json({ ...s, dirty: undefined })})
                on conflict (id) do update set status = excluded.status, data = excluded.data, updated_at = now() where tt_shifts.data is distinct from excluded.data`;
      }
      // cortesías: anuladas devuelven el crédito, las de PIN admin suman al contador global
      await syncCourtesySales(t, sales.filter((s) => s?.id && !rejected.includes(String(s.id))));
    });
    return { ok: true, received: { sales: sales.length, movements: movements.length, shifts: shifts.length }, rejected };
  },

  'GET catalog': async () => {
    const db = await ready();
    const [row] = await db`select value from tt_kv where key = 'catalog'`;
    return row?.value ?? { version: 0, products: [], event: null };
  },

  'PUT catalog': async (req) => {
    const b = await body<{ products: any[]; event?: any }>(req);
    if (!Array.isArray(b?.products) || !b.products.length) throw new HttpError(400, 'Carta inválida');
    const db = await ready();
    // la versión la pone el reloj del servidor: gana la última publicación recibida
    const [{ v }] = await db`select (extract(epoch from clock_timestamp()) * 1000)::bigint as v`;
    const value = { version: Number(v), products: b.products, event: b.event ?? null };
    await db`insert into tt_kv (key, value) values ('catalog', ${db.json(value as any)})
      on conflict (key) do update set value = excluded.value, updated_at = now()`;
    return { ok: true, applied: true, version: value.version };
  },

  'GET data': async (_req, url) => {
    const since = url.searchParams.get('since');
    const db = await ready();
    // 10 s de solapamiento para no perder escrituras concurrentes; el cliente deduplica por id
    const from = since ? new Date(new Date(since).getTime() - 10_000) : new Date(0);
    const LIMIT = 5000;
    const [sales, movements, shifts, devices, courtesy] = await Promise.all([
      db`select data, updated_at from tt_sales where updated_at > ${from} order by updated_at limit ${LIMIT}`,
      db`select data from tt_movements where updated_at > ${from}`,
      db`select data from tt_shifts where updated_at > ${from}`,
      db`select id, name, code, last_seen, info->'stock' as stock from tt_devices order by code, name`,
      courtesyStats(db),
    ]);
    // si se cortó por el límite, el cliente sigue pidiendo desde la última fila recibida
    const more = sales.length === LIMIT;
    const cursor = more ? new Date(new Date(sales[sales.length - 1].updated_at).getTime() + 10_000).toISOString() : new Date().toISOString();
    return {
      more,
      now: cursor,
      sales: sales.map((r: any) => r.data),
      movements: movements.map((r: any) => r.data),
      shifts: shifts.map((r: any) => r.data),
      devices,
      courtesy,
    };
  },

  'POST mp/create': async (req) => {
    const b = await body<{ ref: string; amount: number; title?: string }>(req);
    if (!b?.ref || !(b.amount > 0)) throw new HttpError(400, 'Falta ref o monto');
    return mpCreate(b.ref, Math.round(b.amount), b.title ?? 'Consumo en barra');
  },

  'GET mp/status': async (_req, url) => {
    const ref = url.searchParams.get('ref');
    if (!ref) throw new HttpError(400, 'Falta ref');
    return mpStatus(ref);
  },

  'POST mp/mock-pay': async (_req, url) => mockPay(url.searchParams.get('ref') ?? ''),

  'GET orders': async () => {
    const db = await ready();
    // pedidos de las últimas 6 h que siguen pendientes
    const rows = await db`select id, code, total, data, created_at from tt_qr_orders
      where status = 'pending' and created_at > now() - interval '6 hours' order by created_at`;
    return {
      orders: rows.map((r: any) => ({
        id: r.id,
        code: r.code,
        total: r.total,
        createdAt: r.created_at,
        items: r.data.items,
        courtesy: r.data.courtesy ? { name: r.data.courtesy.name, code: r.data.courtesy.code, voucherId: r.data.courtesy.voucherId, redemptionId: r.data.courtesy.redemptionId } : undefined,
      })),
    };
  },

  /** La caja "toma" el pedido al cargarlo: ninguna otra caja lo puede cobrar. */
  'POST orders/claim': async (req) => {
    const b = await body<{ id: string; device?: string }>(req);
    const db = await ready();
    const rows = await db`update tt_qr_orders set status = 'claimed', updated_at = now(), data = data || ${db.json({ claimedBy: b.device ?? null } as any)}
      where id = ${b.id} and status = 'pending' returning id`;
    if (!rows.length) throw new HttpError(409, 'Ese pedido ya lo tomó otra caja o fue cancelado');
    return { ok: true };
  },

  /** Si la caja vacía el pedido sin cobrar, vuelve a la lista. */
  'POST orders/release': async (req) => {
    const b = await body<{ id: string }>(req);
    const db = await ready();
    await db`update tt_qr_orders set status = 'pending', updated_at = now() where id = ${b.id} and status = 'claimed'`;
    return { ok: true };
  },

  /** Cobrado. Idempotente: se puede reintentar sin error. */
  'POST orders/take': async (req) => {
    const b = await body<{ id: string; ticket?: string }>(req);
    const db = await ready();
    const rows = await db.begin(async (t: any) => {
      const r = await t`update tt_qr_orders set status = 'taken', updated_at = now(), data = data || ${t.json({ ticket: b.ticket ?? null } as any)}
        where id = ${b.id} and status in ('pending', 'claimed') returning id`;
      if (r.length) await markDelivered(t, b.id);
      return r;
    });
    if (!rows.length) {
      const [r] = await db`select status from tt_qr_orders where id = ${b.id}`;
      if (r?.status === 'taken') return { ok: true, already: true };
      throw new HttpError(409, 'El pedido fue cancelado');
    }
    return { ok: true };
  },

  'POST orders/cancel': async (req) => {
    const b = await body<{ id: string }>(req);
    const db = await ready();
    await db.begin(async (t: any) => {
      const r = await t`update tt_qr_orders set status = 'cancelled', updated_at = now() where id = ${b.id} and status in ('pending', 'claimed') returning id`;
      if (r.length) await refund(t, { orderIds: [b.id] }); // si era cortesía, vuelve el crédito
    });
    return { ok: true };
  },

  /** Borra ventas/turnos/pedidos de la nube (p. ej. después del ensayo). Mantiene la carta. */
  'POST admin/reset': async (req) => {
    const b = await body<{ confirm?: string }>(req);
    if (b?.confirm !== 'BORRAR') throw new HttpError(400, 'Falta confirmación');
    const db = await ready();
    await db.begin(async (t: any) => {
      await t`truncate tt_sales, tt_movements, tt_shifts, tt_devices, tt_qr_orders, tt_voucher_redemptions, tt_voucher_fails`;
      await t`update tt_vouchers set used = 0, updated_at = now()`; // los códigos quedan, con el cupo entero
    });
    return { ok: true };
  },

  'GET public/menu': async () => {
    const db = await ready();
    const [row] = await db`select value from tt_kv where key = 'catalog'`;
    const cat = row?.value ?? { products: [], event: null };
    return {
      event: cat.event,
      products: (cat.products ?? [])
        .filter((p: any) => p.available && !p.deleted)
        .map((p: any) => ({
          id: p.id,
          name: p.name,
          detail: p.detail,
          category: p.category,
          price: p.price,
          ...(typeof p.priceVaso === 'number' ? { priceVaso: p.priceVaso } : {}),
          ...(p.hours ? { hours: p.hours } : {}),
          sort: p.sort,
          variants: (p.variants ?? []).map((v: any) => v.label).filter(Boolean),
        })),
    };
  },

  'POST public/order': async (req) => {
    const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'local';
    const b = await body<{ items: { productId: string; qty: number; variantLabel?: string }[]; code?: string }>(req);
    if (b?.code) return createCourtesyOrder(req, { code: b.code, items: b.items }, randomCode);
    if (!Array.isArray(b?.items) || !b.items.length) throw new HttpError(400, 'El pedido está vacío');
    if (b.items.length > 30) throw new HttpError(400, 'Pedido demasiado grande');
    const db = await ready();
    const [row] = await db`select value from tt_kv where key = 'catalog'`;
    const products: any[] = row?.value?.products ?? [];
    let total = 0;
    const items = b.items.map((it) => {
      const p = products.find((x) => x.id === it.productId && x.available && !x.deleted);
      const qty = Math.floor(Number(it.qty));
      if (!p) throw new HttpError(409, 'Un producto ya no está disponible. Actualizá la carta.');
      if (p.hours && !inHoursAR(p.hours)) throw new HttpError(409, `${p.name} no está disponible en este horario`);
      if (!(qty >= 1 && qty <= 20)) throw new HttpError(400, 'Cantidad inválida');
      if ((p.variants ?? []).length > 1 && !p.variants.some((v: any) => v.label === it.variantLabel)) throw new HttpError(400, `Elegí una opción para ${p.name}`);
      total += p.price * qty; // el precio lo pone el servidor, no el celular
      return { productId: p.id, name: p.name, qty, unitPrice: p.price, variantLabel: (p.variants ?? []).length > 1 ? it.variantLabel : undefined };
    });
    await expireOld(db);
    // anti-spam: máx. 6 pedidos abiertos por IP y 300 pendientes en total
    const [{ n_ip, n_all }] = await db`select
        count(*) filter (where data->>'ip' = ${ip} and created_at > now() - interval '15 minutes') as n_ip,
        count(*) filter (where status in ('pending', 'claimed')) as n_all
      from tt_qr_orders where created_at > now() - interval '6 hours'`;
    if (Number(n_ip) >= 6) throw new HttpError(429, 'Demasiados pedidos seguidos. Esperá unos minutos o pedí en la barra.');
    if (Number(n_all) >= 300) throw new HttpError(503, 'La barra tiene muchos pedidos pendientes. Pedí directo en la barra.');
    const id = crypto.randomUUID();
    for (let attempt = 0; attempt < 30; attempt++) {
      const code = randomCode();
      // índice único parcial: dos pedidos abiertos nunca comparten código
      const ins = await db`insert into tt_qr_orders (id, code, status, total, data)
        values (${id}, ${code}, 'pending', ${total}, ${db.json({ items, ip } as any)})
        on conflict do nothing returning id`;
      if (ins.length) return { id, code, total, items, status: 'pending' };
    }
    throw new HttpError(503, 'No se pudo generar el código, probá de nuevo');
  },

  'GET public/order': async (_req, url) => {
    const id = url.searchParams.get('id');
    const db = await ready();
    const [r] = await db`select id, code, status, total, data from tt_qr_orders where id = ${id ?? ''}`;
    if (!r) throw new HttpError(404, 'Pedido inexistente');
    // para el cliente "claimed" (en la caja) sigue siendo pendiente
    const courtesy = await courtesyStatusFor(db, r.data);
    return { id: r.id, code: r.code, status: r.status === 'claimed' ? 'pending' : r.status, total: r.total, items: r.data.items, courtesy };
  },
};

Object.assign(routes, voucherRoutes);

const PUBLIC = new Set(['GET health', 'GET public/menu', 'POST public/order', 'GET public/order', ...PUBLIC_VOUCHER_ROUTES]);
const LETTERS = 'ACDEFHJKLMNPRTUVWXY'; // sin letras confusas (B/8, O/0, I/1, S/5…)

function randomCode() {
  const l = LETTERS[Math.floor(Math.random() * LETTERS.length)];
  return l + Math.floor(Math.random() * 100).toString().padStart(2, '0');
}

export async function route(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  const url = new URL(req.url);
  // en Vercel llega reescrito a /api/handler?route=...; local llega /api/...
  const path = (url.searchParams.get('route') ?? url.pathname.replace(/^\/api\/?/, '')).replace(/^\/|\/$/g, '');
  const key = `${req.method} ${path}`;
  const h = routes[key];
  if (!h) return json({ error: `No existe ${key}` }, 404);
  try {
    if (!PUBLIC.has(key)) requireKey(req, key);
    return json(await h(req, url));
  } catch (e: any) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error('[api]', key, e);
    return json({ error: 'Error interno: ' + (e?.message ?? e) }, 500);
  }
}
