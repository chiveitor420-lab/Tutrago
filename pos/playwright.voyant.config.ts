import { defineConfig } from '@playwright/test';

const remote = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: 'e2e',
  testMatch: 'voyant.spec.ts',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: remote ?? 'http://localhost:4173',
    channel: 'chrome',
    viewport: { width: 1366, height: 768 },
  },
  webServer: remote
    ? undefined
    : [
        {
          command: 'npx vite build && npx vite preview --port 4173 --strictPort',
          url: 'http://localhost:4173',
          reuseExistingServer: false,
          timeout: 60_000,
        },
      ],
});
