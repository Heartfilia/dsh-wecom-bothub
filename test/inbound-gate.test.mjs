import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inboundDecision, shouldSendDenialNotice, denialText } from '../server/safety.mjs';

test('白名单为空且未开公开模式：默认拒绝所有人', () => {
  assert.deepEqual(inboundDecision('u1', {}), { allowed: false, reason: 'no-whitelist' });
  assert.deepEqual(inboundDecision('u1', { users: [], publicMode: false }), { allowed: false, reason: 'no-whitelist' });
});

test('白名单为空但显式开启公开模式：放行', () => {
  assert.deepEqual(inboundDecision('u1', { users: [], publicMode: true }), { allowed: true, reason: 'public-mode' });
});

test('配置白名单后只有名单内的人放行', () => {
  assert.deepEqual(inboundDecision('u1', { users: ['u1'] }), { allowed: true, reason: 'whitelisted' });
  assert.deepEqual(inboundDecision('u2', { users: ['u1'] }), { allowed: false, reason: 'not-whitelisted' });
});

test('公开模式不能覆盖非空白名单（白名单优先）', () => {
  assert.deepEqual(inboundDecision('u2', { users: ['u1'], publicMode: true }), { allowed: false, reason: 'not-whitelisted' });
});

test('缺少发送者 ID 时一律拒绝，公开模式也不例外', () => {
  assert.deepEqual(inboundDecision('', { users: ['u1'] }), { allowed: false, reason: 'no-sender' });
  assert.deepEqual(inboundDecision('', { users: [], publicMode: true }), { allowed: false, reason: 'no-sender' });
});

test('拒绝提示 5 分钟内只发一次', () => {
  assert.equal(shouldSendDenialNotice('conv-a', 60_000), true);
  assert.equal(shouldSendDenialNotice('conv-a', 60_000), false);
  assert.equal(shouldSendDenialNotice('conv-b', 60_000), true);
});

test('拒绝文案区分「无白名单」与「不在名单」', () => {
  assert.match(denialText('no-whitelist'), /白名单/);
  assert.match(denialText('not-whitelisted'), /不在/);
});
