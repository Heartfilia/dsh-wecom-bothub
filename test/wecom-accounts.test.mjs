import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-hub-accounts-'));
const { store } = await import('../server/store.mjs');
const { listAccounts, addAccount, upsertByBotId, removeAccount, renameAccount, publicAccounts } = await import('../server/wecom-accounts.mjs');

test('旧版 settings.wecom 会迁移成一条 legacy 账号', () => {
  store.setSetting('wecom', { botId: 'legacy-bot', secret: 'legacy-secret' });
  const accounts = listAccounts();
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].botId, 'legacy-bot');
  assert.equal(accounts[0].legacy, true);
  assert.match(accounts[0].id, /^wa_/);
});

test('新增账号：第一个之后的账号不是 legacy', () => {
  const second = addAccount({ botId: 'bot-2', secret: 'sec-2', name: '通知号' });
  assert.equal(second.legacy, false);
  assert.equal(second.name, '通知号');
  assert.equal(listAccounts().length, 2);
});

test('同一个 Bot ID 更新凭据而不是重复添加', () => {
  const before = listAccounts().length;
  const updated = upsertByBotId({ botId: 'bot-2', secret: 'sec-2-new', name: '通知机器人' });
  assert.equal(listAccounts().length, before);
  assert.equal(updated.secret, 'sec-2-new');
  assert.equal(updated.name, '通知机器人');
});

test('重命名与删除', () => {
  const target = listAccounts().find((a) => a.botId === 'bot-2');
  assert.equal(renameAccount(target.id, '运维通知').name, '运维通知');
  assert.equal(removeAccount(target.id), true);
  assert.equal(listAccounts().some((a) => a.id === target.id), false);
  assert.equal(removeAccount('nope'), false);
});

test('对外列表不返回 secret', () => {
  const list = publicAccounts();
  assert.ok(list.length >= 1);
  for (const item of list) {
    assert.equal('secret' in item, false);
    assert.equal(item.configured, true);
  }
});
