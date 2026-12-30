import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-sessions-'));
const { DshEngine } = await import('../server/dsh-engine.mjs');

test('工作台使用后台会话，同一成员复用、不同成员及内部问答隔离', async () => {
  const created = [];
  const cwd = process.env.DATA_DIR;
  const engine = Object.assign(Object.create(DshEngine.prototype), {
    chats: new Map(), byAgent: new Map(), SessionId: id => id,
    resolveModel: async () => null, sessionConfig: () => ({ key: 'test', cwd }),
    applyPermission() {},
    ctx: { agents: { async create({ sessionId, meta }) {
      created.push(meta);
      return { agent: { session: { id: sessionId }, whenIdle: async () => {} } };
    } } },
  });
  const group = { id: 'g_test', type: 'group' };
  const first = await engine.getOrCreate(group, { memberId: 'a' });
  assert.equal(await engine.getOrCreate(group, { memberId: 'a' }), first);
  const second = await engine.getOrCreate(group, { memberId: 'b' });
  const draft = await engine.getOrCreate(group, { internal: true });
  const single = await engine.getOrCreate({ id: 's_test', type: 'single' });
  assert.equal(new Set([first, second, draft, single].map(c => c.sessionId)).size, 4);
  assert.equal(created.length, 4);
  for (const meta of created) assert.deepEqual(meta, { cwd, origin: 'side' });
});
