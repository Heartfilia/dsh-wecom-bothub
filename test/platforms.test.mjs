import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 平台注册表会经 channel → store 建库，先把数据目录指到临时目录。
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-hub-platforms-'));

const { PLATFORMS, platformStatus, configurePlatform, platformMeta } = await import('../server/platforms/index.mjs');

test('四个平台都在注册表里，且各有颜色', () => {
  const ids = PLATFORMS.map((p) => p.id);
  assert.deepEqual(ids, ['wecom', 'feishu', 'dingtalk', 'weixin']);
  for (const p of PLATFORMS) assert.match(p.color, /^#[0-9a-f]{6}$/i);
  assert.equal(new Set(PLATFORMS.map((p) => p.color)).size, PLATFORMS.length, '颜色需互不相同');
});

test('状态里包含可用性与字段定义', () => {
  const status = platformStatus();
  assert.equal(status.length, 4);
  const feishu = status.find((p) => p.id === 'feishu');
  assert.equal(feishu.name, '飞书');
  assert.deepEqual(feishu.fields.map((f) => f.key), ['appId', 'appSecret']);
  assert.equal(status.find((p) => p.id === 'weixin').available, false);
});

test('未配置时平台保持未连接', async () => {
  const result = await configurePlatform('feishu', {});
  assert.equal(result.status, 'disconnected');
  assert.equal(result.configured, false);
});

test('微信暂不支持，配置会明确报错', async () => {
  await assert.rejects(configurePlatform('weixin', {}), /暂未接入/);
  assert.equal(platformMeta('nope'), null);
});
