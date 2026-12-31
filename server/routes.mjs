/**
 * API 路由层：独立运行（server/index.mjs）与 DSH 插件（lib/index.js）共用。
 * handle(req, res, pathname, body) → true 表示已处理
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { store, bus, log, getLogs, getApiToken, webMessage } from './store.mjs';
import { channel, chunkText } from './channel.mjs';
import { PRESETS, testProvider, listProviderModels } from './providers.mjs';
import { engineStatus, listAllModels, getDshEngine, dispatchAutoReply } from './engine.mjs';
import { ensureSkills, listSkillsWithStatus, defaultSkillIds, setDefaultSkillIds, enabledSkillsFor, searchStickers, stickerGallery, stickerImage, sendSticker, stickerPayload, stickerIntervals, DAFEIYU_SKILL_ID } from './skills.mjs';
import { normalizePermission, normalizeAuthorizationUsers, mergeHardDenyRules } from './safety.mjs';
import { fetchClipboardGif } from './clipboard-gif.mjs';
import { createWecomQr } from './wecom-qr.mjs';
import { platformStatus, configurePlatform, disconnectPlatform, savePlatformSettings } from './platforms/index.mjs';
import { createPlatformQr } from './platforms/qr.mjs';
import { createTextThrottle } from './stream-throttle.mjs';
import { enabledDshSkills, saveEnabledDshSkills } from './dsh-skills.mjs';
import { readCompat } from './compat.mjs';
import { capabilityCatalog, capabilitySettings, saveCapabilities } from './capabilities.mjs';
import { readFileSync } from 'node:fs';
import { accessMatrix, singleAccess } from './roles.mjs';
import { localWorkbench } from './host-approval.mjs';
import { listAccounts, publicAccounts, upsertByBotId, removeAccount, renameAccount } from './wecom-accounts.mjs';
import { connectAccount, disconnectAccount, connectAccounts, listChannelStates } from './channel.mjs';
import { sendText as sendOutboundText, sendImage as sendOutboundImage } from './outbound.mjs';

const PLUGIN_VERSION = (() => {
  try { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || ''; }
  catch { return ''; }
})();

const json = (res, code, data) => {
  if (res.writableEnded) return;
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
};

export const readBody = (req) => new Promise((r, reject) => {
  if (req.body !== undefined && req.body !== null) return r(req.body);
  const chunks = [];
  let size = 0, exceeded = false;
  req.on('data', (d) => {
    if (exceeded) return;
    size += Buffer.byteLength(d);
    if (size > 29 * 1024 * 1024) {
      exceeded = true;
      chunks.length = 0;
      reject(Object.assign(new Error('附件总大小过大，请减少图片后重试'), { statusCode: 413 }));
    } else chunks.push(Buffer.from(d));
  });
  req.on('end', () => { if (!exceeded) { try { r(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { r({}); } } });
  req.on('error', reject);
  req.on('aborted', () => reject(new Error('请求已中断')));
});

// 获取模型、测试、保存共用同一份连接参数。编辑时只有原接口可以沿用已保存的密钥。
function providerDraft(body, existing, { modelRequired = true } = {}) {
  const protocol = body.protocol || existing?.protocol || 'openai';
  if (!['openai', 'openai-responses', 'anthropic'].includes(protocol)) throw new Error('请选择支持的接口协议');
  let baseURL = String(body.baseURL ?? existing?.base_url ?? '').trim().replace(/\/+$/, '');
  if (!URL.canParse(baseURL) || !/^https?:\/\//i.test(baseURL)) throw new Error('接口地址应以 http:// 或 https:// 开头');
  const url = new URL(baseURL);
  if (url.username || url.password || url.search || url.hash) throw new Error('接口地址请使用不含账号、密码和查询参数的 Base URL');
  if (protocol === 'anthropic') baseURL = baseURL.replace(/\/v1(?:\/messages)?$/, '');
  else baseURL = baseURL.replace(/\/(?:responses|chat\/completions)$/, '');
  const supplied = String(body.apiKey || '').trim();
  const clearApiKey = body.clearApiKey === true;
  let apiKey = clearApiKey || supplied.includes('••••') ? '' : supplied;
  if (!apiKey && existing?.api_key && !clearApiKey) {
    if (!URL.canParse(existing.base_url) || new URL(existing.base_url).origin !== url.origin) {
      throw new Error('接口主机已更改，请填写新密钥或选择无需密钥');
    }
    apiKey = existing.api_key;
  }
  const model = String(body.model ?? existing?.model ?? '').trim();
  if (modelRequired && !model) throw new Error('请填写或选择模型 ID');
  const name = String(body.name || '').trim() || url.host;
  const { temperature, maxHistory, enabled, systemPrompt } = body;
  if (temperature != null && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)) throw new Error('温度应在 0 到 2 之间');
  if (maxHistory != null && (!Number.isInteger(maxHistory) || maxHistory < 0 || maxHistory > 50)) throw new Error('历史条数应为 0 到 50 的整数');
  return { name, protocol, baseURL, apiKey, clearApiKey, model, temperature, maxHistory, enabled, systemPrompt };
}

function providerUsage(id) {
  const spec = `p:${id}`;
  if (store.getSetting('defaultModel') === spec || store.getSetting('autoReplyProvider') === id) return '请先更换全局默认模型';
  const bound = store.listConversations().filter(c => c.model === spec);
  if (bound.length) return `还有 ${bound.length} 个会话单独使用此模型，请先切换这些会话的模型`;
}

const deliveryResult = message => ({ ok: message.status === 'ok', message: webMessage(message), error: message.error });

// 顺序提交，逐个记录已确认的分段，重试时跳过已成功的部分。
async function deliverManual(conv, msg) {
  const client = channel.client;
  const { delivery } = msg.meta;
  const text = delivery.textParts ? chunkText(msg.content) : [];
  const save = (status, error = '') => store.updateMessage(msg.id, { status, error, meta: msg.meta });
  if (msg.status !== 'pending') save('pending');
  while (delivery.sent < delivery.total) {
    const i = delivery.sent;
    try {
      if (channel.client !== client || conv.mock !== channel.mock) throw new Error('发送通道已更换，已停止后续投递');
      if (i < text.length) await sendOutboundText(conv, text[i]);
      else if (!await sendOutboundImage(conv, msg.images[i - text.length])) throw new Error('图片发送失败');
    } catch (error) {
      const uncertain = error.uncertain || /timeout|timed out|超时|ECONNRESET|socket hang up|连接中断/i.test(`${error.code} ${error.message}`);
      log('error', '人工回复发送失败:', error.message);
      return save(uncertain ? 'unknown' : 'error', error.message);
    }
    delivery.sent++;
    if (delivery.sent < delivery.total) save('pending');
  }
  log('info', `人工回复 → ${conv.id}（${delivery.sent} 项）`);
  return save('ok');
}

export function createRouter({ publicDir, checkCompat }) {
  // ---------- SSE ----------
  const sseClients = new Set();
  const localClients = new WeakSet();
  const approvalView = (a, local) => getDshEngine()?.hostApprovals?.view(a, local) ?? a;
  // 扫码接入的一次性二维码会话（短生命周期，只在内存里）
  const wecomQr = createWecomQr();
  const platformQr = createPlatformQr();
  const push = (event, data) => { for (const c of sseClients) c.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  const listeners = {
    message: m => push('message', webMessage(m)),
    conversation: c => push('conversation', c),
    members: data => push('members', data),
    log: l => push('log', l),
    approval: a => {
      for (const c of sseClients) c.write(`event: approval\ndata: ${JSON.stringify(approvalView(a, localClients.has(c)))}\n\n`);
    },
    prompts: () => push('prompts', store.listPrompts()),
    providers: () => push('providers', store.listProviders()),
    skills: async () => push('skills', { items: await listSkillsWithStatus(), defaults: defaultSkillIds() }),
    settings: () => push('status', statusPayload()),
    models: async () => push('models', await listAllModels()),
    status: () => push('status', statusPayload()),
  };
  for (const [key, listener] of Object.entries(listeners)) bus.on(key, listener);
  function dispose() {
    for (const [key, listener] of Object.entries(listeners)) bus.off(key, listener);
    for (const client of sseClients) client.end();
    sseClients.clear();
    wecomQr.dispose();
    platformQr.dispose();
  }

  function sse(res) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(': connected\n\n');
    sseClients.add(res);
    res.on('close', () => sseClients.delete(res));
  }

  function statusPayload() {
    const accounts = listAccounts();
    return {
      wecom: { status: channel.status, text: channel.statusText, configured: accounts.length > 0, accounts: accounts.length, mock: channel.mock },
      platforms: platformStatus(),
      version: PLUGIN_VERSION,
      compat: readCompat(),
      capabilities: capabilityCatalog(),
      autoReply: store.getSetting('autoReply', true),
      botName: store.getSetting('botName', '企微助手'),
      stickerFrequency: store.getSetting('stickerFrequency', 'normal'),
      stickerFavorites: store.getSetting('stickerFavorites', []),
      autoReplyProvider: store.getSetting('autoReplyProvider', null),
      authorizationUsers: normalizeAuthorizationUsers(store.getSetting('authorizationUsers', [])),
      engine: engineStatus(),
      permissions: store.listConversations().map(c => ({ convId: c.id, current: getDshEngine()?.currentPermission?.(c.id) || '' })),
      rules: store.getRules(),
    };
  }

  async function statePayload(local = false) {
    await checkCompat?.();
    const dsh = getDshEngine();
    return {
      ...statusPayload(),
      conversations: store.listConversations(),
      providers: store.listProviders(),
      presets: PRESETS,
      models: await listAllModels(),
      prompts: store.listPrompts(),
      skills: await listSkillsWithStatus(),
      permissionCatalog: dsh?.permissionCatalog?.() || { options: [], defaultPreset: '' },
      approvals: { pending: store.pendingApprovals().map(a => approvalView(a, local)), recent: store.listApprovals(null, 50) },
      defaults: {
        model: store.getSetting('defaultModel', 'dsh'),
        prompt: store.getSetting('defaultPrompt', ''),
        permission: store.getSetting('defaultPermission', ''),
        skills: defaultSkillIds(),
        dshCwd: store.getSetting('dshCwd', ''),
      },
      logs: getLogs(),
    };
  }

  async function handle(req, res, p, body) {
    // CORS：默认不跨域，仅允许同源；确需跨域时用 WECOM_HUB_CORS_ORIGIN 显式指定
    const corsOrigin = process.env.WECOM_HUB_CORS_ORIGIN || '';
    if (corsOrigin) res.setHeader('access-control-allow-origin', corsOrigin);
    res.setHeader('access-control-allow-headers', 'content-type, x-hub-token');
    res.setHeader('access-control-allow-methods', 'GET, POST, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return true; }

    // API 鉴权：所有 /api 请求（含 SSE）必须携带本地令牌。
    // 令牌由页面启动时从 /hub-auth.js 注入（该文件同源才可读，跨站脚本拿不到）。
    if (p.startsWith('/api/')) {
      const token = getApiToken();
      const provided = req.headers['x-hub-token'] || new URL(req.url, 'http://x').searchParams.get('token') || '';
      if (provided !== token) { json(res, 401, { error: 'unauthorized' }); return true; }
    }

    const method = req.method || 'GET';
    const query = new URL(req.url, 'http://x').searchParams;
    let m;

    const local = localWorkbench(req);
    if (p === '/api/events' && method === 'GET') { if (local) localClients.add(res); sse(res); return true; }
    if (p === '/api/state' && method === 'GET') { json(res, 200, await statePayload(local)); return true; }
    if (p === '/api/conversations' && method === 'GET') { json(res, 200, store.listConversations()); return true; }
    if (p === '/api/clipboard/gif' && method === 'POST') {
      try {
        if (typeof body.url !== 'string' || body.url.length > 8192) throw new Error('图片地址无效');
        json(res, 200, { url: await fetchClipboardGif(body.url) });
      } catch (e) { json(res, 400, { error: e.message }); }
      return true;
    }

    if ((m = p.match(/^\/api\/media\/(\d+)\/(\d+)$/)) && method === 'GET') {
      const url = store.getImage(Number(m[1]), Number(m[2]));
      const kind = /^data:(image\/(?:gif|png|jpe?g|webp|avif|bmp|heic));base64,/i.exec(url || '');
      if (!kind) { json(res, 404, { error: '图片不可用' }); return true; }
      res.writeHead(200, { 'content-type': kind[1], 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' });
      res.end(Buffer.from(url.slice(kind[0].length), 'base64')); return true;
    }
    if ((m = p.match(/^\/api\/conversations\/([^/]+)\/messages$/)) && method === 'GET') {
      const before = Number(query.get('before') ?? Number.MAX_SAFE_INTEGER);
      const limit = Number(query.get('limit') ?? 40);
      if (!Number.isSafeInteger(before) || before < 1 || !Number.isInteger(limit) || limit < 1 || limit > 200) {
        json(res, 400, { error: '无效的分页参数' }); return true;
      }
      const page = store.messagePage(m[1], before, limit);
      const since = page.hasMore ? page.messages[0].created : 0;
      const until = query.has('before') ? store.getMessage(before)?.created ?? Date.now() : Date.now();
      json(res, 200, { ...page, names: store.memberNames(m[1]), conversation: store.getConversation(m[1]), approvals: store.conversationApprovals(m[1], since, until).map(a => approvalView(a, local)) });
      return true;
    }
    if ((m = p.match(/^\/api\/conversations\/([^/]+)\/members$/)) && ['GET','PUT'].includes(method)) {
      const conv = store.getConversation(m[1]);
      if (conv?.type !== 'group') { json(res, 404, { error: '群聊不存在' }); return true; }
      if (method === 'PUT') {
        const { userId, nickname, memory } = body;
        if (typeof userId !== 'string' || typeof nickname !== 'string' || nickname.length > 32 || /[\r\n]/.test(nickname)
          || (!userId && nickname) || typeof memory !== 'string' || memory.length > 1000) {
          json(res, 400, { error: '请检查成员、昵称和记忆内容' }); return true;
        }
        if (!store.saveMember(conv.id, userId, nickname.trim(), memory.trim())) { json(res, 404, { error: '该成员没有在本群发过消息' }); return true; }
      }
      json(res, 200, store.groupMembers(conv.id));
      return true;
    }
    // 群成员角色：owner 全群唯一，管理员可多人
    if ((m = p.match(/^\/api\/conversations\/([^/]+)\/members\/([^/]+)\/role$/)) && method === 'POST') {
      const conv = store.getConversation(m[1]);
      if (conv?.type !== 'group') { json(res, 404, { error: '群聊不存在' }); return true; }
      const members = store.setMemberRole(conv.id, decodeURIComponent(m[2]), body.role);
      if (!members) { json(res, 400, { error: '请检查成员和角色（owner / admin / member）' }); return true; }
      json(res, 200, members); return true;
    }
    // 会话能力矩阵：群聊按角色，单聊按「跟随全局 / 自定义」
    if ((m = p.match(/^\/api\/conversations\/([^/]+)\/access$/)) && ['GET','POST'].includes(method)) {
      const conv = store.getConversation(m[1]);
      if (!conv) { json(res, 404, { error: '会话不存在' }); return true; }
      const isGroup = conv.type === 'group';
      if (method === 'POST' && body?.reset === true) {
        store.setConversationAccess(conv.id, {});
        json(res, 200, { ok: true, access: isGroup ? accessMatrix(store.getConversation(conv.id)) : singleAccess(store.getConversation(conv.id)) });
        return true;
      }
      if (method === 'POST') {
        if (isGroup) {
          const { member, admin } = accessMatrix(conv);
          const clean = { member, admin };
          for (const role of ['member', 'admin']) {
            for (const [key, value] of Object.entries(body?.[role] || {})) {
              if (Object.hasOwn(clean[role], key) && typeof value === 'boolean') clean[role][key] = value;
            }
          }
          store.setConversationAccess(conv.id, clean);
          json(res, 200, { ok: true, access: accessMatrix(store.getConversation(conv.id)) }); return true;
        }
        const mode = body?.mode === 'custom' ? 'custom' : 'inherit';
        const values = singleAccess(conv).values;
        for (const [key, value] of Object.entries(body?.values || {})) {
          if (Object.hasOwn(values, key) && typeof value === 'boolean') values[key] = value;
        }
        store.setConversationAccess(conv.id, { single: { mode, values } });
        json(res, 200, { ok: true, access: singleAccess(store.getConversation(conv.id)) }); return true;
      }
      json(res, 200, { access: isGroup ? accessMatrix(conv) : singleAccess(conv), defaults: capabilitySettings(), conversation: conv }); return true;
    }
    if ((m = p.match(/^\/api\/conversations\/([^/]+)\/read$/)) && method === 'POST') {
      if (!Number.isSafeInteger(body.through) || body.through < 1) { json(res, 400, { error: '未指定已读位置' }); return true; }
      const conversation = store.markRead(m[1], body.through);
      json(res, 200, { ok: !!conversation, conversation });
      return true;
    }
    if ((m = p.match(/^\/api\/conversations\/([^/]+)\/auto-reply$/)) && method === 'POST') {
      store.setAutoReply(m[1], !!body.enabled); json(res, 200, { ok: true }); return true;
    }
    if ((m = p.match(/^\/api\/conversations\/([^/]+)\/settings$/)) && method === 'POST') {
      if ('stickerFrequency' in body && body.stickerFrequency !== '' && (typeof body.stickerFrequency !== 'string' || !Object.hasOwn(stickerIntervals, body.stickerFrequency))) {
        json(res, 400, { error: '无效的配图频率' }); return true;
      }
      if (body.model?.startsWith('p:') && !store.getProviderRaw(body.model.slice(2))?.enabled) {
        json(res, 400, { error: '此直连模型已停用或不存在' }); return true;
      }
      const remark = typeof body.remark === 'string' ? body.remark.trim().slice(0, 50) : undefined;
      const permission = body.permission === undefined ? undefined : (body.permission ? normalizePermission(body.permission) : '');
      const conv = store.setConversationSettings(m[1], { model: body.model, promptId: body.promptId, permission, remark, stickerFrequency: body.stickerFrequency });
      if (conv && (body.model !== undefined || body.promptId !== undefined || body.permission !== undefined)) await getDshEngine()?.applyConversationSettings?.(conv);
      json(res, 200, { ok: true, conversation: conv, currentPermission: getDshEngine()?.currentPermission?.(m[1]) || '' });
      return true;
    }
    if ((m = p.match(/^\/api\/conversations\/([^/]+)\/reset$/)) && method === 'POST') {
      if (!store.getConversation(m[1])) { json(res, 404, { error: '会话不存在' }); return true; }
      store.resetContext(m[1], '工作台已重置会话上下文');
      await getDshEngine()?.reset(m[1]);
      json(res, 200, { ok: true }); return true;
    }
    // 人工回复（直接发送到企微，支持文本 + 图片）
    if ((m = p.match(/^\/api\/conversations\/([^/]+)\/(reply|retry)$/)) && method === 'POST') {
      const conv = store.getConversation(m[1]);
      if (!conv) { json(res, 404, { error: '会话不存在' }); return true; }
      if (conv.mock !== channel.mock) { json(res, 409, { error: '当前发送模式与会话不符，请切换至对应会话' }); return true; }
      if (m[2] === 'retry') {
        const msg = Number.isSafeInteger(body.messageId) && store.getMessage(body.messageId);
        if (!msg || msg.convId !== conv.id || msg.source !== 'manual' || !msg.meta.delivery) {
          json(res, 400, { error: '本条消息没有可重试的发送记录' }); return true;
        }
        if (msg.status === 'unknown' && body.confirmUnknown !== true) {
          json(res, 409, { error: '请先在企微核实是否收到，再确认重试' }); return true;
        }
        const result = ['error', 'unknown'].includes(msg.status) ? await deliverManual(conv, msg) : msg;
        json(res, 200, deliveryResult(result)); return true;
      }
      const text = String(body.text || '').trim();
      let images = Array.isArray(body.images) ? body.images : [];
      let sticker;
      if (body.stickerId) {
        if (text || images.length || typeof body.stickerId !== 'string') { json(res, 400, { error: '请单独选择一张表情' }); return true; }
        try {
          const payload = await stickerPayload(DAFEIYU_SKILL_ID, conv, { id: body.stickerId });
          images = [payload.dataUrl];
          sticker = { stickerId: payload.item.id, skillId: DAFEIYU_SKILL_ID, caption: payload.item.caption };
        } catch (e) { json(res, 400, { error: e.message }); return true; }
      }
      if (images.length > 9 || images.some(u => typeof u !== 'string' || !/^data:image\/[a-z]+;base64,.+/i.test(u))) {
        json(res, 400, { error: '图片不可用或超过 9 张' }); return true;
      }
      if (!text && !images.length) { json(res, 400, { error: '内容为空' }); return true; }
      const requestId = String(body.requestId || '').slice(0, 128) || undefined;
      const existing = requestId && store.manualRequest(conv.id, requestId);
      if (existing) {
        if (existing.content !== (text || '[图片]') || JSON.stringify(existing.images) !== JSON.stringify(images)) {
          json(res, 409, { error: '发送内容已更改，请重新提交' }); return true;
        }
        json(res, 200, deliveryResult(existing)); return true;
      }
      const textParts = text ? chunkText(text).length : 0;
      const delivery = { total: textParts + images.length, textParts, sent: 0 };
      const msg = store.addMessage({ convId: conv.id, role: 'assistant', content: text || '[图片]', source: 'manual',
        status: 'pending', images, meta: { operator: body.operator || 'web', requestId, delivery, ...sticker } });
      json(res, 200, deliveryResult(await deliverManual(conv, msg)));
      return true;
    }
    // 从工作台向 Agent 提问（不发送到企微，仅在工作台内展示，支持图片）
    if ((m = p.match(/^\/api\/conversations\/([^/]+)\/ask$/)) && method === 'POST') {
      const conv = store.getConversation(m[1]);
      if (!conv) { json(res, 404, { error: '会话不存在' }); return true; }
      const text = String(body.text || '').trim();
      const images = Array.isArray(body.images) ? body.images.filter((u) => typeof u === 'string' && u.startsWith('data:image/')).slice(0, 9) : [];
      if (!text && !images.length) { json(res, 400, { error: '内容为空' }); return true; }
      const question = store.addMessage({ convId: conv.id, role: 'user', content: text || '[图片]', source: 'web', images, meta: { operator: body.operator || 'web' } });
      const draft = store.addMessage({ convId: conv.id, role: 'assistant', content: '', source: 'auto:internal', status: 'streaming', meta: { internal: true, streaming: true } });
      let statusLine = '';
      // 增量合并写入：约 120ms 一次，避免每个 token 都落库 + 推 SSE 把事件循环堵住
      const throttle = createTextThrottle(
        (content) => store.updateMessage(draft.id, { content, meta: { ...draft.meta, status: statusLine } }),
        { intervalMs: 120 },
      );
      dispatchAutoReply(conv, text || '请描述这张图片', images, {
        internal: true, messageId: question.id, actorId: '',
        onDelta: (content) => throttle.push(content),
        onStatus: (s) => {
          statusLine = s.kind === 'tool' ? `正在执行 ${s.name}…` : '';
          store.updateMessage(draft.id, { meta: { ...draft.meta, status: statusLine } });
        },
      }).then((r) => {
        throttle.flush(r.text);
        store.updateMessage(draft.id, { status: 'ok', content: r.text, meta: { internal: true, tools: r.tools || [], promptId: r.promptId || '', model: r.model || r.provider?.name || '' } });
      }).catch((e) => {
        throttle.cancel();
        store.updateMessage(draft.id, { status: 'error', content: `回复失败：${e.message}`, error: e.message, meta: { internal: true } });
      });
      json(res, 202, { ok: true, draft }); return true;
    }

    // ---- 全局设置 ----
    if (p === '/api/settings' && method === 'POST') {
      if ('stickerFrequency' in body && (typeof body.stickerFrequency !== 'string' || !Object.hasOwn(stickerIntervals, body.stickerFrequency))) {
        json(res, 400, { error: '无效的配图频率' }); return true;
      }
      if ('botName' in body) {
        const name = typeof body.botName === 'string' && body.botName.trim().replace(/^@/, '').trim();
        if (!name || name.length > 64 || /[\r\n]/.test(name)) { json(res, 400, { error: '机器人名称应为 1 至 64 个字符' }); return true; }
        body.botName = name;
      }
      if (body.defaultModel?.startsWith('p:') && !store.getProviderRaw(body.defaultModel.slice(2))?.enabled) {
        json(res, 400, { error: '此直连模型已停用或不存在' }); return true;
      }
      for (const k of ['stickerFrequency', 'botName', 'autoReply', 'autoReplyProvider', 'defaultModel', 'defaultPrompt', 'defaultPermission', 'authorizationUsers', 'dshCwd']) if (k in body) {
        const value = k === 'defaultPermission' ? normalizePermission(body[k]) : k === 'authorizationUsers' ? normalizeAuthorizationUsers(body[k]) : body[k];
        store.setSetting(k, value);
      }
      if (['defaultModel', 'defaultPrompt', 'defaultPermission', 'dshCwd'].some(k => k in body)) await getDshEngine()?.refreshDefaults?.();
      bus.emit('status'); json(res, 200, { ok: true, status: statusPayload() }); return true;
    }
    if (p === '/api/rules' && method === 'POST') {
      const cur = store.getRules();
      const mode = ['ask', 'readonly'].includes(body.mode) ? body.mode : (cur.mode === 'auto-allow' ? 'readonly' : cur.mode);
      const rules = Array.isArray(body.rules) ? body.rules.filter((r) => r && r.decision).map((r, i) => ({ id: r.id || `r_${i}_${randomBytes(3).toString('hex')}`, tool: String(r.tool || '*').trim(), match: String(r.match || '').trim(), decision: r.decision })) : cur.rules;
      store.setSetting('approvalRules', {
        mode,
        timeoutSec: Math.max(10, Math.min(3600, Number(body.timeoutSec) || cur.timeoutSec)),
        rules: mergeHardDenyRules(rules),
      });
      json(res, 200, { ok: true, rules: store.getRules() }); return true;
    }

    // ---- 审批 ----
    if (p === '/api/approvals' && method === 'GET') { json(res, 200, { pending: store.pendingApprovals().filter(a => !body?.convId || body.convId === a.convId).map(a => approvalView(a, local)), recent: store.listApprovals(null, 100) }); return true; }
    if ((m = p.match(/^\/api\/approvals\/([^/]+)\/decide$/)) && method === 'POST') {
      const a = store.getApproval(m[1]);
      if (!a) { json(res, 404, { error: '审批不存在' }); return true; }
      if (a.status !== 'pending') { json(res, 409, { error: '该审批已处理', approval: a }); return true; }
      if (a.host) {
        if (!localWorkbench(req, true)) { json(res, 403, { error: '仅可在本机 DSH 工作台处理。' }); return true; }
        if (!['allowed-once', 'rejected'].includes(body?.outcome)) { json(res, 400, { error: '审批选项无效' }); return true; }
        const ok = await getDshEngine()?.hostApprovals?.decide(a.id, body.outcome);
        const approval = store.getApproval(a.id);
        if (!ok) { json(res, 409, { error: approval?.decidedBy === '本机验证未通过' ? '本机验证失败或已取消，本次未授权。若没有弹出验证，请检查 Mac 的 Swift 命令行工具。' : '请求已失效、正在验证或已处理。', approval }); return true; }
        json(res, 200, { ok: true, approval }); return true;
      }
      json(res, 403, { error: '工作台仅用于查看审批；请由白名单使用者在企微中回复批准或拒绝' }); return true;
    }

    // ---- 提示词 ----
    if (p === '/api/prompts' && method === 'GET') { json(res, 200, store.listPrompts()); return true; }
    if (p === '/api/prompts' && method === 'POST') { json(res, 200, store.savePrompt(body)); return true; }
    if ((m = p.match(/^\/api\/prompts\/([^/]+)$/)) && method === 'PUT') {
      const saved = store.savePrompt({ ...body, id: m[1] });
      await getDshEngine()?.refreshPrompt?.(saved.id);
      json(res, 200, saved); return true;
    }
    if ((m = p.match(/^\/api\/prompts\/([^/]+)\/toggle$/)) && method === 'POST') {
      const saved = store.setPromptEnabled(m[1], body.enabled !== false);
      if (!saved) { json(res, 404, { error: '角色不存在' }); return true; }
      await getDshEngine()?.refreshPrompt?.(saved.id);
      json(res, 200, saved); return true;
    }
    if ((m = p.match(/^\/api\/prompts\/([^/]+)$/)) && method === 'DELETE') {
      const ok = store.deletePrompt(m[1]);
      if (ok) await getDshEngine()?.refreshDefaults?.();
      json(res, 200, { ok }); return true;
    }

    // ---- 技能 ----
    if (p === '/api/stickers' && method === 'GET') {
      const convId = query.get('convId');
      const gallery = await stickerGallery(DAFEIYU_SKILL_ID, query.get('q') || '');
      json(res, 200, { ...gallery, recent: convId ? [...new Set(store.recentStickers(convId))] : [] }); return true;
    }
    if (p === '/api/stickers/favorite' && method === 'PUT') {
      const { id, favorite } = body;
      if (typeof id !== 'string' || !id || typeof favorite !== 'boolean') { json(res, 400, { error: '请选择表情' }); return true; }
      if (favorite) {
        try { await stickerImage(DAFEIYU_SKILL_ID, id); }
        catch { json(res, 404, { error: '表情不存在' }); return true; }
      }
      const ids = store.getSetting('stickerFavorites', []).filter(item => item !== id);
      if (favorite) ids.unshift(id);
      store.setSetting('stickerFavorites', ids);
      json(res, 200, { favorites: ids }); return true;
    }
    // ---- DSH 宿主技能开关 ----
    if (p === '/api/capabilities' && method === 'GET') { json(res, 200, capabilityCatalog()); return true; }
    if (p === '/api/capabilities' && method === 'POST') {
      json(res, 200, { ok: true, capabilities: saveCapabilities(body || {}) }); return true;
    }
    if (p === '/api/skills/dsh' && method === 'GET') {
      json(res, 200, { items: (await getDshEngine()?.listDshSkills?.()) || [], enabled: enabledDshSkills() }); return true;
    }
    if (p === '/api/skills/dsh' && method === 'POST') {
      const enabled = saveEnabledDshSkills(Array.isArray(body.enabled) ? body.enabled : null);
      bus.emit('status');
      json(res, 200, { ok: true, enabled }); return true;
    }
    if (p === '/api/skills' && method === 'GET') {
      json(res, 200, { items: await listSkillsWithStatus(), defaults: defaultSkillIds() }); return true;
    }
    if (p === '/api/skills/defaults' && method === 'POST') {
      const ids = setDefaultSkillIds(body.ids);
      await getDshEngine()?.refreshSkills?.();
      json(res, 200, { ok: true, ids }); return true;
    }
    if ((m = p.match(/^\/api\/skills\/([^/]+)\/search$/)) && method === 'GET') {
      json(res, 200, await searchStickers(m[1], { query: query.get('q') || '', tags: query.get('tag') ? [query.get('tag')] : [], limit: query.get('limit') || 12 })); return true;
    }
    if ((m = p.match(/^\/api\/skills\/([^/]+)\/images\/([^/]+)$/)) && method === 'GET') {
      const image = await stickerImage(m[1], decodeURIComponent(m[2]));
      res.writeHead(200, { 'content-type': image.mime, 'cache-control': 'private, max-age=3600' });
      fs.createReadStream(image.path).pipe(res); return true;
    }
    if ((m = p.match(/^\/api\/skills\/([^/]+)\/toggle$/)) && method === 'POST') {
      const skill = store.setSkillEnabled(m[1], body.enabled !== false);
      if (!skill) { json(res, 404, { error: '技能不存在' }); return true; }
      await getDshEngine()?.refreshSkills?.();
      json(res, 200, { ok: true, skill }); return true;
    }
    if ((m = p.match(/^\/api\/conversations\/([^/]+)\/skills$/)) && method === 'POST') {
      if (!store.getConversation(m[1])) { json(res, 404, { error: '会话不存在' }); return true; }
      const ids = body.ids === null ? null : [...new Set((Array.isArray(body.ids) ? body.ids : []).filter((id) => !!store.getSkill(id)))];
      const conv = store.setConversationSettings(m[1], { skillIds: ids });
      if (conv) await getDshEngine()?.applyConversationSettings?.(conv);
      json(res, 200, { ok: !!conv, conversation: conv, skills: enabledSkillsFor(conv) }); return true;
    }
    if ((m = p.match(/^\/api\/skills\/([^/]+)\/test$/)) && method === 'POST') {
      const conv = store.getConversation(body.convId || 's_mock_user');
      if (!conv) { json(res, 404, { error: '测试会话不存在' }); return true; }
      const image = await sendSticker(m[1], conv, { query: body.query || '开心', tag: body.tag || '', id: body.id || '' });
      json(res, 200, { ok: true, image }); return true;
    }

    // ---- 模型 ----
    if (p === '/api/models' && method === 'GET') { json(res, 200, await listAllModels()); return true; }
    if (p === '/api/models/refresh' && method === 'POST') { const d = getDshEngine(); if (d) d.modelsCache = null; json(res, 200, await listAllModels()); return true; }

    // ---- Provider（直连模型）----
    if ((p === '/api/providers/models' || p === '/api/providers/test') && method === 'POST') {
      const existing = body.id ? store.getProviderRaw(body.id) : null;
      if (body.id && !existing) { json(res, 404, { error: '模型已删除，请刷新列表' }); return true; }
      try {
        const test = p === '/api/providers/test';
        const draft = providerDraft(body, existing, { modelRequired: test });
        json(res, 200, test ? await testProvider(draft) : { models: await listProviderModels(draft) });
      } catch (e) { json(res, 400, { error: e.message }); }
      return true;
    }
    if (p === '/api/providers' && method === 'GET') { json(res, 200, store.listProviders()); return true; }
    const providerPath = p.match(/^\/api\/providers\/([^/]+)$/);
    if ((p === '/api/providers' && method === 'POST') || (providerPath && ['PUT', 'DELETE'].includes(method))) {
      const id = providerPath?.[1];
      const existing = id ? store.getProviderRaw(id) : null;
      if (id && !existing) { json(res, 404, { error: '模型已删除，请刷新列表' }); return true; }
      if (id && (method === 'DELETE' || body.enabled === false)) {
        const error = providerUsage(id);
        if (error) { json(res, 409, { error }); return true; }
      }
      let saved;
      if (method === 'DELETE') store.deleteProvider(id);
      else {
        let draft;
        try { draft = providerDraft(body, existing); }
        catch (e) { json(res, 400, { error: e.message }); return true; }
        saved = store.saveProvider({ ...draft, id });
        log('info', `已保存直连模型 ${saved.name} (${saved.model})`);
      }
      if (id) await getDshEngine()?.refreshProvider?.(id);
      bus.emit('models');
      json(res, 200, saved || { ok: true }); return true;
    }
    if ((m = p.match(/^\/api\/providers\/([^/]+)\/test$/)) && method === 'POST') {
      const raw = store.getProviderRaw(m[1]);
      if (!raw) { json(res, 404, { error: '不存在' }); return true; }
      try { json(res, 200, await testProvider(raw)); } catch (e) { json(res, 200, { ok: false, error: e.message }); }
      return true;
    }

    // ---- 企业微信机器人账号（支持多个） ----
    if (p === '/api/wecom/accounts' && method === 'GET') {
      json(res, 200, { accounts: publicAccounts(), states: listChannelStates() }); return true;
    }
    if (p === '/api/wecom/accounts' && method === 'POST') {
      const botId = String(body.botId || '').trim();
      const secret = String(body.secret || '').trim();
      if (!botId || !secret) { json(res, 400, { error: '需要 Bot ID 与 Secret' }); return true; }
      try {
        const account = upsertByBotId({ botId, secret, name: body.name });
        connectAccount(account);
        bus.emit('status');
        log('info', `企业微信机器人已保存：${account.name}`);
        json(res, 200, { ok: true, accounts: publicAccounts() });
      } catch (e) { json(res, 400, { error: e.message }); }
      return true;
    }
    if ((m = p.match(/^\/api\/wecom\/accounts\/([A-Za-z0-9_-]+)$/))) {
      if (method === 'DELETE') {
        disconnectAccount(m[1]);
        const removed = removeAccount(m[1]);
        bus.emit('status');
        json(res, removed ? 200 : 404, removed ? { ok: true, accounts: publicAccounts() } : { error: '机器人不存在' });
        return true;
      }
      if (method === 'PATCH') {
        const account = renameAccount(m[1], body.name);
        if (!account) { json(res, 404, { error: '机器人不存在' }); return true; }
        json(res, 200, { ok: true, accounts: publicAccounts() });
        return true;
      }
    }
    if ((m = p.match(/^\/api\/wecom\/accounts\/([A-Za-z0-9_-]+)\/reconnect$/)) && method === 'POST') {
      const account = listAccounts().find((a) => a.id === m[1]);
      if (!account) { json(res, 404, { error: '机器人不存在' }); return true; }
      connectAccount(account);
      json(res, 200, { ok: true }); return true;
    }
    if (p === '/api/wecom' && method === 'POST') {
      // 兼容旧接口：等同「保存/更新一个机器人」
      const botId = String(body.botId || '').trim();
      const secret = String(body.secret || '').trim();
      if (!botId || !secret) { json(res, 400, { error: '需要 Bot ID 与 Secret' }); return true; }
      const account = upsertByBotId({ botId, secret, name: body.name });
      connectAccount(account);
      bus.emit('status');
      json(res, 200, { ok: true, accounts: publicAccounts() }); return true;
    }
    // ---- 扫码接入：取一次性二维码 ----
    if (p === '/api/wecom/qr' && method === 'POST') {
      try { json(res, 200, await wecomQr.start()); }
      catch (e) { log('warn', '生成企微接入二维码失败:', e.message); json(res, 502, { error: e.message }); }
      return true;
    }
    // ---- 扫码接入：轮询结果；成功后落库并连接 ----
    if ((m = p.match(/^\/api\/wecom\/qr\/([A-Za-z0-9_-]+)$/)) && method === 'GET') {
      let result;
      try { result = await wecomQr.poll(m[1]); }
      catch (e) {
        log('warn', '查询企微扫码结果失败:', e.message);
        json(res, 200, { status: 'waiting', message: '网络异常，正在重试' });
        return true;
      }
      if (result.status === 'success') {
        const account = upsertByBotId({ botId: result.botId, secret: result.secret, name: body.name });
        connectAccount(account);
        bus.emit('status');
        log('info', `企业微信机器人已通过扫码接入：${account.name}`);
        json(res, 200, { status: 'success', botId: result.botId, accounts: publicAccounts() });
        return true;
      }
      json(res, 200, { status: result.status, message: result.message });
      return true;
    }
    if (p === '/api/wecom/reconnect' && method === 'POST') {
      const accounts = listAccounts();
      if (!accounts.length) { json(res, 400, { error: '尚未配置机器人' }); return true; }
      connectAccounts(accounts); json(res, 200, { ok: true }); return true;
    }
    if (p === '/api/wecom/mock' && method === 'POST') { const conversation = await channel.connectMock(); json(res, 200, { ok: true, conversation }); return true; }

    // ---- 多平台授权 ----
    if (p === '/api/platforms' && method === 'GET') { json(res, 200, platformStatus()); return true; }
    if ((m = p.match(/^\/api\/platforms\/([a-z]+)$/)) && method === 'POST') {
      try { json(res, 200, { ok: true, platform: await configurePlatform(m[1], body) }); }
      catch (e) { json(res, 400, { error: e.message }); }
      return true;
    }
    if ((m = p.match(/^\/api\/platforms\/([a-z]+)\/disconnect$/)) && method === 'POST') {
      try { json(res, 200, { ok: true, platform: await disconnectPlatform(m[1]) }); }
      catch (e) { json(res, 400, { error: e.message }); }
      return true;
    }

    // ---- 飞书 / 钉钉扫码接入 ----
    if ((m = p.match(/^\/api\/platforms\/([a-z]+)\/qr$/)) && method === 'POST') {
      try {
        const started = m[1] === 'feishu' ? await platformQr.startFeishu()
          : m[1] === 'dingtalk' ? await platformQr.startDingtalk()
            : null;
        if (!started) { json(res, 400, { error: '该平台不支持扫码接入' }); return true; }
        json(res, 200, { id: started.sid, qr: started.qr, expiresAt: started.expiresAt });
      } catch (e) {
        log('warn', `${m[1]} 扫码取码失败:`, e.message);
        json(res, 502, { error: e.message });
      }
      return true;
    }
    if ((m = p.match(/^\/api\/platforms\/([a-z]+)\/qr\/([A-Za-z0-9_-]+)$/)) && method === 'GET') {
      const platform = m[1];
      let result;
      try {
        result = platform === 'feishu' ? await platformQr.pollFeishu(m[2])
          : platform === 'dingtalk' ? await platformQr.pollDingtalk(m[2])
            : { status: 'failed', message: '该平台不支持扫码接入' };
      } catch (e) {
        log('warn', `${platform} 扫码结果查询失败:`, e.message);
        json(res, 200, { status: 'waiting', message: '网络异常，正在重试' });
        return true;
      }
      if (result.status === 'success') {
        const saved = await configurePlatform(platform, result.credentials).catch((e) => {
          log('error', `${platform} 扫码后连接失败:`, e.message);
          return null;
        });
        json(res, 200, { status: 'success', name: saved?.name || platform, platform: saved });
        return true;
      }
      json(res, 200, { status: result.status, message: result.message });
      return true;
    }

    // ---- 平台行为设置（机器人名 / 自动回复 / 审批使用者）----
    if ((m = p.match(/^\/api\/platforms\/([a-z]+)\/settings$/)) && method === 'POST') {
      try {
        const saved = savePlatformSettings(m[1], {
          ...(body.botName !== undefined ? { botName: body.botName } : {}),
          ...(body.autoReply !== undefined ? { autoReply: body.autoReply } : {}),
          ...(body.authorizationUsers !== undefined ? { authorizationUsers: normalizeAuthorizationUsers(body.authorizationUsers) } : {}),
          ...(body.publicMode !== undefined ? { publicMode: body.publicMode === true } : {}),
        });
        json(res, 200, { ok: true, settings: saved, platforms: platformStatus() });
      } catch (e) { json(res, 400, { error: e.message }); }
      return true;
    }
    if (p === '/api/mock/inject' && method === 'POST') {
      if (!channel.mock) { json(res, 409, { error: '仅模拟模式允许注入测试消息' }); return true; }
      const frame = { body: { msgid: body.msgid || `mock_${Date.now()}`, chattype: body.chattype || 'single', chatid: body.chatid, from: { userid: body.userid || 'mock_user' }, msgtype: 'text', text: { content: body.text || '' } }, headers: { req_id: 'mock' } };
      channel.mockChannel?.handle(frame).catch((e) => log('error', 'mock 消息处理失败:', e.message));
      json(res, 202, { ok: true }); return true;
    }

    // ---- 静态页面 ----
    if (method === 'GET' && publicDir) {
      if (p === '/markdown-it.js') {
        const script = createRequire(import.meta.url).resolve('markdown-it/browser');
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
        res.end(readFileSync(script));
        return true;
      }
      // 同源脚本注入 API 令牌：跨站脚本读不到（无 CORS 头），本页加载后即可调 /api
      if (p === '/hub-auth.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
        res.end(`window.__HUB_TOKEN__=${JSON.stringify(getApiToken())};`);
        return true;
      }
      const file = p === '/' || p === '' ? '/index.html' : p;
      const fp = path.join(publicDir, file);
      const relative = path.relative(publicDir, fp);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) { json(res, 403, { error: 'forbidden' }); return true; }
      if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        const ext = path.extname(fp);
        const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' }[ext] || 'application/octet-stream';
        res.setHeader('x-content-type-options', 'nosniff');
        res.setHeader('referrer-policy', 'no-referrer');
        // 插件会随版本更新前端文件，禁止启发式缓存，普通刷新即可拿到新版
        res.setHeader('cache-control', 'no-store');
        // 页面使用内联脚本与内联样式，script/style 需要 'unsafe-inline'；其余仍按同源收紧。
        if (ext === '.html') res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
        res.writeHead(200, { 'content-type': mime });
        fs.createReadStream(fp).pipe(res);
        return true;
      }
    }
    return false;
  }

  ensureSkills();
  return { handle, push, statusPayload, statePayload, sseClients, dispose };
}
