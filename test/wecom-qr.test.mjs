import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createWecomQr } from '../server/wecom-qr.mjs';

const AUTH_URL = 'https://work.weixin.qq.com/ai/qc/c?s=abc123&hide_more_btn=true&for_native=true';

/** 最小 fetch 替身：记录调用，按 URL 返回预置响应。 */
function fakeFetch(respond) {
  const calls = [];
  const impl = async (url) => {
    const href = String(url);
    calls.push(href);
    const payload = respond(href);
    if (payload instanceof Error) throw payload;
    return { ok: true, status: 200, json: async () => payload };
  };
  return { impl, calls };
}

function makeQr(t, respond, options = {}) {
  const { impl, calls } = fakeFetch(respond);
  const qr = createWecomQr({ fetch: impl, ...options });
  t.after(() => qr.dispose());
  return { qr, calls };
}

test('取码：返回一次性 id、二维码图片和过期时间', async (t) => {
  const { qr, calls } = makeQr(t, () => ({ data: { scode: 'SCODE', auth_url: AUTH_URL } }));
  const started = await qr.start();
  assert.equal(typeof started.id, 'string');
  assert.ok(started.id.length >= 8);
  assert.match(started.qr, /^data:image\/svg\+xml;base64,/);
  assert.ok(started.expiresAt > Date.now());
  assert.match(calls[0], /\/ai\/qc\/generate\?/);
  assert.match(calls[0], /source=dsh-wecom-bothub/);
  assert.match(calls[0], /plat=[123]/);
});

test('取码：拒绝非腾讯域名的授权页', async (t) => {
  const { qr } = makeQr(t, () => ({ data: { scode: 'S', auth_url: 'https://evil.example.com/qr' } }));
  await assert.rejects(qr.start(), /二维码数据不完整|不完整/);
});

test('取码：缺少 scode 时报错', async (t) => {
  const { qr } = makeQr(t, () => ({ data: { auth_url: AUTH_URL } }));
  await assert.rejects(qr.start(), /二维码数据不完整/);
});

test('轮询：未扫码时保持 waiting', async (t) => {
  const { qr } = makeQr(t, (href) => href.includes('/generate')
    ? { data: { scode: 'SCODE', auth_url: AUTH_URL } }
    : { data: { status: 'init' } });
  const { id } = await qr.start();
  assert.deepEqual(await qr.poll(id), { status: 'waiting' });
});

test('轮询：成功后返回凭据，且会话只能用一次', async (t) => {
  const { qr, calls } = makeQr(t, (href) => {
    if (href.includes('/generate')) return { data: { scode: 'SCODE-1', auth_url: AUTH_URL } };
    return { data: { status: 'success', bot_info: { botid: 'bot-1', secret: 's3cret' } } };
  });
  const { id } = await qr.start();
  assert.deepEqual(await qr.poll(id), { status: 'success', botId: 'bot-1', secret: 's3cret' });
  assert.match(calls.at(-1), /scode=SCODE-1/);
  assert.deepEqual(await qr.poll(id), { status: 'expired' });
});

test('轮询：过期与失败状态映射', async (t) => {
  const { qr } = makeQr(t, (href) => href.includes('/generate')
    ? { data: { scode: 'S', auth_url: AUTH_URL } }
    : { data: { status: 'timeout' } });
  const { id } = await qr.start();
  assert.deepEqual(await qr.poll(id), { status: 'expired' });

  const second = makeQr(t, (href) => href.includes('/generate')
    ? { data: { scode: 'S2', auth_url: AUTH_URL } }
    : { data: { status: 'fail' } });
  const started = await second.qr.start();
  assert.equal((await second.qr.poll(started.id)).status, 'failed');
});

test('轮询：本地已过期的二维码不再请求腾讯', async (t) => {
  const { qr, calls } = makeQr(t, () => ({ data: { scode: 'S', auth_url: AUTH_URL } }), { ttlMs: -1 });
  const { id } = await qr.start();
  const before = calls.length;
  assert.deepEqual(await qr.poll(id), { status: 'expired' });
  assert.equal(calls.length, before);
});

test('轮询：未知 id 直接按过期处理', async (t) => {
  const { qr } = makeQr(t, () => ({ data: {} }));
  assert.deepEqual(await qr.poll('nope'), { status: 'expired' });
});

test('取码：网络异常原样抛出，由路由层转成提示', async (t) => {
  const { qr } = makeQr(t, () => new Error('boom'));
  await assert.rejects(qr.start(), /boom/);
});

test('取码：并发未完成的二维码有上限', async (t) => {
  const { qr } = makeQr(t, () => ({ data: { scode: 'S', auth_url: AUTH_URL } }));
  for (let i = 0; i < 8; i += 1) await qr.start();
  await assert.rejects(qr.start(), /过于频繁/);
});
