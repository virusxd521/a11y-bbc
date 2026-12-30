import { defineConfig } from '@playwright/test';

if (process.argv.some((arg) => arg.includes('live-witnesses'))) {
  process.env.A11Y_BBC_LIVE_WITNESSES = '1';
}
const targetingLiveWitness = process.env.A11Y_BBC_LIVE_WITNESSES === '1';
const externalBaseUrl = process.env.A11Y_BBC_BASE_URL;
const port = Number(process.env.A11Y_BBC_PORT ?? 4173);
const baseURL = externalBaseUrl ?? `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: targetingLiveWitness ? './artifacts/live-witnesses' : './artifacts/witnesses',
  outputDir: './test-results',
  testMatch: '**/*.a11y-bbc.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: targetingLiveWitness ? 60_000 : 30_000,
  reporter: [['list']],
  use: {
    ...(targetingLiveWitness ? {} : { baseURL }),
    headless: true,
    viewport: { width: 1280, height: 720 },
  },
  ...(targetingLiveWitness || externalBaseUrl
    ? {}
    : {
        webServer: {
          command: `npx tsx fixtures/server.ts ${port}`,
          url: `${baseURL}/health`,
          reuseExistingServer: !process.env.CI,
          timeout: 15_000,
        },
      }),
});
