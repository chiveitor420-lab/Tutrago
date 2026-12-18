import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const kvStore = new Map<string, any>();

vi.mock('./db.js', () => {
  class HttpError extends Error {
    constructor(public status: number, message: string) {
      super(message);
    }
  }
  const sqlTag = async (strings: TemplateStringsArray, ...values: any[]) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim().toLowerCase();
    if (q.startsWith('select value from tt_kv where key =')) {
      const key = String(values[0]);
      return kvStore.has(key) ? [{ value: kvStore.get(key) }] : [];
    }
    if (q.startsWith('insert into tt_kv')) {
      const key = String(values[0]);
      const rawVal = values[1]?.__json ?? values[1];
      kvStore.set(key, rawVal);
      return [];
    }
    if (q.startsWith('delete from tt_kv where key = ? returning value')) {
      const key = String(values[0]);
      if (!kvStore.has(key)) return [];
      const value = kvStore.get(key);
      kvStore.delete(key);
      return [{ value }];
    }
    if (q.startsWith('delete from tt_kv where key = ?')) {
      kvStore.delete(String(values[0]));
      return [];
    }
    if (q.startsWith('delete from tt_kv where key like')) {
      return [];
    }
    return [];
  };
  (sqlTag as any).json = (v: any) => ({ __json: structuredClone(v) });
  return {
    HttpError,
    dbUrl: () => 'postgres://mock/tt',
    ready: async () => sqlTag,
    sql: () => sqlTag,
    closeDb: async () => {},
  };
});

import { decryptTokens, encryptTokens } from './mp.js';
import { route } from './router.js';

const KEY = 'test-pos-key';
const call = async (method: string, path: string, body?: unknown, key: string | null = KEY) => {
  const r = await route(
    new Request(`https://tutrago-pos.vercel.app/api/${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(key ? { 'x-tt-key': key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  );
  const text = await r.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: r.status, headers: r.headers, body: parsed };
};

describe('Mercado Pago OAuth 2.0 multi-evento', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    kvStore.clear();
    process.env.DATABASE_URL = 'postgres://mock/tt';
    process.env.POS_API_KEY = KEY;
    process.env.MP_CLIENT_ID = '130960318545961';
    process.env.MP_CLIENT_SECRET = 'secret-test-value';
    process.env.MP_TOKEN_ENCRYPTION_KEY = 'aes-secret-key-for-tests';
    delete process.env.MP_ACCESS_TOKEN;
    delete process.env.MP_MOCK;
    delete process.env.MP_REDIRECT_URI;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('cifra y descifra tokens con AES-256-GCM y rechaza manipulación', () => {
    const enc = encryptTokens({
      accessToken: 'APP_USR-secret-token-123',
      refreshToken: 'TG-refresh-456',
      expiresAt: Date.now() + 3600_000,
      userId: '999',
    });
    expect(enc.ct).not.toContain('APP_USR-secret-token-123');
    const dec = decryptTokens(enc);
    expect(dec.accessToken).toBe('APP_USR-secret-token-123');
    expect(dec.refreshToken).toBe('TG-refresh-456');
    expect(() => decryptTokens({ ...enc, tag: Buffer.alloc(16, 1).toString('base64') })).toThrow();
  });

  it('flujo completo OAuth: start -> callback anti-CSRF -> status -> cobro -> disconnect', async () => {
    // 1. Sin auth devuelve 401 en start/status/disconnect
    expect((await call('POST', 'mp/oauth/start', {}, null)).status).toBe(401);

    // 2. Iniciar OAuth genera URL con state CSRF
    const start = await call('POST', 'mp/oauth/start', { returnTo: '/' });
    expect(start.status).toBe(200);
    const authUrl = new URL(start.body.url);
    expect(authUrl.origin + authUrl.pathname).toBe('https://auth.mercadopago.com/authorization');
    expect(authUrl.searchParams.get('client_id')).toBe('130960318545961');
    expect(authUrl.searchParams.get('redirect_uri')).toBe('https://tutrago-pos.vercel.app/api/mp/oauth/callback');
    const state = authUrl.searchParams.get('state')!;
    expect(state).toMatch(/^[a-f0-9]{48}$/);

    // 3. State inválido redirige con error
    const badCb = await call('GET', 'mp/oauth/callback?code=abc&state=invalid', undefined, null);
    expect(badCb.status).toBe(302);
    expect(badCb.headers.get('location')).toContain('mp_oauth=error');

    // 4. Mock API MP para callback + /users/me + /checkout/preferences
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://api.mercadopago.com/oauth/token') {
        const body = JSON.parse(String(init?.body));
        expect(body.grant_type).toBe('authorization_code');
        expect(body.code).toBe('TG-AUTH-CODE');
        return new Response(
          JSON.stringify({
            access_token: 'APP_USR-org-access-token',
            refresh_token: 'TG-org-refresh-token',
            expires_in: 15552000,
            user_id: 777888,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://api.mercadopago.com/users/me') {
        return new Response(JSON.stringify({ nickname: 'VOYANT_BARRA', email: 'barra@voyant.ar' }), { status: 200 });
      }
      if (url === 'https://api.mercadopago.com/checkout/preferences') {
        expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer APP_USR-org-access-token');
        return new Response(JSON.stringify({ id: 'pref-1', init_point: 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=pref-1' }), {
          status: 201,
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as any;

    const okCb = await call('GET', `mp/oauth/callback?code=TG-AUTH-CODE&state=${state}`, undefined, null);
    expect(okCb.status).toBe(302);
    expect(okCb.headers.get('location')).toBe('/?mp_oauth=ok');

    // No se permite reusar el mismo state (CSRF one-time)
    const replayCb = await call('GET', `mp/oauth/callback?code=TG-AUTH-CODE&state=${state}`, undefined, null);
    expect(replayCb.status).toBe(302);
    expect(replayCb.headers.get('location')).toContain('mp_oauth=error');

    // 5. Status & health reflejan cuenta conectada y tokens cifrados en tt_kv
    expect(JSON.stringify(kvStore.get('mp_oauth'))).not.toContain('APP_USR-org-access-token');
    const st = await call('GET', 'mp/oauth/status');
    expect(st.body).toMatchObject({
      configured: true,
      connected: true,
      source: 'oauth',
      account: { userId: '777888', nickname: 'VOYANT_BARRA', email: 'barra@voyant.ar' },
    });
    const health = await call('GET', 'health', undefined, null);
    expect(health.body).toMatchObject({ ok: true, mp: true, mpOAuthConfigured: true });

    // 6. Crear cobro usa el token OAuth del organizador (incluso si existe MP_ACCESS_TOKEN en env)
    process.env.MP_ACCESS_TOKEN = 'APP_USR-fallback-should-not-win';
    const pref = await call('POST', 'mp/create', { ref: 'ref-oauth-1', amount: 12000, title: 'Gin Tonic' });
    expect(pref.status).toBe(200);
    expect(pref.body.preferenceId).toBe('pref-1');

    // 7. Desconectar limpia tt_kv['mp_oauth']
    delete process.env.MP_ACCESS_TOKEN;
    const disc = await call('POST', 'mp/oauth/disconnect');
    expect(disc.status).toBe(200);
    expect((await call('GET', 'mp/oauth/status')).body).toMatchObject({ configured: true, connected: false, source: 'none' });
    expect((await call('GET', 'health', undefined, null)).body.mp).toBe(false);
  });

  it('renueva automáticamente el access_token por refresh_token cuando está próximo a vencer', async () => {
    const enc = encryptTokens({
      accessToken: 'APP_USR-old-token',
      refreshToken: 'TG-old-refresh',
      expiresAt: Date.now() + 60_000, // < 10 min => dispara refresh
      userId: '777888',
    });
    kvStore.set('mp_oauth', {
      v: 1,
      ...enc,
      account: { userId: '777888', nickname: 'VOYANT_BARRA', connectedAt: new Date().toISOString(), expiresAt: new Date().toISOString() },
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://api.mercadopago.com/oauth/token') {
        const body = JSON.parse(String(init?.body));
        expect(body.grant_type).toBe('refresh_token');
        expect(body.refresh_token).toBe('TG-old-refresh');
        return new Response(
          JSON.stringify({
            access_token: 'APP_USR-fresh-token',
            refresh_token: 'TG-fresh-refresh',
            expires_in: 15552000,
          }),
          { status: 200 }
        );
      }
      if (url === 'https://api.mercadopago.com/checkout/preferences') {
        expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer APP_USR-fresh-token');
        return new Response(JSON.stringify({ id: 'pref-refreshed', init_point: 'https://mp.com/refreshed' }), { status: 201 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as any;

    const res = await call('POST', 'mp/create', { ref: 'ref-refresh-1', amount: 8000 });
    expect(res.status).toBe(200);
    expect(res.body.preferenceId).toBe('pref-refreshed');
    const saved = decryptTokens(kvStore.get('mp_oauth'));
    expect(saved.accessToken).toBe('APP_USR-fresh-token');
    expect(saved.refreshToken).toBe('TG-fresh-refresh');
  });
});
