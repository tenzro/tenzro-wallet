import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'pair.spec.ts',
  workers: 1,
  reporter: [['list']],
  outputDir: '../../test-results',
  use: { baseURL: 'http://localhost:4173', screenshot: 'only-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: { command: 'node serve.mjs 4173 127.0.0.1', cwd: '.', url: 'http://localhost:4173/', reuseExistingServer: true },
});
