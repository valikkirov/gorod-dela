import { defineConfig } from '@playwright/test';
const baseURL = 'http://127.0.0.1:4190';
export default defineConfig({
  testDir: './e2e', testMatch: '**/yandex.e2e.mjs', timeout: 90000, workers: 1,
  reporter: 'list',
  use: { baseURL, serviceWorkers: 'block', launchOptions: { executablePath: process.env.PW_CHROMIUM }, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: { command: 'npm run preview -- --host 127.0.0.1 --port 4190 --strictPort --outDir dist-yandex', url: baseURL, reuseExistingServer: false },
});
