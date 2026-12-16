import postgres from 'postgres';

let client: ReturnType<typeof postgres> | null = null;
let migrated: Promise<void> | null = null;

export function dbUrl(): string | undefined {
  // Neon (Vercel Marketplace) expone DATABASE_URL / POSTGRES_URL; Supabase también sirve.
  return process.env.DATABASE_URL || process.env.POSTGRES_URL;
}

export function sql() {
  const url = dbUrl();
  if (!url) throw new HttpError(503, 'Base de datos no configurada (falta DATABASE_URL)');
  if (!client) {
    client = postgres(url, {
      max: 3,
      idle_timeout: 20,
      connect_timeout: 10,
      prepare: false, // compatible con poolers (Neon / Supabase pgbouncer)
      ssl: /localhost|127\.0\.0\.1/.test(url) ? false : 'require',
      onnotice: () => {},
    });
  }
  return client;
}

export async function ready() {
  const db = sql();
  migrated ??= (async () => {
    await db.unsafe(`
      create table if not exists tt_sales (
        id text primary key, device text, shift_id text, ticket_no int, created_at timestamptz,
        method text, total int, voided boolean default false, data jsonb not null,
        updated_at timestamptz not null default now());
      create index if not exists tt_sales_updated on tt_sales(updated_at);
      create table if not exists tt_movements (
        id text primary key, device text, shift_id text, data jsonb not null,
        updated_at timestamptz not null default now());
      create table if not exists tt_shifts (
        id text primary key, device text, status text, data jsonb not null,
        updated_at timestamptz not null default now());
      create table if not exists tt_devices (
        id text primary key, name text, code text, last_seen timestamptz not null default now(), info jsonb);
      create table if not exists tt_kv (key text primary key, value jsonb not null, updated_at timestamptz not null default now());
      create table if not exists tt_qr_orders (
        id text primary key, code text not null, status text not null, total int not null,
        data jsonb not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
      create index if not exists tt_qr_status on tt_qr_orders(status, created_at);
      create unique index if not exists tt_qr_open_code on tt_qr_orders(code) where status in ('pending', 'claimed');
    `);
  })().catch((e) => {
    migrated = null;
    throw e;
  });
  await migrated;
  return db;
}

/** Sólo para tests. */
export async function closeDb() {
  await client?.end({ timeout: 1 });
  client = null;
  migrated = null;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
