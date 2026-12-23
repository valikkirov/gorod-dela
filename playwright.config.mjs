import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:4187';
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.mjs',
  testIgnore: '**/yandex.e2e.mjs',
  timeout: 120000,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    serviceWorkers: 'block',
    actionTimeout: 9000,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    launchOptions: { executablePath: process.env.PW_CHROMIUM },
  },
  webServer: [
    {
      command: 'npm run preview -- --host 127.0.0.1 --port 4187 --strictPort --outDir .qa/web',
      url: baseURL,
      reuseExistingServer: false,
    },
    {
      command: 'npm run preview -- --host 127.0.0.1 --port 4188 --strictPort --outDir .qa/vk',
      url: 'http://127.0.0.1:4188',
      reuseExistingServer: false,
    },
  ],
});
