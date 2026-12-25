import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 平台注册表会经 channel → store 建库，先把数据目录指到临时目录。
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-hub-platforms-'));

const status2settings = (id) => platformStatus().find((p) => p.id === id).settings;
const { PLATFORMS, platformStatus, configurePlatform, platformMeta, savePlatformSettings } = await import('../server/platforms/index.mjs');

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

test('平台行为设置：默认值可被单独覆盖', () => {
  const base = status2settings('feishu');
  assert.equal(base.botName, '飞书助手');
  assert.equal(base.autoReply, true);
  savePlatformSettings('feishu', { botName: '@飞书小助手', autoReply: false, authorizationUsers: ['ou_1'] });
  const saved = status2settings('feishu');
  assert.equal(saved.botName, '飞书小助手');
  assert.equal(saved.autoReply, false);
  assert.deepEqual(saved.authorizationUsers, ['ou_1']);
  // 其他平台不受影响
  assert.equal(status2settings('dingtalk').botName, '钉钉助手');
  assert.equal(status2settings('dingtalk').autoReply, true);
});
