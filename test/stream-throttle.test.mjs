import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTextThrottle } from '../server/stream-throttle.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('首次写入立即生效，密集增量合并成一次', async () => {
  const writes = [];
  const throttle = createTextThrottle((v) => writes.push(v), { intervalMs: 40 });
  throttle.push('a');
  assert.deepEqual(writes, ['a'], '第一次应立即写');
  throttle.push('ab'); throttle.push('abc'); throttle.push('abcd');
  assert.deepEqual(writes, ['a'], '窗口内的增量不应逐条写');
  await sleep(70);
  assert.deepEqual(writes, ['a', 'abcd'], '窗口结束只写最后一次');
});

test('flush 立即写出最后一段并清空定时器', async () => {
  const writes = [];
  const throttle = createTextThrottle((v) => writes.push(v), { intervalMs: 200 });
  throttle.push('x');
  throttle.push('xy');
  throttle.flush('final');
  assert.deepEqual(writes, ['x', 'final']);
  await sleep(220);
  assert.deepEqual(writes, ['x', 'final'], 'flush 后不应再写');
});

test('cancel 丢弃未写入的增量', async () => {
  const writes = [];
  const throttle = createTextThrottle((v) => writes.push(v), { intervalMs: 40 });
  throttle.push('a');
  throttle.push('b');
  throttle.cancel();
  await sleep(70);
  assert.deepEqual(writes, ['a']);
});
