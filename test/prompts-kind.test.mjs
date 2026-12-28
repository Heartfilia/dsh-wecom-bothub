import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-hub-roles-'));
const { store } = await import('../server/store.mjs');

test('内置提示词默认是 prompt 类型', () => {
  const builtin = store.listPrompts().filter((p) => p.builtin);
  assert.ok(builtin.length >= 3);
  for (const p of builtin) assert.equal(p.kind, 'prompt');
});

test('角色可以单独保存与筛选', () => {
  const role = store.savePrompt({ name: '严谨架构师', content: '你是架构师', kind: 'role' });
  assert.equal(role.kind, 'role');
  const prompt = store.savePrompt({ name: '普通提示', content: '你好', kind: 'prompt' });
  assert.equal(prompt.kind, 'prompt');

  const roles = store.listPrompts('role');
  assert.deepEqual(roles.map((p) => p.id), [role.id]);
  assert.equal(store.listPrompts('prompt').some((p) => p.id === role.id), false);
});

test('编辑角色不会把类型改回提示词', () => {
  const role = store.listPrompts('role')[0];
  const saved = store.savePrompt({ id: role.id, name: '更严谨的架构师', content: '新正文' });
  assert.equal(saved.kind, 'role');
  assert.equal(saved.name, '更严谨的架构师');
});

test('会话绑定角色后能读回', () => {
  const role = store.listPrompts('role')[0];
  store.upsertConversation({ id: 's_role_test', type: 'single', chatid: 'u1', userid: 'u1' });
  store.setConversationSettings('s_role_test', { promptId: role.id });
  const conv = store.getConversation('s_role_test');
  assert.equal(conv.promptId, role.id);
  assert.equal(store.getPrompt(conv.promptId).kind, 'role');
});

test('角色默认启用，可单独停用并保留配置', () => {
  const role = store.savePrompt({ name: '临时角色', content: '设定', kind: 'role' });
  assert.equal(role.enabled, true, '新建角色默认启用');

  const off = store.setPromptEnabled(role.id, false);
  assert.equal(off.enabled, false);
  assert.equal(store.getPrompt(role.id).name, '临时角色', '停用不改名称/正文');

  const edited = store.savePrompt({ id: role.id, name: '临时角色2', content: '设定2' });
  assert.equal(edited.enabled, false, '编辑不会把它重新打开');

  assert.equal(store.setPromptEnabled(role.id, true).enabled, true);
  assert.equal(store.setPromptEnabled('nope', false), null);
});
