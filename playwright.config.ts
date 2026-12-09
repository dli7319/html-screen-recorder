import { execFileSync } from 'node:child_process';
import { defineConfig, devices } from '@playwright/test';

/**
 * Browser integration tests.
 *
 * These drive the *built* app (`dist/`) in a real Chromium, so they cover what
 * the jsdom unit tests cannot: real MediaRecorder, real IndexedDB persistence,
 * real layout and the service worker. `getDisplayMedia` is stubbed to a canvas
 * stream in the specs (it can't be automated headlessly).
 *
 * Run them via `npm run test:e2e`, which runs `npm run build` first so the
 * suite always asserts against the current source - a bare `playwright test`
 * skips that build and happily tests a stale (or, on a fresh clone, missing)
 * bundle.
 */

/**
 * Ask the kernel for a free TCP port on the loopback interface.
 *
 * A throwaway node child binds 127.0.0.1:0 and reports the port the kernel
 * picked. The reservation is released when the child exits, so between here and
 * `serve-dist.mjs` binding it another process could in principle grab the
 * port - the window is milliseconds, and losing that race fails loudly
 * (`EADDRINUSE` in the web server), never silently.
 *
 * This runs at config load, so every `playwright test` invocation - including
 * two concurrent ones - gets its own port and its own server.
 */
function freePort(): number {
  const out = execFileSync(
    process.execPath,
    [
      '-e',
      "const net = require('net'); const s = net.createServer();" +
        "s.listen(0, '127.0.0.1', () => {" +
        '  process.stdout.write(String(s.address().port)); s.close();' +
        '});',
    ],
    { encoding: 'utf8' }
  );
  const port = Number(out.trim());
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`freePort: kernel handed back a nonsensical port: ${out}`);
  }
  return port;
}

// This module is imported once per process: the runner AND each worker each
// evaluate it. Only the runner starts the web server, so the port must be
// chosen exactly once per test run and shared - the runner (the parent
// process) allocates it and publishes it in E2E_PORT, which the workers
// inherit, so every process agrees on one port and one server. Allocating
// per-process instead silently points each worker at its own empty port.
const port = process.env.E2E_PORT ? Number(process.env.E2E_PORT) : freePort();
process.env.E2E_PORT = String(port);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node scripts/serve-dist.mjs',
    // serve-dist.mjs reads PORT (falling back to 4317 for manual use).
    env: { ...process.env, PORT: String(port) } as { [key: string]: string },
    url: baseURL,
    // A fresh port per run makes `reuseExistingServer` meaningless - and
    // reusing whatever happens to sit on a shared fixed port is exactly how an
    // e2e run ends up asserting against a stale dist/ served by an unrelated
    // process. Don't re-enable; run the server yourself and point PORT at it
    // if you need a long-lived one.
    reuseExistingServer: false,
  },
});
