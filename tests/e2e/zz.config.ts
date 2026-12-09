import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: '.', testMatch: 'zz-shots.spec.ts', timeout: 240_000, workers: 1, reporter: [['list']], use: { launchOptions: { executablePath: '/home/hilarl/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell' }, baseURL: 'https://wallet.tenzro.com' } });
