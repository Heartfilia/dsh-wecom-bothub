import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// channel.mjs 会通过 store.mjs 建库：先把数据目录指到临时目录，避免污染仓库。
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-hub-data-'));

const { chunkText } = await import('../server/channel.mjs');

test('chunkText 按 4000 字节切分，且不丢内容', () => {
  const text = '中'.repeat(3000); // 每个字符 3 字节，共 9000 字节
  const parts = chunkText(text);
  assert.ok(parts.length >= 3);
  for (const part of parts) assert.ok(Buffer.byteLength(part) <= 4000);
  assert.equal(parts.join(''), text);
});

test('chunkText 空串返回一个空段', () => {
  assert.deepEqual(chunkText(''), ['']);
});

test('chunkText 短文本不切分', () => {
  assert.deepEqual(chunkText('你好'), ['你好']);
});
