// These clients run only against their own fixture's private loopback proxy.
// Do not include them in the ordinary Vitest discovery pattern.
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

export default {
  root, envDir: false, cacheDir: path.join(tmpdir(), 'client-cache'),
  test: {
    environment: 'jsdom', setupFiles: ['./tests/setup.ts'],
    include: [process.env.SIRA_QA_QUEUED_LAUNCH === "1"
      ? "scripts/workspace-qa/queued-launch-client.ts"
      : "scripts/workspace-qa/composer-turn-client.ts"],
    testTimeout: 45_000,
  },
  resolve: { alias: { '@': root } },
};
