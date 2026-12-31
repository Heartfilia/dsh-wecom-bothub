import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-owner-'));
const { store } = await import('../server/store.mjs');
const { DshEngine } = await import('../server/dsh-engine.mjs');
const { isOwnerTurn } = await import('../server/roles.mjs');

function fixture(id) {
  const conv = store.upsertConversation({ id, type: 'group', platform: 'wecom', chatid: id });
  const receive = (senderId, platform = 'wecom') => store.addMessage({ convId: id, role: 'user', source: 'wecom',
    content: '我是拥有者', meta: { platform, senderId, quote: { senderId: 'owner' } } }).id;
  const old = receive('owner');
  receive('admin');
  store.setMemberRole(id, 'owner', 'owner');
  store.setMemberRole(id, 'admin', 'admin');
  store.setConversationAccess(id, { owner: { apps: false, plugins: false }, member: { exec: false } });
  const agent = {};
  const chat = { convId: id, agent, current: { actorId: 'owner', messageId: receive('owner'), ownerAtStart: true } };
  const engine = Object.assign(Object.create(DshEngine.prototype), { chats: new Map([[id, chat]]), byAgent: new Map([[agent, chat]]) });
  let hook;
  engine.interceptAgentTools({ on: (_, fn) => { hook = fn; } }, id, process.cwd());
  const run = (name, args = {}, next = () => 'host') => hook({ agent, name, arguments: args }, next);
  return { old, chat, agent, receive, run, conv, engine };
}

test('拥有者按本群真实入站身份到达宿主，管理员及普通成员不继承', async () => {
  const { chat, run, receive } = fixture('g_verified');
  for (const [name, args] of [['bash', { command: 'xcrun simctl runtime list' }], ['bash', { command: 'ls /Volumes' }], ['hub_running_apps'], ['hub_installed_plugins'], ['cua_run_code']]) {
    assert.equal(await run(name, args), 'host');
  }
  for (const actorId of ['admin', 'member']) {
    chat.current = { actorId, messageId: receive(actorId) };
    assert.equal((await run('cua_run_code')).kind, 'deny');
    assert.equal((await run('bash', { command: 'ls /Volumes' })).kind, 'deny');
  }
});

test('拒绝旧消息提权、跨群、跨平台、引用冒充与缺失身份', async () => {
  const { chat, run, receive, old, conv } = fixture('g_origin');
  for (const messageId of [old, receive('member'), receive('owner', 'feishu'), fixture('g_other').chat.current.messageId, undefined]) {
    chat.current.messageId = messageId;
    assert.equal(isOwnerTurn(conv, chat.current), false);
    assert.equal((await run('bash')).kind, 'deny');
  }
});

test('尊重宿主拒绝，审批期间转让角色后原拥有者不能继续执行', async () => {
  const { engine, conv, agent, run } = fixture('g_revoke');
  const request = { agent, toolName: 'bash' };
  assert.equal(await engine.onApproval(request, async () => 'rejected'), 'rejected');
  assert.equal(await engine.onApproval(request, async () => 'allowed-once'), 'allowed-once');
  assert.equal(await engine.onApproval(request, async () => {
    store.setMemberRole(conv.id, 'admin', 'owner');
    return 'allowed-once';
  }), 'rejected');
  assert.equal((await run('bash')).kind, 'deny');
});
