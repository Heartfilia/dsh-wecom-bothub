import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withQuote } from '../server/message-content.mjs';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-group-context-'));
const { store } = await import('../server/store.mjs');
const id = 'g_context';
store.upsertConversation({ id, type: 'group', chatid: id, platform: 'wecom' });
const text = '@机器人 你好';
const quote = { senderId: 'b', text: '原文' };
for (const senderId of ['a', 'b']) {
  store.addMessage({ convId: id, role: 'user', content: text, source: 'wecom', meta: { senderId, quote } });
  store.saveMember(id, senderId, `备注${senderId}`, '');
}

test('昵称只在工作台可见，无记忆时本轮与历史不带成员标签', () => {
  assert.equal(store.memberNames(id).a, '备注a');
  assert.equal(store.groupContent(id, 'a', text), text);
  assert.equal(store.groupContent(id, 'a', text, quote), withQuote(text, quote));
  assert.deepEqual(store.history(id, 10, { actorId: 'a' }), [{ role: 'user', content: withQuote(text, quote) }]);
});

test('仅明确填写的本人记忆与群记忆进入本轮，引用作者昵称与记忆不进入', () => {
  store.saveMember(id, 'a', '备注a', '回答简短');
  store.saveMember(id, 'b', '备注b', '其他人偏好');
  store.saveMember(id, '', '', '共享约定');
  const input = store.groupContent(id, 'a', text, quote);
  assert.match(input, /回答简短.*共享约定/);
  assert.doesNotMatch(input, /备注|成员\d|其他人偏好/);
  assert.ok(input.endsWith(`【记忆结束】\n\n【本轮用户消息】\n${withQuote(text, quote)}`));
  assert.equal(store.groupContent(id, 'a', text, null, false), text);
});
