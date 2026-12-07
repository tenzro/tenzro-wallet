import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { testTimeout: 120000, environment: 'node', include: ['test/**/*.test.ts'] },
});
