import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-hub-roles-'));
const { store } = await import('../server/store.mjs');
const { saveCapabilities } = await import('../server/capabilities.mjs');
const {
  accessMatrix, memberRole, canApprove, singleAccess,
  conversationCapabilityEnabled, conversationCapabilityDenial,
} = await import('../server/roles.mjs');

store.upsertConversation({ id: 'g_test', type: 'group', chatid: 'g_test', platform: 'wecom' });
store.upsertConversation({ id: 's_test', type: 'single', chatid: 's_test', platform: 'wecom' });
for (const id of ['u_owner', 'u_admin', 'u_member', 'u_newowner']) {
  store.addMessage({ convId: 'g_test', role: 'user', content: 'hi', source: 'wecom', meta: { senderId: id } });
}
store.setMemberRole('g_test', 'u_owner', 'owner');
store.setMemberRole('g_test', 'u_admin', 'admin');

test('角色默认是成员，设置后生效', () => {
  const conv = store.getConversation('g_test');
  assert.equal(memberRole(conv, 'u_member'), 'member');
  assert.equal(memberRole(conv, 'u_admin'), 'admin');
});

test('拥有者每群唯一，改选后原拥有者降为管理员', () => {
  store.setMemberRole('g_test', 'u_newowner', 'owner');
  const conv = store.getConversation('g_test');
  assert.equal(memberRole(conv, 'u_newowner'), 'owner');
  assert.equal(memberRole(conv, 'u_owner'), 'admin');
  store.setMemberRole('g_test', 'u_owner', 'owner'); // 还原
  store.setMemberRole('g_test', 'u_newowner', 'member');
});

test('矩阵默认值全开', () => {
  const matrix = accessMatrix({ access: {} });
  for (const role of ['member', 'admin']) {
    for (const key of ['read', 'write', 'exec', 'net', 'skills']) assert.equal(matrix[role][key], true);
  }
});

test('未单独配置时跟随默认能力', () => {
  saveCapabilities({ exec: false });
  store.setConversationAccess('g_test', {});
  const conv = store.getConversation('g_test');
  assert.equal(conversationCapabilityEnabled(conv, 'u_member', 'exec'), false);
  assert.match(conversationCapabilityDenial(conv, 'u_member', 'bash'), /执行命令/);
});

test('本群单独配置可以放宽默认能力', () => {
  saveCapabilities({ exec: false });
  store.setConversationAccess('g_test', { member: { exec: false }, admin: { exec: true } });
  const conv = store.getConversation('g_test');
  assert.equal(conversationCapabilityEnabled(conv, 'u_admin', 'exec'), true);
  assert.equal(conversationCapabilityDenial(conv, 'u_admin', 'bash'), '');
  assert.equal(conversationCapabilityEnabled(conv, 'u_member', 'exec'), false);
  assert.match(conversationCapabilityDenial(conv, 'u_member', 'bash'), /执行命令/);
});

test('拥有者在群里始终全权', () => {
  store.setConversationAccess('g_test', { member: { exec: false }, admin: { exec: false } });
  assert.equal(conversationCapabilityEnabled(store.getConversation('g_test'), 'u_owner', 'exec'), true);
});

test('单聊跟随默认时受默认能力约束', () => {
  saveCapabilities({ exec: false });
  store.setConversationAccess('s_test', { single: { mode: 'inherit' } });
  assert.equal(conversationCapabilityEnabled(store.getConversation('s_test'), '', 'exec'), false);
});

test('单聊自定义可以放宽默认能力，且只影响本会话', () => {
  saveCapabilities({ exec: false });
  store.setConversationAccess('s_test', { single: { mode: 'custom', values: { exec: true } } });
  const conv = store.getConversation('s_test');
  assert.equal(singleAccess(conv).mode, 'custom');
  assert.equal(conversationCapabilityEnabled(conv, '', 'exec'), true);
  assert.equal(conversationCapabilityDenial(conv, '', 'bash'), '');
  const group = store.getConversation('g_test');
  assert.equal(conversationCapabilityEnabled(group, 'u_member', 'exec'), false, '群聊不受单聊影响');
});

test('清空会话设置后回到跟随默认', () => {
  saveCapabilities({ exec: false });
  store.setConversationAccess('s_test', { single: { mode: 'custom', values: { exec: true } } });
  store.setConversationAccess('s_test', {});
  assert.equal(singleAccess(store.getConversation('s_test')).mode, 'inherit');
  assert.equal(conversationCapabilityEnabled(store.getConversation('s_test'), '', 'exec'), false);
});

test('审批决策权：拥有者/管理员/白名单', () => {
  const conv = store.getConversation('g_test');
  assert.equal(canApprove(conv, 'u_owner'), true);
  assert.equal(canApprove(conv, 'u_admin'), true);
  assert.equal(canApprove(conv, 'u_member'), false);
  assert.equal(canApprove(conv, 'u_member', ['u_member']), true);
});
