import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts/,
  timeout: 180_000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.API_URL ?? 'http://api:3000',
    viewport: { width: 1400, height: 900 },
    screenshot: 'only-on-failure',
    // conspectus.localhost is a secure context by name (needed for service workers, ADR 0024); map it to the API container.
    launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--host-resolver-rules=MAP conspectus.localhost api'] },
  },
});
