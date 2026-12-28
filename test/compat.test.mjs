import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-hub-compat-'));
const { buildCompatReport, TESTED_DSH_VERSIONS } = await import('../server/compat.mjs');

test('已验证版本、API 与服务齐全时不告警', () => {
  const report = buildCompatReport({
    version: '0.4.0-rc.1',
    apis: { defineTool: true, webTools: true },
    services: { agents: true, sessions: true },
  });
  assert.equal(report.tested, true);
  assert.equal(report.warning, false);
  assert.deepEqual(report.missingApis, []);
});

test('未验证版本会告警，但保留版本号', () => {
  const report = buildCompatReport({ version: '0.9.0', apis: {}, services: {} });
  assert.equal(report.tested, false);
  assert.equal(report.warning, true);
  assert.equal(report.version, '0.9.0');
});

test('缺少 API 或服务会列出来', () => {
  const report = buildCompatReport({
    version: TESTED_DSH_VERSIONS[0],
    apis: { defineTool: true, webTools: false },
    services: { agents: true, skills: false },
  });
  assert.equal(report.tested, true);
  assert.equal(report.warning, true);
  assert.deepEqual(report.missingApis, ['webTools']);
  assert.deepEqual(report.missingServices, ['skills']);
});

test('读不到版本时按未验证处理', () => {
  const report = buildCompatReport({ version: '' });
  assert.equal(report.tested, false);
  assert.equal(report.warning, true);
});
