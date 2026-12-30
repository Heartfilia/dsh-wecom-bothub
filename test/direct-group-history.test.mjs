import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-direct-group-'));
const { store } = await import('../server/store.mjs');
const { autoReply } = await import('../server/providers.mjs');
const provider = store.saveProvider({ name: 'stub', protocol: 'openai', baseURL: 'https://example.invalid', model: 'stub' });
const group = id => store.upsertConversation({ id, chatid: id, platform: 'wecom', type: 'group' });
const ask = (conv, senderId, content, extra) => store.addMessage({
  convId: conv.id, role: 'user', source: 'wecom', content, meta: { senderId, ...extra },
});
const answer = (conv, question, content, sender = question.meta.senderId, status = 'ok') => store.addMessage({
  convId: conv.id, role: 'assistant', source: `auto:${provider.id}`, status, content,
  meta: { replyToSender: sender, directReplyTo: question.id },
});

test('直连群聊按群共享：已准入的提问和配对答复跨人可见，其他工作台记录不进入请求', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    requests.push(JSON.parse(options.body).messages);
    return Response.json({ choices: [{ message: { content: '答复' } }] });
  });
  const conv = group('g_shared');
  const denied = ask(conv, 'blocked', '门控拒绝');
  answer(conv, denied, '伪造关联');
  ask(conv, 'a', '未启用自动回复');
  const first = ask(conv, 'a', '第一问');
  const result = await autoReply(conv, first.content, [], { messageId: first.id, actorId: 'a' });
  answer(conv, first, result.text);
  answer(conv, first, '错误发言人', 'b');
  answer(conv, first, '发送失败', 'a', 'error');
  store.addMessage({ convId: conv.id, role: 'user', content: '内部问答', source: 'web' });
  const followup = ask(conv, 'b', '继续');
  await autoReply(conv, followup.content, [], { messageId: followup.id, actorId: 'b' });
  assert.deepEqual(requests[0], [{ role: 'user', content: '第一问' }]);
  assert.deepEqual(requests[1], [...requests[0], { role: 'assistant', content: '答复' }, { role: 'user', content: '继续' }]);
});

test('直连群聊不接受错群、错人、指令或重置前的提问，晚到的旧回复不会混入新上下文', async () => {
  const conv = group('g_reset');
  const old = ask(conv, 'a', '重置前');
  assert.equal(store.markDirectInput('g_shared', old.id, 'a'), false);
  assert.equal(store.markDirectInput(conv.id, old.id, 'b'), false);
  assert.equal(store.markDirectInput(conv.id, old.id, 'a'), true);
  const command = ask(conv, 'a', '/status', { command: true });
  assert.equal(store.markDirectInput(conv.id, command.id, 'a'), false);
  assert.deepEqual(store.history(conv.id, 10, { messageId: command.id }), []);
  store.resetContext(conv.id, '清空');
  await assert.rejects(autoReply(conv, old.content, [], { messageId: old.id, actorId: 'a' }), /已失效/);
  answer(conv, old, '晚到');
  const current = ask(conv, 'b', '重置后');
  assert.equal(store.markDirectInput(conv.id, current.id, 'b'), true);
  assert.deepEqual(store.history(conv.id, 10), [{ role: 'user', content: '重置后' }]);
});
