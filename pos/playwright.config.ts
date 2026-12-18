import { defineConfig } from '@playwright/test';

// E2E_BASE_URL=https://... corre contra un deploy real (sin levantar servidores locales)
const remote = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: remote ?? 'http://localhost:4173',
    channel: 'chrome',
    viewport: { width: 1366, height: 768 },
    acceptDownloads: true,
  },
  testIgnore: remote ? undefined : ['**/prod-smoke.spec.ts'],
  webServer: remote ? undefined : [
    {
      // API local contra el Postgres de pruebas (docker: tutrago-pos-testdb en :54329), MP simulado
      command:
        'docker exec tutrago-pos-testdb psql -q -U postgres -d tt -c "drop table if exists tt_sales, tt_movements, tt_shifts, tt_devices, tt_kv, tt_qr_orders, tt_courtesy_config, tt_vouchers, tt_voucher_redemptions, tt_voucher_fails" && npx tsx server/dev-api.ts',
      url: 'http://localhost:8787/api/health',
      reuseExistingServer: false,
      env: { DATABASE_URL: 'postgres://postgres:tt@localhost:54329/tt', POS_API_KEY: 'e2e-key', MP_MOCK: '1', API_PORT: '8787' },
    },
    { command: 'npx vite build && npx vite preview --port 4173 --strictPort', url: 'http://localhost:4173', reuseExistingServer: false, timeout: 60_000 },
    { command: 'rm -f test-results/bridge.bin; mkdir -p test-results; node bridge/print-bridge.mjs --file test-results/bridge.bin', url: 'http://localhost:9123/status', reuseExistingServer: false },
  ],
});
