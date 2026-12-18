/**
 * Conexión opcional con la nube (API en Vercel). La caja NUNCA depende de esto para vender:
 * si no hay red, las ventas se acumulan marcadas "dirty" y se suben cuando vuelve.
 */
import { kvGet, kvSet, uid } from './db';
import { clearDirty, collectDirty, getCatalogVersion, loadAllProducts, replaceProducts, setCatalogVersion } from './store';
import type { Product, Settings } from './types';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function apiUrl(s: Pick<Settings, 'apiBase'>, path: string) {
  return `${(s.apiBase || '').replace(/\/$/, '')}/api/${path}`;
}

export async function api<T = any>(s: Pick<Settings, 'apiBase' | 'apiKey'>, path: string, init: RequestInit & { json?: unknown } = {}, timeoutMs = 10_000): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(apiUrl(s, path), {
      ...init,
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'x-tt-key': s.apiKey, ...(init.headers ?? {}) },
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(r.status, j?.error ?? `Error ${r.status}`);
    return j as T;
  } catch (e: any) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(0, e?.name === 'AbortError' ? 'La nube no respondió (timeout)' : 'Sin conexión con la nube');
  } finally {
    clearTimeout(timer);
  }
}

export async function deviceId(): Promise<string> {
  let id = await kvGet<string>('deviceId');
  if (!id) {
    id = uid();
    await kvSet('deviceId', id);
  }
  return id;
}

export interface SyncResult {
  sent: number;
  pending: number;
  catalogUpdated: boolean;
  event?: Partial<Settings>;
}

const BATCH = 400;

/** Sube lo pendiente y baja la carta si hay una versión más nueva. */
export async function syncNow(s: Settings): Promise<SyncResult> {
  const id = await deviceId();
  const dirty = await collectDirty();
  let sent = 0;
  // turnos primero, después movimientos y ventas, en lotes
  const queue = [
    ...dirty.shifts.map((x) => ['shifts', x] as const),
    ...dirty.movements.map((x) => ['movements', x] as const),
    ...dirty.sales.map((x) => ['sales', x] as const),
  ];
  for (let i = 0; i < queue.length; i += BATCH) {
    const chunk = queue.slice(i, i + BATCH);
    const batch = { sales: [] as any[], movements: [] as any[], shifts: [] as any[] };
    for (const [k, row] of chunk) batch[k].push(row);
    const r = await api<{ rejected?: string[] }>(s, 'sync', { method: 'POST', json: { device: { id, name: s.deviceName, code: s.deviceCode }, ...batch } });
    const bad = new Set(r.rejected ?? []);
    await clearDirty({
      sales: batch.sales.filter((x) => !bad.has(x.id)),
      movements: batch.movements.filter((x) => !bad.has(x.id)),
      shifts: batch.shifts.filter((x) => !bad.has(x.id)),
    });
    sent += chunk.length;
  }
  const remaining = await collectDirty();
  // si un cambio de carta (precio, agotado) no se pudo publicar, se publica antes de bajar nada
  if (await kvGet<boolean>('catalogDirty')) {
    await pushCatalog(s);
    return { sent, pending: remaining.sales.length + remaining.movements.length + remaining.shifts.length, catalogUpdated: false };
  }
  const { updated, event } = await pullCatalog(s);
  return { sent, pending: remaining.sales.length + remaining.movements.length + remaining.shifts.length, catalogUpdated: updated, event };
}

export async function pullCatalog(s: Settings): Promise<{ updated: boolean; event?: Partial<Settings> }> {
  const cat = await api<{ version: number; products: Product[]; event?: Partial<Settings> | null }>(s, 'catalog');
  const local = await getCatalogVersion();
  if (cat.version > local && cat.products.length) {
    await replaceProducts(cat.products, cat.version);
    return { updated: true, event: cat.event ?? undefined };
  }
  return { updated: false };
}

export async function pushCatalog(s: Settings): Promise<boolean> {
  const products = await loadAllProducts();
  await kvSet('catalogDirty', true); // queda marcado hasta que el servidor confirme
  const r = await api<{ applied: boolean; version: number }>(s, 'catalog', {
    method: 'PUT',
    json: { products, event: { eventName: s.eventName, eventSubtitle: s.eventSubtitle, barName: s.barName } },
  });
  await setCatalogVersion(r.version);
  await kvSet('catalogDirty', false);
  return r.applied;
}

export interface QrOrder {
  id: string;
  code: string;
  total: number;
  createdAt: string;
  items: { productId: string; name: string; qty: number; unitPrice: number; variantLabel?: string }[];
}

export interface MpOAuthStatus {
  configured: boolean;
  connected: boolean;
  source: 'oauth' | 'env' | 'mock' | 'none';
  account?: {
    userId?: string;
    nickname?: string;
    email?: string;
    connectedAt: string;
    expiresAt: string;
  };
}

export const mpOAuthStatus = (s: Pick<Settings, 'apiBase' | 'apiKey'>) => api<MpOAuthStatus>(s, 'mp/oauth/status');

export const mpOAuthStart = (s: Pick<Settings, 'apiBase' | 'apiKey'>, returnTo = '/') =>
  api<{ url: string }>(s, 'mp/oauth/start', { method: 'POST', json: { returnTo } });

export const mpOAuthDisconnect = (s: Pick<Settings, 'apiBase' | 'apiKey'>) =>
  api<{ ok: true }>(s, 'mp/oauth/disconnect', { method: 'POST' });
