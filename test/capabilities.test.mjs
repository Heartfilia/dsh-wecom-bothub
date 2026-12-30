import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-hub-caps-'));
const { capabilityOf, capabilitySettings, isCapabilityAllowed, saveCapabilities, capabilityDenial } = await import('../server/capabilities.mjs');

test('工具归到正确的能力类别', () => {
  assert.equal(capabilityOf('read')?.id, 'read');
  assert.equal(capabilityOf('apply_patch')?.id, 'write');
  assert.equal(capabilityOf('bash')?.id, 'exec');
  assert.equal(capabilityOf('web_fetch')?.id, 'net');
  assert.equal(capabilityOf('skill')?.id, 'skills');
  assert.equal(capabilityOf('send_dafeiyu_sticker'), null, '表情工具不受能力开关限制');
});

test('默认开启读/写/命令/联网/技能，电脑控制锁定为关', () => {
  const values = capabilitySettings();
  for (const id of ['read', 'write', 'exec', 'net', 'skills']) assert.equal(values[id], true);
  assert.equal(values.computer, false);
});

test('关闭某一类能力后，该类工具被拒绝', () => {
  saveCapabilities({ exec: false });
  assert.equal(isCapabilityAllowed('bash'), false);
  assert.match(capabilityDenial('bash'), /执行命令/);
  assert.equal(isCapabilityAllowed('read'), true, '其他类别不受影响');
});

test('电脑控制即使尝试保存也保持关闭', () => {
  saveCapabilities({ computer: true });
  assert.equal(capabilitySettings().computer, false);
  assert.equal(isCapabilityAllowed('screenshot'), false);
  assert.match(capabilityDenial('screenshot'), /内置安全限制/);
});
