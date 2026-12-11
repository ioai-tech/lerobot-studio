import path from 'node:path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';
import { radixReact19CompatPlugin } from './scripts/vite/radixReact19CompatPlugin.ts';

const smokeTests = [
  'tests/browser/browser-compatibility.browser.spec.tsx',
  'tests/browser/frontend-experience.browser.spec.tsx',
  'tests/browser/read-only-episodes.browser.spec.tsx',
  // Focus recovery differs by engine (Chromium: focusout; Firefox: the MutationObserver).
  'tests/browser/focus-recovery.browser.spec.tsx',
  'tests/browser/ui-primitives.browser.spec.tsx',
];
const supportedBrowsers = ['chromium', 'firefox'] as const;
const requestedBrowser = process.env.VITEST_BROWSER;
if (
  requestedBrowser &&
  !supportedBrowsers.includes(requestedBrowser as (typeof supportedBrowsers)[number])
) {
  throw new Error(`Unsupported VITEST_BROWSER value: ${requestedBrowser}`);
}
const browserInstances = (
  requestedBrowser
    ? [requestedBrowser as (typeof supportedBrowsers)[number]]
    : [...supportedBrowsers]
).map((browser) => ({ browser }));

export default defineConfig({
  plugins: [radixReact19CompatPlugin(), react(), tailwindcss()],
  publicDir: false,
  // parquet-wasm is imported only by the worker modules, which the start-up
  // dependency scan does not reach. Without this, its first use re-optimizes
  // and reloads the dev server mid-session (a test file then fails to import).
  optimizeDeps: {
    include: ['parquet-wasm'],
    rolldownOptions: { plugins: [radixReact19CompatPlugin()] },
  },
  server: { fs: { allow: [path.resolve(import.meta.dirname)] } },
  resolve: {
    alias: {
      '@/workers/workerManager': path.resolve(
        import.meta.dirname,
        './src/platform/workers/workerManager.ts',
      ),
      '@/workers/wasmUrl': path.resolve(import.meta.dirname, './src/platform/workers/wasmUrl.ts'),
      '@/core': path.resolve(import.meta.dirname, './src/core/index.ts'),
      '@/platform': path.resolve(import.meta.dirname, './src/platform/index.ts'),
      '@/ui': path.resolve(import.meta.dirname, './src/ui/index.ts'),
      'react-i18next': path.resolve(import.meta.dirname, './src/react/i18n/reactI18nextCompat.ts'),
      '@': path.resolve(import.meta.dirname, './src/react'),
    },
  },
  test: {
    include: smokeTests,
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      instances: browserInstances,
    },
    reporters: ['default'],
  },
});
