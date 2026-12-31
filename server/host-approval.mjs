import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { store, bus } from './store.mjs';
import { isOwnerTurn } from './roles.mjs';

const verifier = fileURLToPath(new URL('./confirm-owner.swift', import.meta.url));

export function localWorkbench(req, write = false) {
  const h = req.headers;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)
    || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(h.host || '')
    || Object.keys(h).some(k => k === 'forwarded' || k.startsWith('x-forwarded-') || k === 'x-real-ip')
    || !req.url?.startsWith('/wecom/api/') || h['sec-fetch-site'] !== 'same-origin') return false;
  return !write || (!!h['x-hub-token'] && h.origin === `${req.socket.encrypted ? 'https' : 'http'}://${h.host}`
    && /^application\/json(?:;|$)/i.test(h['content-type'] || ''));
}

function authenticate(id, tool, signal, timeout) {
  if (process.platform !== 'darwin' || signal.aborted || timeout <= 0) return false;
  return new Promise(resolve => {
    execFile('/usr/bin/swift', [verifier, id.slice(-8), tool.replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 60)], {
      cwd: '/', env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME }, signal, timeout, maxBuffer: 65536,
    }, error => resolve(!error));
  });
}

// Only active requests hold the actual arguments. Neither history nor IM receives this payload.
export class HostApprovals {
  pending = new Map();
  constructor(verify = authenticate) { this.verify = verify; }

  view(record, local) {
    if (!record.host) return record;
    const live = local && record.status === 'pending' && record.expiresAt > Date.now() && this.pending.get(record.id);
    return { ...record, localDecision: !!live, ...(live ? live.details : {}) };
  }

  wait(chat, turn, request, signal, args) {
    const id = `host_${randomUUID()}`;
    const { convId, sessionId } = chat;
    const expiresAt = turn.hostApprovalDeadline;
    const controller = new AbortController();
    const call = chat.toolCalls.get(request.callId);
    const valid = () => !signal.aborted && !chat.internal && !chat.toolsLocked && chat.current === turn
      && chat.toolCalls.get(request.callId) === call && call?.name === request.toolName
      && (typeof call.args === 'string' ? call.args : JSON.stringify(call.args)) === args
      && isOwnerTurn(store.getConversation(convId), turn);
    if (!valid() || Date.now() >= expiresAt) return Promise.resolve('rejected');
    return new Promise((resolve, reject) => {
      const abort = () => finish('cancelled', 'abort');
      const changed = e => { if (e.convId === convId && !valid()) finish('cancelled', '角色已变更'); };
      const finish = (outcome, by) => {
        if (!this.pending.delete(id)) return false;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        bus.off('members', changed);
        controller.abort();
        try {
          if (by === 'timeout' || Date.now() >= expiresAt) {
            turn.hostApprovalExpired = true;
            outcome = 'rejected'; by = 'timeout';
          } else if (!valid()) { outcome = 'cancelled'; by = 'abort'; }
          store.decideApproval(id, outcome, by);
        } catch (error) { reject(error); return false; }
        resolve(outcome);
        return by === '本机用户';
      };
      const timer = setTimeout(() => finish('rejected', 'timeout'), Math.max(1, expiresAt - Date.now()));
      this.pending.set(id, { finish, valid, expiresAt, controller, tool: request.toolName,
        details: { args, reason: request.reason || 'DSH 请求本机授权' } });
      signal.addEventListener('abort', abort, { once: true });
      bus.on('members', changed);
      try {
        store.createApproval({ id, convId, sessionId, toolName: request.toolName, expiresAt,
          reason: 'DSH 本机授权', args: '详细参数仅在本机待审批期间显示' });
      } catch (error) { abort(); reject(error); }
    });
  }

  async decide(id, outcome) {
    const entry = this.pending.get(id);
    if (!entry || !['rejected', 'allowed-once'].includes(outcome)) return false;
    if (!entry.valid() || Date.now() >= entry.expiresAt) { entry.finish('cancelled', 'abort'); return false; }
    if (outcome === 'allowed-once') {
      if (entry.verifying) return false;
      entry.verifying = true;
      let verified = false;
      try { verified = await this.verify(id, entry.tool, entry.controller.signal, entry.expiresAt - Date.now()); }
      catch { /* no local verification, no grant */ }
      if (verified !== true) { entry.finish('rejected', '本机验证未通过'); return false; }
    }
    return entry.finish(outcome, '本机用户');
  }

  dispose() { for (const entry of this.pending.values()) entry.finish('cancelled', 'dispose'); }
}
