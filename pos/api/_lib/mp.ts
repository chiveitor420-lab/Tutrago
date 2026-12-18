/**
 * Cobro con Mercado Pago vía Checkout Pro + OAuth 2.0 multi-evento:
 * - Cada organizador conecta su propia cuenta desde Ajustes ("Conectar cuenta de Mercado Pago").
 * - Los tokens OAuth se guardan cifrados (AES-256-GCM) en `tt_kv` ('mp_oauth') y se renuevan
 *   automáticamente antes de vencer.
 * - Mantiene compatibilidad hacia atrás con `MP_ACCESS_TOKEN` fijo y `MP_MOCK=1`.
 *
 * Variables en servidor:
 *   MP_CLIENT_ID             (App ID plataforma TuTrago)
 *   MP_CLIENT_SECRET         (Client Secret plataforma TuTrago)
 *   MP_REDIRECT_URI          (opcional; default `${origin}/api/mp/oauth/callback`)
 *   MP_TOKEN_ENCRYPTION_KEY  (opcional; si falta se deriva de POS_API_KEY)
 *   MP_ACCESS_TOKEN          (opcional; token fijo heredado)
 *   MP_MOCK=1                (opcional; simula pagos localmente)
 */
import crypto from 'node:crypto';
import { HttpError, dbUrl, ready } from './db.js';

const API = 'https://api.mercadopago.com';
const AUTH_URL = 'https://auth.mercadopago.com/authorization';
const KV_OAUTH_KEY = 'mp_oauth';
const KV_STATE_PREFIX = 'mp_oauth_state:';
const STATE_TTL_MS = 10 * 60_000;
const REFRESH_MARGIN_MS = 10 * 60_000;

const mock = new Map<string, { amount: number; paid: boolean }>();

export interface MpOAuthAccount {
  userId?: string;
  nickname?: string;
  email?: string;
  connectedAt: string;
  expiresAt: string;
}

interface StoredMpOAuth {
  v: 1;
  iv: string;
  tag: string;
  ct: string;
  account: MpOAuthAccount;
}

interface DecryptedMpTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  userId?: string;
}

export interface MpOAuthStatus {
  configured: boolean;
  connected: boolean;
  source: 'oauth' | 'env' | 'mock' | 'none';
  account?: MpOAuthAccount;
}

export const isMock = () => process.env.MP_MOCK === '1';

export function isOAuthConfigured(): boolean {
  return !!(process.env.MP_CLIENT_ID?.trim() && process.env.MP_CLIENT_SECRET?.trim());
}

function oauthCreds() {
  const clientId = process.env.MP_CLIENT_ID?.trim();
  const clientSecret = process.env.MP_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new HttpError(503, 'Faltan MP_CLIENT_ID y MP_CLIENT_SECRET en el servidor');
  }
  return { clientId, clientSecret };
}

function deriveAesKey(): Buffer {
  const raw = process.env.MP_TOKEN_ENCRYPTION_KEY?.trim() || process.env.POS_API_KEY?.trim();
  if (!raw) {
    throw new HttpError(503, 'Falta clave de cifrado (MP_TOKEN_ENCRYPTION_KEY o POS_API_KEY)');
  }
  return crypto.scryptSync(raw, 'tutrago-pos-mp-oauth-v1', 32);
}

export function encryptTokens(payload: DecryptedMpTokens): { iv: string; tag: string; ct: string } {
  const key = deriveAesKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { iv: iv.toString('base64'), tag: tag.toString('base64'), ct: ct.toString('base64') };
}

export function decryptTokens(enc: { iv: string; tag: string; ct: string }): DecryptedMpTokens {
  const key = deriveAesKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(enc.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(enc.tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(enc.ct, 'base64')), decipher.final()]);
  return JSON.parse(plain.toString('utf8')) as DecryptedMpTokens;
}

export function resolveRedirectUri(origin: string): string {
  const configured = process.env.MP_REDIRECT_URI?.trim();
  if (configured) return configured;
  return `${origin.replace(/\/$/, '')}/api/mp/oauth/callback`;
}

export function sanitizeReturnTo(returnTo?: string): string {
  if (!returnTo || !returnTo.startsWith('/') || returnTo.startsWith('//')) return '/';
  return returnTo;
}

async function readStoredOAuth(): Promise<StoredMpOAuth | null> {
  if (!dbUrl()) return null;
  const db = await ready();
  const [row] = await db`select value from tt_kv where key = ${KV_OAUTH_KEY}`;
  if (!row?.value || typeof row.value !== 'object') return null;
  const val = row.value as StoredMpOAuth;
  if (!val.ct || !val.iv || !val.tag) return null;
  return val;
}

async function saveStoredOAuth(tokens: DecryptedMpTokens, account: MpOAuthAccount): Promise<void> {
  const db = await ready();
  const enc = encryptTokens(tokens);
  const value: StoredMpOAuth = { v: 1, ...enc, account };
  await db`insert into tt_kv (key, value) values (${KV_OAUTH_KEY}, ${db.json(value as any)})
    on conflict (key) do update set value = excluded.value, updated_at = now()`;
}

export async function mpOAuthStart(origin: string, returnTo?: string): Promise<{ url: string }> {
  const { clientId } = oauthCreds();
  const redirectUri = resolveRedirectUri(origin);
  const state = crypto.randomBytes(24).toString('hex');
  const db = await ready();
  const statePayload = {
    createdAt: Date.now(),
    expiresAt: Date.now() + STATE_TTL_MS,
    returnTo: sanitizeReturnTo(returnTo),
    redirectUri,
  };
  await db`insert into tt_kv (key, value) values (${KV_STATE_PREFIX + state}, ${db.json(statePayload as any)})
    on conflict (key) do update set value = excluded.value, updated_at = now()`;
  // Limpieza oportunista de states vencidos (> 1 hora)
  await db`delete from tt_kv where key like ${KV_STATE_PREFIX + '%'} and updated_at < now() - interval '1 hour'`.catch(() => {});

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    platform_id: 'mp',
    state,
    redirect_uri: redirectUri,
  });
  return { url: `${AUTH_URL}?${params.toString()}` };
}

export async function mpOAuthCallback(code: string, state: string): Promise<{ account: MpOAuthAccount; returnTo: string }> {
  if (!code || !state) throw new HttpError(400, 'Faltan parámetros de autorización (code/state)');
  const { clientId, clientSecret } = oauthCreds();
  const db = await ready();
  const stateKey = KV_STATE_PREFIX + state;
  const rows = await db`delete from tt_kv where key = ${stateKey} returning value`;
  const savedState = rows[0]?.value as { expiresAt?: number; returnTo?: string; redirectUri?: string } | undefined;
  if (!savedState) throw new HttpError(400, 'Sesión OAuth inválida o ya utilizada');
  if (typeof savedState.expiresAt === 'number' && Date.now() > savedState.expiresAt) {
    throw new HttpError(400, 'La autorización expiró. Intentá conectar de nuevo.');
  }

  const redirectUri = savedState.redirectUri || process.env.MP_REDIRECT_URI?.trim();
  if (!redirectUri) throw new HttpError(400, 'Falta redirect_uri');

  const body: Record<string, unknown> = {
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  };
  if (process.env.MP_OAUTH_TEST_TOKEN === '1') body.test_token = true;

  const r = await fetch(`${API}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j?.access_token) {
    throw new HttpError(502, `Mercado Pago OAuth: ${j?.message || j?.error_description || r.status}`);
  }

  const expiresInSec = Number(j.expires_in) || 15552000; // 180 días default MP
  const expiresAtMs = Date.now() + expiresInSec * 1000;
  const userId = j.user_id ? String(j.user_id) : undefined;

  let nickname: string | undefined;
  let email: string | undefined;
  try {
    const me = await fetch(`${API}/users/me`, { headers: { Authorization: `Bearer ${j.access_token}` } });
    if (me.ok) {
      const mj: any = await me.json().catch(() => ({}));
      nickname = mj?.nickname || [mj?.first_name, mj?.last_name].filter(Boolean).join(' ') || undefined;
      email = mj?.email || undefined;
    }
  } catch {
    /* opcional: no bloquea la conexión */
  }

  const account: MpOAuthAccount = {
    userId,
    nickname,
    email,
    connectedAt: new Date().toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
  };

  await saveStoredOAuth(
    {
      accessToken: String(j.access_token),
      refreshToken: String(j.refresh_token ?? ''),
      expiresAt: expiresAtMs,
      userId,
    },
    account
  );

  return { account, returnTo: sanitizeReturnTo(savedState.returnTo) };
}

export async function mpOAuthStatus(): Promise<MpOAuthStatus> {
  const configured = isOAuthConfigured();
  if (isMock()) return { configured, connected: true, source: 'mock' };
  const stored = await readStoredOAuth();
  if (stored) {
    return { configured, connected: true, source: 'oauth', account: stored.account };
  }
  if (process.env.MP_ACCESS_TOKEN?.trim()) {
    return { configured, connected: true, source: 'env' };
  }
  return { configured, connected: false, source: 'none' };
}

export async function mpOAuthDisconnect(): Promise<{ ok: true }> {
  const db = await ready();
  await db`delete from tt_kv where key = ${KV_OAUTH_KEY}`;
  return { ok: true };
}

export async function isMpReady(): Promise<boolean> {
  if (isMock() || !!process.env.MP_ACCESS_TOKEN?.trim()) return true;
  try {
    const stored = await readStoredOAuth();
    return !!stored;
  } catch {
    return false;
  }
}

async function refreshOAuthTokens(stored: StoredMpOAuth, dec: DecryptedMpTokens): Promise<string> {
  if (!dec.refreshToken || !isOAuthConfigured()) return dec.accessToken;
  const { clientId, clientSecret } = oauthCreds();
  const r = await fetch(`${API}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: dec.refreshToken,
    }),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j?.access_token) {
    // Si aún no venció por completo el token actual, lo intentamos usar antes de fallar
    if (Date.now() < dec.expiresAt) return dec.accessToken;
    throw new HttpError(502, `No se pudo renovar Mercado Pago OAuth: ${j?.message || r.status}. Reconectá la cuenta en Ajustes.`);
  }
  const expiresInSec = Number(j.expires_in) || 15552000;
  const nextExpiresAt = Date.now() + expiresInSec * 1000;
  const nextTokens: DecryptedMpTokens = {
    accessToken: String(j.access_token),
    refreshToken: String(j.refresh_token || dec.refreshToken),
    expiresAt: nextExpiresAt,
    userId: j.user_id ? String(j.user_id) : dec.userId,
  };
  await saveStoredOAuth(nextTokens, {
    ...stored.account,
    expiresAt: new Date(nextExpiresAt).toISOString(),
  });
  return nextTokens.accessToken;
}

export async function resolveAccessToken(): Promise<string> {
  const stored = await readStoredOAuth().catch(() => null);
  if (stored) {
    const dec = decryptTokens(stored);
    if (Date.now() >= dec.expiresAt - REFRESH_MARGIN_MS) {
      return refreshOAuthTokens(stored, dec);
    }
    return dec.accessToken;
  }
  const envToken = process.env.MP_ACCESS_TOKEN?.trim();
  if (envToken) return envToken;
  throw new HttpError(503, 'Mercado Pago no conectado. Conectá una cuenta desde Ajustes.');
}

export async function mpCreate(ref: string, amount: number, title: string) {
  if (isMock()) {
    mock.set(ref, { amount, paid: false });
    return { ref, amount, url: `https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=MOCK-${ref}`, mock: true };
  }
  const accessToken = await resolveAccessToken();
  const expires = new Date(Date.now() + 10 * 60_000).toISOString();
  const r = await fetch(`${API}/checkout/preferences`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', 'X-Idempotency-Key': ref },
    body: JSON.stringify({
      items: [{ id: ref, title, quantity: 1, unit_price: amount, currency_id: 'ARS' }],
      external_reference: ref,
      expires: true,
      expiration_date_to: expires,
      payment_methods: { installments: 1 },
      statement_descriptor: 'TUTRAGO',
    }),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, `Mercado Pago: ${j?.message ?? r.status}`);
  return { ref, amount, url: j.init_point as string, preferenceId: j.id as string };
}

export async function mpStatus(ref: string): Promise<{ status: 'pending' | 'approved' | 'rejected'; paymentId?: string; amount?: number }> {
  if (isMock()) {
    const m = mock.get(ref);
    if (!m) throw new HttpError(404, 'Cobro inexistente');
    return m.paid ? { status: 'approved', paymentId: `MOCK${ref.slice(0, 6)}`, amount: m.amount } : { status: 'pending' };
  }
  const accessToken = await resolveAccessToken();
  const r = await fetch(`${API}/v1/payments/search?external_reference=${encodeURIComponent(ref)}&sort=date_created&criteria=desc`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, `Mercado Pago: ${j?.message ?? r.status}`);
  const results: any[] = j.results ?? [];
  const ok = results.find((p) => p.status === 'approved');
  if (ok) return { status: 'approved', paymentId: String(ok.id), amount: ok.transaction_amount };
  if (results.length && results.every((p) => p.status === 'rejected' || p.status === 'cancelled')) return { status: 'rejected' };
  return { status: 'pending' };
}

export function mockPay(ref: string) {
  if (!isMock()) throw new HttpError(404, 'No disponible');
  const m = mock.get(ref);
  if (!m) throw new HttpError(404, 'Cobro inexistente');
  m.paid = true;
  return { ok: true };
}
