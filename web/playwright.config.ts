import { defineConfig } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Studio E2E against a real engine process with an isolated data dir. The token is fixed via env.
const data = process.env.E2E_DATA_DIR ?? mkdtempSync(join(tmpdir(), 'ngs-e2e-'));
process.env.E2E_DATA_DIR = data;
export const TOKEN = 'e2e-token-0123456789abcdef0123456789abcdef';
const PORT = 7893;

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  use: { baseURL: `http://127.0.0.1:${PORT}`, viewport: { width: 1440, height: 900 }, screenshot: 'only-on-failure' },
  webServer: {
    command: `cd .. && uv run ngensprite serve --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/api/v1/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { NGENSPRITE_DATA_DIR: data, NGENSPRITE_TOKEN: TOKEN, NGENSPRITE_MODEL_CACHE_DIR: process.env.E2E_MODELS ?? join(data, 'models') },
  },
});
