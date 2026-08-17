import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    // Integration tests share one Postgres schema; running files in parallel
    // would have them truncating each other's tables mid-assertion.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.routes.ts', 'src/server.ts'],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 75,
        statements: 80,
        // The paywall and the money path are held to a higher bar
        // (PROJECT_GUIDE.md §9.1).
        'src/modules/payments/**': { lines: 95, functions: 95, branches: 90, statements: 95 },
        'src/modules/entitlements/**': { lines: 95, functions: 95, branches: 90, statements: 95 },
        'src/modules/identity/**': { lines: 95, functions: 95, branches: 90, statements: 95 },
      },
    },
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
      '@config': resolve(__dirname, 'src/config'),
      '@platform': resolve(__dirname, 'src/platform'),
      '@modules': resolve(__dirname, 'src/modules'),
      '@domain': resolve(__dirname, 'src/domain'),

      /**
       * The frontend's own source, for contract tests only.
       *
       * The Zod schemas under `@frontend/payments/gateways/*` are what
       * `payments-web` parses our responses with. Importing them rather than
       * copying them is the entire point: a copy would agree with itself
       * forever while the real client drifted, and the first anyone would know
       * is a blank checkout in production. Nothing under `src/` may use this
       * alias — it exists in the test config and not in tsconfig for that
       * reason.
       */
      '@frontend': resolve(__dirname, '../payments-web/src'),
    },
  },
});
