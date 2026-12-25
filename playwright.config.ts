import net from 'node:net';
import { defineConfig, devices } from '@playwright/test';

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close((error) => {
        if (error) reject(error);
        else if (address && typeof address === 'object') resolve(address.port);
        else reject(new Error('Could not allocate an integration test port.'));
      });
    });
  });
}

const port = process.env.DROIDEX_INTEGRATION_PORT ?? String(await freePort());
if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65_535) {
  throw new Error('DROIDEX_INTEGRATION_PORT must be an integer TCP port from 1 through 65535.');
}
process.env.DROIDEX_INTEGRATION_PORT = port;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/integration',
  globalSetup: './tools/test-lock.mjs',
  // Every test opens its own page, so one long file need not hold up a shard.
  fullyParallel: true,
  // A CI runner has nothing else to do; a laptop keeps Playwright's default of half its cores.
  workers: process.env.CI ? '100%' : undefined,
  reporter: [['html', { open: 'never' }], ['list']],
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `npm run preview -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
