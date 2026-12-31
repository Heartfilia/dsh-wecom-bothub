import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-sessions-'));
const { DshEngine } = await import('../server/dsh-engine.mjs');
const { store } = await import('../server/store.mjs');

test('群内跨成员共享，私聊和内部问答隔离；重启恢复、权限变更与显式重置', async () => {
  const created = [];
  const resumed = [], inputs = [], decisions = [];
  const cwd = process.env.DATA_DIR;
  function handle(id) {
    const session = { id, surface: { replaceGeneration: 0 } };
    const agent = { session, inbox: { clear() {} }, followup(message) {
      inputs.push(message.content[0].text);
      engine.onSessionEvent(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
    }, async whenIdle() {
      if (!engine.pending.has(id)) return;
      let intercept;
      engine.interceptAgentTools({ on: (_, fn) => { intercept = fn; } }, 'g_test', cwd);
      decisions.push(await intercept({ agent, name: 'hub_running_apps', arguments: {} }, () => 'ok'));
    } };
    return { agent, dispose: async () => {} };
  }
  const engine = Object.assign(Object.create(DshEngine.prototype), {
    chats: new Map(), byAgent: new Map(), SessionId: id => id,
    approvals: new Map(), pending: new Map(), createUserMessage: m => m,
    resolveModel: async () => null, sessionConfig: () => ({ key: 'test', cwd }),
    applyPermission() {},
    installModelSelection() {}, mountPreset: async () => {}, registerWebTools: async () => {}, registerSkills() {},
    ctx: { sessions: { flush: async () => true }, agents: { async create({ sessionId, meta }) {
      created.push(meta);
      return handle(sessionId);
    }, async resume({ resumeSessionId, setup }) {
      resumed.push(resumeSessionId);
      const result = handle(resumeSessionId);
      await setup({ on() {} }, result.agent);
      return result;
    } } },
  });
  const group = store.upsertConversation({ id: 'g_test', type: 'group', platform: 'wecom', chatid: 'test' });
  for (const senderId of ['a', 'b']) {
    store.addMessage({ convId: group.id, role: 'user', source: 'wecom', content: 'hi', meta: { senderId } });
    store.saveMember(group.id, senderId, '本地昵称', '私人笔记');
  }
  store.saveMember(group.id, '', '', '全群约定');
  const phases = [];
  const say = actorId => engine.reply(group, '继续', { actorId, onStatus: s => phases.push([actorId, s.kind]) });
  await Promise.all([say('a'), say('b')]);
  assert.deepEqual(phases, [['b', 'queued'], ['b', 'started']]);
  const first = engine.chats.get(group.id);
  assert.match(inputs[0], /群权限表/);
  assert.match(inputs[0], /全群约定/);
  assert.doesNotMatch(inputs[0], /本地昵称|私人笔记/);
  assert.doesNotMatch(inputs[1], /群权限表|全群约定/);
  assert.notEqual(inputs[0].match(/本轮发言代号：\w+/)[0], inputs[1].match(/本轮发言代号：\w+/)[0]);
  store.setMemberRole(group.id, 'a', 'admin');
  await say('b');
  assert.match(inputs[2], /群权限表/);
  store.setConversationAccess(group.id, { member: { exec: false }, admin: { apps: true } });
  await say('a');
  assert.match(inputs[3], /群权限表/);
  assert.equal(decisions[3], 'ok');
  await say('b');
  assert.equal(decisions[4].kind, 'deny');
  assert.doesNotMatch(inputs[4], /群权限表/);
  assert.equal(first, engine.chats.get(group.id));
  const draft = await engine.getOrCreate(group, { internal: true });
  const single = await engine.getOrCreate({ id: 's_test', type: 'single' });
  assert.equal(new Set([first, draft, single].map(c => c.sessionId)).size, 3);
  assert.equal(created.length, 3);
  for (const meta of created) assert.deepEqual(meta, { cwd, origin: 'side' });
  await engine.removeSession(first);
  await say('b');
  assert.deepEqual(resumed, [first.sessionId]);
  assert.doesNotMatch(inputs[5], /群权限表|全群约定/);
  engine.chats.get(group.id).session.surface.replaceGeneration++;
  await say('b');
  assert.match(inputs[6], /群权限表/);
  await engine.removeSession(engine.chats.get(group.id));
  engine.ctx.agents.resume = async () => { throw new Error('locked'); };
  await assert.rejects(say('a'), /未自动另开/);
  assert.equal(created.length, 3);
  store.resetContext(group.id, '重置');
  await engine.reset(group.id);
  await say('a');
  assert.equal(created.length, 4);
  assert.notEqual(engine.chats.get(group.id).sessionId, first.sessionId);
  assert.match(inputs[7], /群权限表/);
});
