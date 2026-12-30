import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APPS_TOOL, PLUGINS_TOOL, installedPlugins, applicationNames } from '../server/inventory.mjs';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-inventory-'));
const { store } = await import('../server/store.mjs');
const { DshEngine, evaluateRules } = await import('../server/dsh-engine.mjs');
const { saveCapabilities } = await import('../server/capabilities.mjs');
const { accessMatrix, singleAccess, conversationCapabilityDenial } = await import('../server/roles.mjs');
const id = 'g_scope';
store.upsertConversation({ id, type: 'group', chatid: id, platform: 'wecom' });
store.addMessage({ convId: id, role: 'user', content: 'hi', source: 'wecom', meta: { senderId: 'a' } });
store.setMemberRole(id, 'a', 'admin');
saveCapabilities({ exec: false, write: false });

test('只返回去重的应用名称与受限插件字段', async () => {
  assert.deepEqual(applicationNames(' /Applications/A.app/Contents/MacOS/A\n/Applications/A.app/Contents/F/B.app/Contents/MacOS/B\n/bin/bash'), ['A']);
  const manager = { listBundles: async () => [{ installed: true, name: 'demo', source: 'private', enabled: true, version: '1' }, { installed: false }] };
  assert.deepEqual(await installedPlugins(manager), { total: 1, plugins: [{ name: 'demo', version: '1', enabled: true }] });
});

test('旧矩阵、部分自定义、单聊继承不自动放宽', () => {
  assert.equal(accessMatrix({ access: { admin: { read: true } } }).admin.apps, false);
  assert.equal(accessMatrix({}).member.write, false);
  assert.equal(singleAccess({ access: { single: { mode: 'inherit', values: { apps: true } } } }).values.apps, false);
  assert.equal(singleAccess({ access: { single: { mode: 'custom', values: { apps: true } } } }).values.exec, false);
});

test('真实前置钩子和审批路径：只读模式仅放行授权角色的专用查询', async () => {
  store.setConversationAccess(id, { admin: { apps: true } });
  const agent = {};
  const chat = { convId: id, agent, current: { actorId: 'a' }, toolCalls: new Map() };
  const engine = Object.assign(Object.create(DshEngine.prototype), { chats: new Map([[id, chat]]), byAgent: new Map([[agent, chat]]) });
  let hook;
  engine.interceptAgentTools({ on: (_, fn) => { hook = fn; } }, id, process.cwd());
  const run = name => hook({ agent, name, arguments: {} }, () => 'ok');
  assert.equal(await run(APPS_TOOL), 'ok');
  assert.equal(await engine.onApproval({ agent, toolName: APPS_TOOL }), 'allowed-once');
  for (const name of [PLUGINS_TOOL, 'plugin_manager', 'bash']) assert.equal((await run(name)).kind, 'deny');
  assert.equal(evaluateRules({ mode: 'auto-allow' }, { toolName: 'plugin_manager' }), 'deny');
  for (const decision of ['ask', 'deny']) assert.equal(evaluateRules({ mode: 'readonly', rules: [{ tool: APPS_TOOL, decision }] }, { toolName: APPS_TOOL }), decision);
  const tools = {};
  engine.registerInventoryTools({ tools: { register: t => { tools[t.name] = t; } } }, id, t => t);
  await assert.rejects(tools[PLUGINS_TOOL].execute(), /已关闭/);
  chat.current.actorId = 'm';
  assert.match((await run(APPS_TOOL)).reason, /本群权限/);
  assert.equal(await engine.onApproval({ agent, toolName: APPS_TOOL }), 'rejected');
  await assert.rejects(tools[APPS_TOOL].execute(), /已关闭/);
  chat.current.actorId = '';
  await assert.rejects(tools[APPS_TOOL].execute(), /不可用/);
  assert.ok(conversationCapabilityDenial({ type: 'group', id: 'other' }, 'a', APPS_TOOL));
  store.setMemberRole(id, 'a', 'owner');
  assert.equal((await run(PLUGINS_TOOL)).kind, 'deny');
  chat.current.actorId = 'a';
  assert.equal((await run(APPS_TOOL)).kind, 'deny');
  assert.equal((await run(PLUGINS_TOOL)).kind, 'deny');
});
