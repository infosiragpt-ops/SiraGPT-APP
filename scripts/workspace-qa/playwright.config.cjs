'use strict';

const path = require('node:path');
const { defineConfig, devices } = require('@playwright/test');

const root = path.resolve(__dirname, '../..');
const port = Number(process.env.SIRA_QA_PORT || 3431);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid local QA port');
const output = process.env.SIRA_QA_OUTPUT;
if (!output || !path.isAbsolute(output)) throw Error('Use node scripts/workspace-qa/check.cjs ui');
const origin = 'http://127.0.0.1:' + port;

const fixtureName = [
  ['SIRA_QA_OFFICE', 'document-browser.spec.cjs'],
  ['SIRA_QA_MEMORY', 'memory-browser.spec.cjs'],
  ['SIRA_QA_CODING', 'coding-browser.spec.cjs'],
  ['SIRA_QA_RETRY', 'retry-browser.spec.cjs'],
  ['SIRA_QA_APPS', 'apps-project-browser.spec.cjs'],
  ['SIRA_QA_RECEIPT', ['upload-receipt-browser.spec.cjs', 'upload-proxy-browser.spec.cjs', 'project-upload-browser.spec.cjs']],
  ['SIRA_QA_QUEUE', 'queue-browser.spec.cjs'],
  ['SIRA_QA_READER', 'reader-browser.spec.cjs'],
  ['SIRA_QA_FORMATS', 'formats-browser.spec.cjs'],
].find(([flag]) => process.env[flag] === '1')?.[1];

module.exports = defineConfig({
  ...(fixtureName ? { testDir: __dirname, testMatch: fixtureName } : { testDir: path.join(root, 'e2e') }),
  outputDir: path.join(output, 'screens'),
  timeout: 110000,
  expect: { timeout: 10000 },
  fullyParallel: false,
  workers: 2,
  retries: 0,
  reporter: 'list',
  webServer: {
    command: 'node --require ./scripts/workspace-qa/loopback.cjs node_modules/next/dist/bin/next start -H 127.0.0.1 -p ' + port,
    cwd: root, url: origin + '/agentes', timeout: 90000, reuseExistingServer: false,
    env: { NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' },
  },
  use: {
    actionTimeout: 11000,
    baseURL: origin,
    screenshot: 'only-on-failure',
    locale: 'es-PE',
    launchOptions: {
      executablePath: process.env.SIRA_TEST_CHROMIUM,
      args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'],
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
