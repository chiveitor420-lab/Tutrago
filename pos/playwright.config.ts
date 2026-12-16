import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:4173',
    channel: 'chrome',
    viewport: { width: 1366, height: 768 },
    acceptDownloads: true,
  },
  webServer: [
    { command: 'npx vite build && npx vite preview --port 4173 --strictPort', url: 'http://localhost:4173', reuseExistingServer: false, timeout: 60_000 },
    { command: 'rm -f test-results/bridge.bin; mkdir -p test-results; node bridge/print-bridge.mjs --file test-results/bridge.bin', url: 'http://localhost:9123/status', reuseExistingServer: false },
  ],
});
