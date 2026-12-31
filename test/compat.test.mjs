import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-hub-compat-'));
const { buildCompatReport, TESTED_DSH_VERSIONS, runCompatCheck, readCompat } = await import('../server/compat.mjs');
const { DshEngine } = await import('../server/dsh-engine.mjs');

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

test('未收录版本只记录，不因版本号告警', () => {
  const report = buildCompatReport({ version: '0.9.0', apis: { defineTool: true }, services: { agents: true } });
  assert.equal(report.tested, false);
  assert.equal(report.warning, false);
  assert.equal(report.level, 'ok');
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
  assert.equal(report.level, 'warning');
});

test('读不到版本时按未验证处理', () => {
  const report = buildCompatReport({ version: '' });
  assert.equal(report.tested, false);
  assert.equal(report.warning, false);
});

test('真实引擎实例接口探测会检查初始化完成后的函数类型', () => {
  const engine = Object.create(DshEngine.prototype);
  assert.equal(engine.hostApiProbe().SessionId, false);
  Object.assign(engine, { SessionId() {}, createUserMessage() {}, installModelSelection() {} });
  assert.equal(engine.hostApiProbe().createUserMessage, true);
  engine.initFailed = true;
  assert.equal(engine.hostApiProbe().engine, false);
});

test('自检区分缺少方法、服务及核心异常，恢复后清除警告', () => {
  const services = { runtime: { getVersion: () => ({ version: '0.4.0-rc.2' }) } };
  const stub = new Proxy({}, { get: () => () => {} });
  const ctx = { get: name => Object.hasOwn(services, name) ? services[name] : stub };
  const engine = { hostApiProbe: () => ({ SessionId: true, webTools: true }) };
  const initial = runCompatCheck(ctx, engine);
  assert.equal(initial.version, '0.4.0-rc.2');
  assert.equal(initial.level, 'ok');
  assert.equal(runCompatCheck(ctx, engine), initial);
  services.skills = null;
  assert.equal(runCompatCheck(ctx, engine).level, 'warning');
  services.agents = { create() {} };
  const broken = runCompatCheck(ctx, engine);
  assert.equal(broken.level, 'error');
  assert.deepEqual(broken.missingServices, ['agents.resume', 'skills']);
  assert.match(broken.issues[0].feature, /恢复/);
  delete services.agents;
  delete services.skills;
  assert.equal(runCompatCheck(ctx, {}).level, 'warning');
  assert.equal(runCompatCheck(ctx, engine).level, 'ok');
  assert.equal(readCompat().warning, false);
});
