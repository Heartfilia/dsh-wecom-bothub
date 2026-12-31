import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-host-approval-'));
const { store, getApiToken } = await import('../server/store.mjs');
const { HostApprovals } = await import('../server/host-approval.mjs');
const { DshEngine } = await import('../server/dsh-engine.mjs');
const { setDshEngine } = await import('../server/engine.mjs');
const { createRouter } = await import('../server/routes.mjs');

function fixture(t, id, verify) {
  store.upsertConversation({ id, type: 'group', chatid: id, platform: 'wecom' });
  const receive = senderId => store.addMessage({ convId: id, role: 'user', content: '检查', source: 'wecom', meta: { platform: 'wecom', senderId } });
  receive('admin'); receive('owner'); store.setMemberRole(id, 'owner', 'owner');
  const agent = {}, ctrl = new AbortController();
  const turn = { actorId: 'owner', messageId: receive('owner').id, ownerAtStart: true, signal: ctrl.signal, hostApprovalDeadline: Date.now() + 20000 };
  const args = '{"command":"test-command"}';
  const chat = { agent, sessionId: 'side', convId: id, current: turn, toolCalls: new Map([['c1',{name:'bash',args}]]) };
  const hostApprovals = new HostApprovals(verify);
  const engine = Object.assign(Object.create(DshEngine.prototype), { approvals: new Map(), hostApprovals, byAgent: new Map([[agent,chat]]) });
  setDshEngine(engine);
  const router = createRouter({});
  t.after(() => { hostApprovals.dispose(); router.dispose(); setDshEngine(null); });
  const request = { agent, callId: 'c1', toolName: 'bash', reason: '确认本次操作' };
  const answer = process.platform === 'darwin' ? engine.onApproval(request, () => assert.fail('不可重复发起原生审批'))
    : hostApprovals.wait(chat, turn, request, ctrl.signal, args);
  const [key] = hostApprovals.pending.keys();
  assert.ok(key);
  const host = '127.0.0.1:1234';
  async function api(outcome, overrides = {}, remoteAddress = '127.0.0.1') {
    const p = outcome ? `/api/approvals/${key}/decide` : '/api/approvals';
    const req = { url: '/wecom'+p, method: outcome ? 'POST' : 'GET', socket: { remoteAddress },
      headers: { host, origin:'http://'+host,'sec-fetch-site':'same-origin','content-type':'application/json','x-hub-token':getApiToken(), ...overrides } };
    const res = Object.assign(new EventEmitter(), { setHeader() {}, writeHead(code) { this.code = code; }, end(body) { this.body = JSON.parse(body); } });
    await router.handle(req, res, p, { outcome });
    return res;
  }
  return { api, engine, chat, key, ctrl, answer, hostApprovals, router };
}

test('仅本机可查看待批详情；普通群审批、跨站、转发、无凭据以及重复提交均无效', async t => {
  let checks = 0;
  const { api, key, engine, answer } = fixture(t,'g_local',async () => { checks++; return true; });
  assert.equal(store.pendingApprovals('g_local').length, 0);
  assert.equal(engine.decide(key, 'allowed-once', 'im:admin'), false);
  assert.equal((await api('allowed-once', {'x-hub-token':'wrong'})).code,401);
  assert.equal((await api('allowed-once', {origin:'https://example.org'})).code,403);
  assert.equal((await api('allowed-once', {'x-forwarded-for':'127.0.0.1'})).code,403);
  assert.equal((await api('allowed-once', {}, '10.0.0.2')).code,403);
  assert.equal((await api('always')).code,400);
  assert.equal(checks,0);
  assert.match((await api()).body.pending[0].args, /test-command/);
  assert.doesNotMatch(JSON.stringify((await api(null,{},'10.0.0.2')).body),/test-command/);
  assert.equal((await api('allowed-once')).body.approval.status,'allowed-once');
  assert.equal(await answer,'allowed-once');
  assert.equal((await api('allowed-once')).code,409);
  assert.equal(checks,1);
  assert.doesNotMatch(JSON.stringify(store.getApproval(key)),/test-command/);
});

test('验证期间转让角色、重复点击和晚到的确认不能放行', async t => {
  const gate = Promise.withResolvers();
  const { api, answer, key } = fixture(t,'g_transfer',() => gate.promise);
  const clicked = api('allowed-once');
  assert.equal((await api('allowed-once')).code,409);
  store.setMemberRole('g_transfer','admin','owner');
  gate.resolve(true);
  assert.equal((await clicked).code,409);
  assert.notEqual(await answer,'allowed-once');
  assert.equal(store.getApproval(key).status,'cancelled');
});

test('工作台超时不放行，关闭确认或验证失败也不放行', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = fixture(t,'g_expire',async () => false);
  t.mock.timers.tick(20000);
  assert.equal(await first.answer,'rejected');
  assert.equal(store.getApproval(first.key).decidedBy,'timeout');
  const second = fixture(t,'g_authfail',async () => false);
  assert.equal((await second.api('allowed-once')).code,409);
  assert.equal(await second.answer,'rejected');
  const third = fixture(t,'g_deny',() => assert.fail('拒绝时不应要求身份验证'));
  assert.equal((await third.api('rejected')).code,200);
  assert.equal(await third.answer,'rejected');
});

test('取消、换轮、工具参数被替换后不能沿用授权', async t => {
  const a = fixture(t,'g_cancel',async () => true);
  a.ctrl.abort();
  assert.equal(await a.answer,'cancelled');
  const b = fixture(t,'g_turn',async () => true);
  b.chat.current = { ...b.chat.current };
  assert.equal((await b.api('allowed-once')).code,409);
  assert.notEqual(await b.answer,'allowed-once');
  const c = fixture(t,'g_args',async () => true);
  c.chat.toolCalls.get('c1').args = '{}';
  assert.equal((await c.api('allowed-once')).code,409);
  assert.notEqual(await c.answer,'allowed-once');
});

test('SSE 仅向本机推送参数，结束后两端收到不含参数的状态；普通审批不走本机操作', async t => {
  const { router, chat, hostApprovals, ctrl, api, key } = fixture(t, 'g_sse', async () => true);
  const streams = [];
  for (const remoteAddress of ['127.0.0.1', '10.0.0.1']) {
    const frames = [];
    streams.push(frames);
    const res = Object.assign(new EventEmitter(), { setHeader() {}, writeHead() {}, end() {}, write(s) { if (s.startsWith('event: approval\n')) frames.push(s); } });
    await router.handle({ method:'GET', url:'/wecom/api/events', socket:{remoteAddress},
      headers: { host:'localhost:1234', 'sec-fetch-site':'same-origin', 'x-hub-token':getApiToken() } }, res, '/api/events', {});
  }
  const pending = hostApprovals.wait(chat, chat.current, { callId:'c1', toolName:'bash' }, ctrl.signal, chat.toolCalls.get('c1').args);
  assert.match(streams[0].at(-1), /test-command/);
  assert.doesNotMatch(streams[1].at(-1), /test-command/);
  ctrl.abort();
  assert.equal(await pending, 'cancelled');
  for (const frames of streams) {
    assert.match(frames.at(-1), /cancelled/);
    assert.doesNotMatch(frames.at(-1), /test-command/);
  }
  assert.equal((await api('allowed-once')).code, 409);
  assert.equal(store.getApproval(key).status, 'cancelled');
  store.createApproval({ id:'ordinary', toolName:'bash', convId:chat.convId });
  assert.deepEqual(store.pendingApprovals(chat.convId).map(a => a.id), ['ordinary']);
});
