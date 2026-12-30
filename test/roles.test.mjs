import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-hub-roles-'));
const { store } = await import('../server/store.mjs');
const { accessMatrix, memberRole, roleCapabilityDenial, canApprove, singleAccess, singleAccessDenial } = await import('../server/roles.mjs');

store.upsertConversation({ id: 'g_test', type: 'group', chatid: 'g_test', platform: 'wecom' });
store.upsertConversation({ id: 's_test', type: 'single', chatid: 's_test', platform: 'wecom' });
// 成员来自真实群消息：用 addMessage 建立花名册
for (const id of ['u_owner', 'u_admin', 'u_member', 'u_newowner']) {
  store.addMessage({ convId: 'g_test', role: 'user', content: 'hi', source: 'wecom', meta: { senderId: id } });
}

test('角色默认是成员，设置后生效', () => {
  const conv = store.getConversation('g_test');
  assert.equal(memberRole(conv, 'u_member'), 'member');
  store.setMemberRole('g_test', 'u_admin', 'admin');
  assert.equal(memberRole(store.getConversation('g_test'), 'u_admin'), 'admin');
});

test('拥有者每群唯一，改选后原拥有者降为管理员', () => {
  store.setMemberRole('g_test', 'u_owner', 'owner');
  store.setMemberRole('g_test', 'u_newowner', 'owner');
  const conv = store.getConversation('g_test');
  assert.equal(memberRole(conv, 'u_newowner'), 'owner');
  assert.equal(memberRole(conv, 'u_owner'), 'admin');
});

test('本群矩阵：成员被关掉执行命令，管理员与拥有者不受影响', () => {
  store.setConversationAccess('g_test', { member: { exec: false }, admin: { exec: true } });
  store.setMemberRole('g_test', 'u_admin', 'admin');
  const conv = store.getConversation('g_test');
  assert.match(roleCapabilityDenial(conv, 'u_member', 'bash'), /执行命令/);
  assert.equal(roleCapabilityDenial(conv, 'u_admin', 'bash'), '');
  assert.equal(roleCapabilityDenial(conv, 'u_owner', 'bash'), '', '拥有者拥有全部权限');
  assert.equal(roleCapabilityDenial(conv, 'u_member', 'read'), '', '未关闭的能力不受影响');
});

test('单聊不套用本群矩阵', () => {
  store.setConversationAccess('s_test', { member: { exec: false } });
  const conv = store.getConversation('s_test');
  assert.equal(roleCapabilityDenial(conv, 'u_member', 'bash'), '');
});

test('审批决策权：拥有者/管理员/白名单', () => {
  const conv = store.getConversation('g_test');
  assert.equal(canApprove(conv, 'u_owner'), true);
  assert.equal(canApprove(conv, 'u_admin'), true);
  assert.equal(canApprove(conv, 'u_member'), false);
  assert.equal(canApprove(conv, 'u_member', ['u_member']), true, '全局白名单仍可作为兜底');
});

test('矩阵默认值全开', () => {
  const matrix = accessMatrix({ access: {} });
  for (const role of ['member', 'admin']) {
    for (const key of ['read', 'write', 'exec', 'net', 'skills']) assert.equal(matrix[role][key], true);
  }
});

test('单聊默认跟随全局：不产生拒绝', () => {
  const conv = store.getConversation('s_test');
  const access = singleAccess(conv);
  assert.equal(access.mode, 'inherit');
  assert.equal(singleAccessDenial(conv, 'bash'), '');
});

test('单聊改成自定义并关闭命令后，只影响该会话', () => {
  store.setConversationAccess('s_test', { single: { mode: 'custom', values: { exec: false } } });
  const conv = store.getConversation('s_test');
  assert.equal(singleAccess(conv).mode, 'custom');
  assert.match(singleAccessDenial(conv, 'bash'), /自定义权限/);
  assert.equal(singleAccessDenial(conv, 'read'), '', '未关闭的能力不受影响');
  const group = store.getConversation('g_test');
  assert.equal(singleAccessDenial(group, 'bash'), '', '群聊不走单聊逻辑');
});

test('单聊改回跟随全局后恢复', () => {
  store.setConversationAccess('s_test', { single: { mode: 'inherit' } });
  assert.equal(singleAccessDenial(store.getConversation('s_test'), 'bash'), '');
});
