/**
 * 平台扫码接入（飞书 / 钉钉）。
 *
 * - 飞书：官方 SDK 的 registerApp()，回调给出二维码与最终 client_id/client_secret。
 * - 钉钉：官方设备注册三接口
 *     POST oapi.dingtalk.com/app/registration/init   {source}      → nonce
 *     POST oapi.dingtalk.com/app/registration/begin  {nonce}       → device_code + verification_uri_complete
 *     POST oapi.dingtalk.com/app/registration/poll   {device_code} → status + client_id/client_secret
 *
 * 与企业微信一样，只负责取码/轮询；凭据落库与连接由路由层完成。
 */
import { randomBytes } from 'node:crypto';
import qrcode from 'qrcode-generator';
import { log } from '../store.mjs';

const DING_BASE = 'https://oapi.dingtalk.com';
const DING_SOURCE = 'DING_DWS_CLAW';
const TTL_MS = 5 * 60_000;
const MAX_PENDING = 8;

function qrDataUrl(text) {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const svg = code.createSvgTag({ cellSize: 3, margin: 8, scalable: true });
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

function cleanString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

async function postJson(url, body, signal) {
  const timeout = AbortSignal.timeout(10_000);
  const response = await fetch(url, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]);
}

export function createPlatformQr() {
  /** @type {Map<string, any>} key = `${platform}:${sid}` */
  const sessions = new Map();
  const timer = setInterval(prune, 60_000);
  timer.unref?.();

  function prune() {
    const now = Date.now();
    for (const [key, session] of sessions) {
      if (session.expiresAt > now) continue;
      try { session.controller?.abort(); } catch { /* ignore */ }
      sessions.delete(key);
    }
  }

  function add(platform, session) {
    prune();
    if (sessions.size >= MAX_PENDING) throw new Error('二维码请求过于频繁，请稍后再试');
    const sid = randomBytes(12).toString('base64url');
    sessions.set(`${platform}:${sid}`, session);
    return sid;
  }

  function get(platform, sid) {
    return sessions.get(`${platform}:${sid}`) || null;
  }

  return {
    /** 飞书：扫码创建自建应用 */
    async startFeishu() {
      const lark = await import('@larksuiteoapi/node-sdk');
      let resolveQr;
      let rejectQr;
      const qrReady = new Promise((resolve, reject) => { resolveQr = resolve; rejectQr = reject; });
      const controller = new AbortController();
      const session = {
        status: 'waiting', qr: null, error: null, credentials: null,
        expiresAt: Date.now() + TTL_MS, controller,
      };

      const finished = lark.registerApp({
        source: 'dsh-wecom-bothub',
        signal: controller.signal,
        onQRCodeReady: (info) => {
          session.qr = qrDataUrl(info.url);
          session.expiresAt = Date.now() + Math.max(60, Number(info.expireIn) || 300) * 1000;
          resolveQr(info);
        },
        onStatusChange: () => { /* 轮询节奏由 SDK 控制，状态仍按 waiting 展示 */ },
      });
      finished.then((result) => {
        session.status = 'success';
        session.credentials = { appId: result.client_id, appSecret: result.client_secret };
      }).catch((error) => {
        session.status = 'failed';
        session.error = error.message;
        rejectQr(error);
      });

      const sid = add('feishu', session);
      try {
        await withTimeout(qrReady, 15_000, '飞书授权页没有返回二维码');
      } catch (error) {
        sessions.delete(`feishu:${sid}`);
        controller.abort();
        throw error;
      }
      return { sid, qr: session.qr, expiresAt: session.expiresAt };
    },

    async pollFeishu(sid) {
      const session = get('feishu', sid);
      if (!session) return { status: 'expired' };
      if (session.expiresAt <= Date.now() && session.status !== 'success') {
        session.controller?.abort();
        sessions.delete(`feishu:${sid}`);
        return { status: 'expired' };
      }
      if (session.status === 'success') {
        sessions.delete(`feishu:${sid}`);
        return { status: 'success', credentials: session.credentials };
      }
      if (session.status === 'failed') {
        sessions.delete(`feishu:${sid}`);
        return { status: 'failed', message: session.error || '飞书授权未通过' };
      }
      return { status: 'waiting' };
    },

    /** 钉钉：设备注册换取机器人应用凭据 */
    async startDingtalk() {
      const init = await postJson(`${DING_BASE}/app/registration/init`, { source: DING_SOURCE });
      if (Number(init.errcode) !== 0) throw new Error(init.errmsg || '钉钉注册初始化失败');
      const nonce = cleanString(init.nonce);
      if (!nonce) throw new Error('钉钉注册未返回 nonce');

      const begun = await postJson(`${DING_BASE}/app/registration/begin`, { nonce });
      if (Number(begun.errcode) !== 0) throw new Error(begun.errmsg || '钉钉注册启动失败');
      const deviceCode = cleanString(begun.device_code);
      const verificationUrl = cleanString(begun.verification_uri_complete);
      if (!deviceCode || !verificationUrl) throw new Error('钉钉注册未返回完整二维码信息');

      const session = {
        status: 'waiting', deviceCode, error: null, credentials: null,
        expiresAt: Date.now() + (Number(begun.expires_in) || 600) * 1000,
        intervalMs: Math.max(2, Number(begun.interval) || 5) * 1000,
      };
      const sid = add('dingtalk', session);
      return { sid, qr: qrDataUrl(verificationUrl), expiresAt: session.expiresAt };
    },

    async pollDingtalk(sid) {
      const session = get('dingtalk', sid);
      if (!session) return { status: 'expired' };
      if (session.expiresAt <= Date.now()) {
        sessions.delete(`dingtalk:${sid}`);
        return { status: 'expired' };
      }
      const body = await postJson(`${DING_BASE}/app/registration/poll`, { device_code: session.deviceCode });
      const state = cleanString(body.status)?.toUpperCase();
      if (state === 'SUCCESS') {
        const clientId = cleanString(body.client_id);
        const clientSecret = cleanString(body.client_secret);
        sessions.delete(`dingtalk:${sid}`);
        if (!clientId || !clientSecret) return { status: 'failed', message: '钉钉未返回应用凭据' };
        return { status: 'success', credentials: { clientId, clientSecret } };
      }
      if (state === 'FAIL') {
        sessions.delete(`dingtalk:${sid}`);
        return { status: 'failed', message: cleanString(body.fail_reason) || '钉钉授权未通过' };
      }
      if (state === 'EXPIRED') {
        sessions.delete(`dingtalk:${sid}`);
        return { status: 'expired' };
      }
      return { status: 'waiting' };
    },

    dispose() {
      clearInterval(timer);
      for (const session of sessions.values()) {
        try { session.controller?.abort(); } catch { /* ignore */ }
      }
      sessions.clear();
    },
  };
}
