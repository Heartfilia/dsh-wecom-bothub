import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-owner-'));
const { store } = await import('../server/store.mjs');
const { DshEngine } = await import('../server/dsh-engine.mjs');
const { isOwnerTurn } = await import('../server/roles.mjs');
const { cpuBusyPercent } = await import('../server/local-hardware.mjs');
const { createWecomChannel } = await import('../server/channel.mjs');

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

test('隐藏会话审批最多等待 20 秒，晚到授权和同轮重试不能放行', async t => {
  const { engine, chat, agent, run } = fixture('g_timeout');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  chat.current.status = event => events.push(event);
  const request = { agent, toolName: 'bash' };
  const late = Promise.withResolvers();
  const answer = engine.onApproval(request, () => late.promise);
  await Promise.resolve();
  t.mock.timers.tick(20_000);
  assert.equal(await answer, 'rejected');
  late.resolve('allowed-once');
  assert.equal(await engine.onApproval(request, () => assert.fail('重复审批')), 'rejected');
  assert.equal((await run('bash', { sandbox_permissions: 'danger-full-access' })).kind, 'deny');
  assert.equal(events[0].kind, 'host-approval');
  assert.equal(events.at(-1).expired, true);
});

test('本机审批中断立即取消，CPU 采样只汇总有变化的计数', async () => {
  const { engine, agent } = fixture('g_abort');
  const abort = new AbortController();
  const pending = engine.onApproval({ agent, toolName: 'bash', signal: abort.signal }, () => new Promise(() => {}));
  abort.abort();
  assert.equal(await pending, 'cancelled');
  const sample = (idle, user) => [{ times: { idle, user } }];
  assert.equal(cpuBusyPercent(sample(10, 5), sample(40, 15)), 25);
  assert.equal(cpuBusyPercent(sample(10, 5), sample(10, 5)), null);
});

test('企微排队及等待本机审批不显示为执行中，其他并行工具结束不覆盖等待提示', async t => {
  const { conv } = fixture('g_stream');
  const draft = store.addMessage({ convId: conv.id, role: 'assistant', content: '', source: 'auto', status: 'streaming' });
  const channel = createWecomChannel();
  const frames = [];
  channel.client = { replyStream: async (_frame, _id, body) => frames.push(body) };
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  await channel.streamReply({}, conv.id, draft, async ({ onStatus }) => {
    for (const [status, expected] of [
      [{ kind: 'queued' }, /已排队/], [{ kind: 'started' }, /思考中/],
      [{ kind: 'host-approval', name: 'bash', seconds: 20 }, /等待 DSH 本机授权/],
      [{ kind: 'tool-done' }, /等待 DSH 本机授权/],
      [{ kind: 'host-approval-done', expired: true }, /未获本机授权/],
    ]) {
      onStatus(status);
      t.mock.timers.tick(1300);
      await Promise.resolve();
      assert.match(frames.at(-1), expected);
      const message = store.getMessage(draft.id);
      assert.match(message.meta.status || message.content, expected);
    }
    return { text: '完成' };
  }, new AbortController().signal, draft.id);
  assert.equal(frames.at(-1), '完成');
});
