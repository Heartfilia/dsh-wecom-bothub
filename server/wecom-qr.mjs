/**
 * 企业微信智能机器人「扫码创建」。
 *
 * 腾讯的一次性授权流程（与 dsh-im 等插件一致）：
 *   GET https://work.weixin.qq.com/ai/qc/generate?source=<标签>&plat=<1|2|3>
 *     → { data: { scode, auth_url } }
 *   GET https://work.weixin.qq.com/ai/qc/query_result?scode=<scode>
 *     → { data: { status: 'init' | 'success' | 'expired' | 'timeout' | 'fail' } }
 *   成功时返回 data.bot_info.botid / data.bot_info.secret，等价于手动创建机器人后拿到的凭据。
 *
 * 这里只做取码、轮询和校验；凭据落库与连接由路由层负责。
 */
import { randomBytes } from 'node:crypto';
import qrcode from 'qrcode-generator';

const GENERATE_URL = 'https://work.weixin.qq.com/ai/qc/generate';
const POLL_URL = 'https://work.weixin.qq.com/ai/qc/query_result';
const QR_TTL_MS = 5 * 60_000;
const MAX_PENDING = 8;
const REQUEST_TIMEOUT_MS = 10_000;

function platformCode() {
  if (process.platform === 'win32') return 2;
  if (process.platform === 'linux') return 3;
  return 1;
}

function cleanString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

// 只接受腾讯官方域名的 https 授权页，避免把用户导向别处。
function safeAuthUrl(value) {
  const raw = cleanString(value);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.hostname === 'work.weixin.qq.com' && (!url.port || url.port === '443')
      ? url.href
      : null;
  } catch {
    return null;
  }
}

function encodeQr(text) {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const svg = code.createSvgTag({ cellSize: 3, margin: 8, scalable: true });
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

async function requestJson(fetchImpl, url, signal) {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = await fetchImpl(url, {
    method: 'GET',
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`企业微信二维码服务返回 HTTP ${response.status}`);
  return response.json();
}

/**
 * @param {object} [options]
 * @param {typeof fetch} [options.fetch] 便于测试注入
 * @param {string} [options.source] 授权页上显示的来源标签
 * @param {1|2|3} [options.platform]
 * @param {number} [options.ttlMs]
 */
export function createWecomQr({
  fetch: fetchImpl = globalThis.fetch,
  source = process.env.WECOM_QR_SOURCE || 'dsh-wecom-bothub',
  platform = platformCode(),
  ttlMs = QR_TTL_MS,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('需要可用的 fetch 实现');
  const sessions = new Map();
  const timer = setInterval(prune, 60_000);
  timer.unref?.();

  function prune() {
    const now = Date.now();
    for (const [id, session] of sessions) if (session.expiresAt <= now) sessions.delete(id);
  }

  return {
    /** 取一张一次性二维码：返回 { id, qr, expiresAt }。*/
    async start({ signal } = {}) {
      prune();
      if (sessions.size >= MAX_PENDING) throw new Error('二维码请求过于频繁，请稍后再试');
      const url = new URL(GENERATE_URL);
      url.searchParams.set('source', source);
      url.searchParams.set('plat', String(platform));
      const body = await requestJson(fetchImpl, url, signal);
      const scode = cleanString(body?.data?.scode);
      const authUrl = safeAuthUrl(body?.data?.auth_url);
      if (!scode || !authUrl) throw new Error('企业微信返回的二维码数据不完整');
      const id = randomBytes(12).toString('base64url');
      const expiresAt = Date.now() + ttlMs;
      sessions.set(id, { scode, expiresAt });
      return { id, qr: encodeQr(authUrl), expiresAt };
    },

    /** 轮询扫码结果：{ status: 'waiting' | 'success' | 'expired' | 'failed', botId?, secret?, message? }。*/
    async poll(id, { signal } = {}) {
      const key = String(id || '');
      const session = sessions.get(key);
      if (!session) return { status: 'expired' };
      if (session.expiresAt <= Date.now()) {
        sessions.delete(key);
        return { status: 'expired' };
      }
      const url = new URL(POLL_URL);
      url.searchParams.set('scode', session.scode);
      const body = await requestJson(fetchImpl, url, signal);
      const state = cleanString(body?.data?.status)?.toLowerCase();
      if (state === 'success') {
        const botId = cleanString(body?.data?.bot_info?.botid);
        const secret = cleanString(body?.data?.bot_info?.secret);
        sessions.delete(key);
        if (!botId || !secret) return { status: 'failed', message: '企业微信未返回机器人凭据，请重试' };
        return { status: 'success', botId, secret };
      }
      if (state === 'expired' || state === 'timeout') {
        sessions.delete(key);
        return { status: 'expired' };
      }
      if (state === 'fail' || state === 'failed' || state === 'error') {
        sessions.delete(key);
        return { status: 'failed', message: '授权未通过，请重新扫码' };
      }
      return { status: 'waiting' };
    },

    dispose() {
      clearInterval(timer);
      sessions.clear();
    },
  };
}
