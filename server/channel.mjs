/**
 * 企业微信智能机器人通道（WebSocket 长连接）+ Mock 通道（无凭据测试）
 *  - 流式回复：先发“思考中”，随后按增量更新同一条流式消息，结束后收尾
 *  - 聊天命令：/help /status /reset /stop /start /model /prompt /permission
 *  - 远程审批：有多项待处理时，指定使用者按编号回复「批准 编号」/「拒绝 编号」
 */
import { WSClient, generateReqId } from '@wecom/aibot-node-sdk';
import { store, log, bus } from './store.mjs';
import { dispatchAutoReply, getDshEngine, listAllModels, modelLabelOf, isDshModel } from './engine.mjs';
import { hardDenial, normalizePermission, isAuthorizationUser, inboundDecision, shouldSendDenialNotice, denialText } from './safety.mjs';
import { identityForCommand } from './public-identity.mjs';
import { messageText } from './message-content.mjs';
import { platformSettings } from './platform-settings.mjs';
import { canApprove } from './roles.mjs';
import { createTextThrottle } from './stream-throttle.mjs';

export function chunkText(text) {
  const parts = [];
  let part = '', size = 0;
  for (const char of text) {
    const bytes = Buffer.byteLength(char);
    if (size + bytes > 4000) { parts.push(part); part = ''; size = 0; }
    part += char;
    size += bytes;
  }
  if (part || !parts.length) parts.push(part);
  return parts;
}

// SDK 明确拒收时抛出的是回执对象。超时或断线则不确定对端是否已收到，不能再次主动推送。
function deliveryError(cause) {
  if (cause?.errcode != null) return new Error(`企微错误 ${cause.errcode}：${cause.errmsg || '发送失败'}`);
  if (/reply ack timeout|reply for reqId: .* cancelled|ECONNRESET|socket hang up/i.test(`${cause?.code} ${cause?.message}`)) {
    return Object.assign(new Error('企微回执超时或连接中断，送达未确认，请先在企微核实。'), { uncertain: true });
  }
  return cause instanceof Error ? cause : new Error(cause?.message || '企微发送失败');
}

const APPROVE_WORDS = new Set(['批准', '同意', '允许', 'approve', 'allow', '批准执行']);
const REJECT_WORDS = new Set(['拒绝', '驳回', '不同意', 'deny', 'reject', '不允许']);
const approvalCode = (id) => id.replace(/^ap_/, '').slice(0, 8).toLowerCase();
function approvalDecision(text, quote) {
  const match = /^(\S+)(?:\s+#?([\w-]+))?$/.exec(text);
  if (!match) return;
  const [, word, explicit] = match;
  const outcome = APPROVE_WORDS.has(word) ? 'allowed-once' : REJECT_WORDS.has(word) ? 'rejected' : '';
  if (!outcome) return;
  const quoted = /^助手请求授权\s+#([\w-]+)(?:\s|$)/i.exec(quote?.text?.trim())?.[1].toLowerCase();
  if (quote && !quoted) return { outcome, invalid: '无法确认被引用的审批。请单独回复「批准 编号」或「拒绝 编号」。' };
  if (quoted && explicit && explicit !== quoted) return { outcome, invalid: '引用与回复的审批编号不一致，未执行。' };
  return { outcome, code: explicit || quoted };
}

// 每轮都有独立信号，关闭后再开启也不能复活之前排队的请求。
const activeTurns = new Map();
function cancelTurns(convId, reason) {
  for (const turn of activeTurns.get(convId) || []) turn.abort(new Error(reason));
}
bus.on('context-reset', convId => cancelTurns(convId, '会话上下文已重置'));
bus.on('conversation', conv => {
  if (conv?.autoReply === false) cancelTurns(conv.id, '已切换为人工模式');
});
bus.on('settings', change => {
  if (change?.key === 'autoReply' && !change.value) {
    for (const id of activeTurns.keys()) cancelTurns(id, '已关闭全局自动回复');
  }
});
const RECOVERY_RETRY_MS = 60 * 60_000;
const UNAVAILABLE_QUOTE = '[该消息类型暂不能展示]';
const MEDIA_QUESTION = /(?:这|那|引用|上面|刚才|刚发).{0,8}(?:表情|动图|gif|图)|(?:表情|动图|gif|图片).{0,8}(?:什么|啥|干嘛|意思|干吗|干啥)|在干[嘛吗啥]|在做什么/i;

function imageType(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpeg';
  if (bytes.subarray(0, 4).toString('hex') === '89504e47') return 'png';
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii'))) return 'gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
}

function imageParts(message, tryFile = false) {
  if (message?.msgtype === 'image' || message?.image?.url) return [message.image];
  if (message?.msgtype === 'mixed' || message?.mixed?.msg_item) return (message.mixed?.msg_item || []).filter(item => item.msgtype === 'image').map(item => item.image);
  if (tryFile && message?.file?.url) return [message.file];
  return [];
}

// DSH 的 send_meme 返回网页配图标记，企微流式文本本身不会渲染它。
const MEME_MARKER = /\[表情[ \t]*[:：][ \t]*([^\]\r\n]+)\]/g;
// 标记可能被拆成多个增量，先留住末尾尚未闭合的部分。
const hideStreamingMeme = (text) => text.replace(MEME_MARKER, '').replace(/\[(?:表|表情[ \t]*(?:[:：][^\]\r\n]*)?)?$/, '').trimEnd();

async function deliverMeme(convId, result, signal, turn) {
  const tools = result.tools || [];
  const lookups = tools.filter((tool) => tool.name === 'send_meme');
  const direct = tools.find((tool) => tool.name === 'send_dafeiyu_sticker');
  if (!lookups.length && !direct) return result.text;
  const marker = result.text.matchAll(MEME_MARKER).next().value;
  if (!marker) return result.text;
  const text = result.text.replace(MEME_MARKER, '').replace(/\n{3,}/g, '\n\n').trim();
  if (result.stickerSkipped) return text || '收到。';
  if (direct) return text || (direct.ok ? '表情已发送。' : '这张表情没能发出。');
  try {
    if (!lookups.some((tool) => tool.ok === true)) throw new Error('表情检索未成功');
    const { sendAutoSticker } = await import('./skills.mjs');
    const image = await sendAutoSticker(store.getConversation(convId), { caption: marker[1].trim() }, { signal, turn });
    if (image.skipped) return text || '收到。';
    return text || '表情已发送。';
  } catch (e) {
    signal.throwIfAborted();
    log('warn', `企微表情投递失败（${convId}）:`, e.message);
    return [text, '这张表情没能发出。'].filter(Boolean).join('\n\n');
  }
}

/** 一个机器人账号一个实例；连接、状态、重连计时器都是实例私有的。 */
export function createWecomChannel(account = {}) {
  return {
    account: {
      id: String(account.id || 'default'),
      name: String(account.name || '企业微信机器人'),
      botId: String(account.botId || ''),
      secret: String(account.secret || ''),
      legacy: account.legacy === true,
    },
    client: null,
    status: 'disconnected',   // disconnected | connecting | connected | error
    mock: false,
    statusText: account.botId ? '未连接' : '未配置',
    recoveryTimer: null,
    reconnectTimer: null,
    reconnectDelay: 0,
    manualClose: false,
    kickTimes: [],

  convId(body) {
    const base = body.chattype === 'group' ? `g_${body.chatid}` : `s_${body.from?.userid}`;
    if (this.mock) return `mock_${base}`;
    // 首个（旧版迁移下来的）机器人沿用 s_/g_ 前缀，历史会话不断档；
    // 后加的机器人加账号前缀，避免同一个联系人被两个机器人串到同一个会话。
    return this.account.legacy ? base : `${this.account.id}_${base}`;
  },

  async connect({ botId, secret }) {
    this.disconnect();
    this.manualClose = false;
    this.reconnectDelay = 0;
    if (!botId || !secret) { this.status = 'disconnected'; this.statusText = '未配置'; bus.emit('status'); return; }
    this.mock = false;
    this.status = 'connecting'; this.statusText = '连接中…'; bus.emit('status');
    const client = new WSClient({ botId, secret });
    this.client = client;
    // Retired clients can still emit close/error events after a manual reconnect.
    const on = (event, handler) => client.on(event, (...args) => {
      if (this.client === client) handler(...args);
    });
    on('authenticated', () => { this.cancelRecovery(); clearTimeout(this.reconnectTimer); this.reconnectTimer = null; this.reconnectDelay = 0; this.status = 'connected'; this.statusText = '已连接 · 等待消息'; log('info', '企业微信长连接认证成功，机器人在线'); bus.emit('status'); });
    on('connected', () => log('info', 'WebSocket 已连接'));
    on('disconnected', (r) => {
      const reason = String(r || '');
      const kicked = /new connection established/i.test(reason);
      log('warn', '连接断开:', reason || '(无原因)');
      // SDK 把「被新连接踢下线」当 manual close，不会自动重连；这里兜底，并把原因留下来排查。
      store.setSetting('diag:wecomDisconnect', { at: Date.now(), account: this.account.id, reason, kicked });
      this.status = 'disconnected';
      this.statusText = kicked ? '已被其他连接顶下线' : '已断开';
      if (kicked) {
        const now = Date.now();
        this.kickTimes = [...this.kickTimes.filter((t) => now - t < 5 * 60_000), now];
        if (this.kickTimes.length >= 3) {
          // 5 分钟内被顶掉 3 次：说明有另一个客户端在抢同一个机器人，再重连只会互相踢。
          this.status = 'error';
          this.statusText = '同一机器人只能有一个长连接，请先断开其他设备或插件实例';
          bus.emit('status');
          return;
        }
      }
      bus.emit('status');
      if (!this.manualClose) this.scheduleReconnect(client, { botId, secret });
    });
    on('reconnecting', (n) => { this.status = 'connecting'; this.statusText = `重连中(${n})`; log('warn', `重连中(第 ${n} 次)`); bus.emit('status'); });
    on('error', (e) => {
      log('error', '连接错误:', e.message);
      if (e.code === 'WS_AUTH_FAILURE_EXHAUSTED') { this.cancelRecovery(); this.status = 'error'; this.statusText = '认证失败：Bot ID / Secret 错误'; bus.emit('status'); }
      else if (e.code === 'WS_RECONNECT_EXHAUSTED') this.scheduleRecovery(client, { botId, secret });
    });
    const onMessage = (frame) => this.handle(frame).catch((e) => log('error', '消息处理异常:', e.message));
    for (const ev of ['message.text', 'message.voice', 'message.image', 'message.mixed', 'message.file', 'message.video']) on(ev, onMessage);
    client.connect();
    log('info', '正在连接企业微信…');
    installApprovalBridge();
  },

  /** 断开后的兜底重连（3s → 6s → … → 60s），与 SDK 自身的重连互不干扰。 */
  scheduleReconnect(client, config) {
    if (this.client !== client || this.mock || this.manualClose) return;
    this.reconnectDelay = Math.min((this.reconnectDelay || 3000) * 2, 60_000);
    this.status = 'connecting';
    this.statusText = `已断开，${Math.round(this.reconnectDelay / 1000)} 秒后重连…`;
    bus.emit('status');
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.client !== client || this.manualClose || this.status === 'connected') return;
      log('info', `企业微信断开后自动重连（等待 ${Math.round(this.reconnectDelay / 1000)} 秒）`);
      this.connect(config).catch((e) => log('error', '断开后重连失败:', e.message));
    }, this.reconnectDelay);
    this.reconnectTimer.unref?.();
  },

  cancelRecovery() {
    clearTimeout(this.recoveryTimer);
    this.recoveryTimer = null;
  },

  scheduleRecovery(client, config) {
    if (this.client !== client || this.mock || this.recoveryTimer) return;
    this.status = 'error';
    this.statusText = '网络不可用 · 1小时后重试';
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null;
      if (this.client !== client || this.mock) return;
      log('info', '企业微信定时重连：已等待 1 小时，重新尝试连接');
      // A fresh SDK client resets its exhausted reconnect counter.
      this.connect(config).catch((e) => log('error', '企业微信定时重连启动失败:', e.message));
    }, RECOVERY_RETRY_MS);
    this.recoveryTimer.unref?.();
    log('warn', '企业微信网络重连已达上限，将在 1 小时后自动重试');
    bus.emit('status');
  },

  async connectMock() {
    this.disconnect();
    this.mock = true;
    const demo = store.upsertConversation({ id: 'mock_s_mock_user', type: 'single', chatid: 'mock_user', userid: 'mock_user', name: '模拟会话' });
    bus.emit('conversation', demo);
    this.client = {
      replyStream: async (frame, id, content, finish) => { log('info', `[mock] stream${finish ? '(finish)' : ''}: ${String(content).replace(/\n/g, ' ').slice(0, 60)}`); return {}; },
      sendMessage: async (chatid, body) => { log('info', `[mock] sendMessage→${chatid}: ${String(body.markdown?.content || body.text?.content || '').replace(/\n/g, ' ').slice(0, 60)}`); return {}; },
      downloadFile: async () => ({ buffer: Buffer.from('mock') }),
    };
    this.status = 'connected'; this.statusText = '模拟模式（未连接企微）'; bus.emit('status');
    log('info', 'MOCK 通道已就绪，可用 POST /api/mock/inject 模拟用户消息');
    installApprovalBridge();
    return demo;
  },

  disconnect() {
    this.manualClose = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.cancelRecovery();
    const accountId = this.account.id;
    for (const id of activeTurns.keys()) {
      if (this.mock || id.startsWith('mock_')) continue;
      if (store.getConversation(id)?.account === accountId) cancelTurns(id, '企微连接已切换');
    }
    const client = this.client;
    this.client = null;
    if (client && !this.mock) { try { client.disconnect(); } catch { /* ignore */ } }
  },

  async handle(frame) {
    // 兜底：能收到消息说明长连接可用，即使没等到 authenticated 事件也不该继续显示「连接中」
    if (!this.mock && this.status !== 'connected') {
      this.status = 'connected';
      this.statusText = '已连接 · 等待消息';
      bus.emit('status');
    }
    if (this.mock && frame.body?.msgid) frame = { ...frame, body: { ...frame.body, msgid: `mock:${frame.body.msgid}` } };
    const body = frame.body;
    if (!body || !store.claimInbound(body.msgid)) return;
    const convId = this.convId(body);
    const turn = new AbortController();
    const turns = activeTurns.get(convId) || new Set();
    turns.add(turn);
    activeTurns.set(convId, turns);
    try {
      return await this.handleInbound(frame, convId, turn.signal);
    } finally {
      turns.delete(turn);
      if (!turns.size) activeTurns.delete(convId);
    }
  },

  async handleInbound(frame, convId, signal) {
    const body = frame.body;
    const actorId = body.from?.userid || '';
    let extracted;
    try {
      store.upsertConversation({ id: convId, type: body.chattype || 'single', chatid: body.chattype === 'group' ? body.chatid : actorId, userid: actorId, platform: 'wecom', account: this.account.id });
      extracted = await this.extract(body);
    } catch (e) {
      // 仅在尚未入库或产生外部副作用时允许企微重投。
      store.releaseInbound(body.msgid);
      throw e;
    }
    const { text, images, imageError, quote } = extracted;
    if (!text && !images.length && !imageError) { await this.replyFrame(frame, '暂只支持文本、语音、图片和图文混排消息。'); return; }

    const t = text.trim();
    // 只识别当前正文里的命令，保留原文和引用用于显示及普通问答。
    const mention = `@${platformSettings('wecom').botName}`;
    const addressed = body.chattype === 'group' && t.startsWith(mention) && /^\s/.test(t.slice(mention.length));
    const lower = (addressed ? t.slice(mention.length).trimStart() : t).toLowerCase();
    if (lower === '/help' || lower === 'help' || lower === '帮助') return this.cmdHelp(frame);

    const pending = store.pendingApprovals(convId);
    const decision = pending.length || /^助手请求授权\s+#/.test(quote?.text || '') ? approvalDecision(lower, quote) : null;
    const command = /^\/(stop|start|reset|clear|new|status)$|^\/(model|prompt|permission)(?:\s+([\s\S]+))?$/.exec(lower);
    let incoming;
    try {
      incoming = store.addMessage({ convId, msgid: body.msgid, role: 'user', content: t || '[图片]', source: 'wecom', images,
        meta: { platform: 'wecom', senderId: actorId, ...(quote && { quote }), ...((command || decision) && { command: true }) } });
    } catch (e) {
      store.releaseInbound(body.msgid);
      throw e;
    }
    log('info', `收到消息 ${convId} type=${body.msgtype} len=${t.length} images=${images.length} quote=${body.quote?.msgtype || 'none'} quoteLen=${quote?.text.length || 0}`);

    // 默认拒绝：外部消息（含单聊命令）必须先通过身份门控才会驱动 Agent 或改动会话设置。
    // 白名单为空时只有机主显式开启「公开模式」才放行；mock 会话豁免。
    if (!this.mock) {
      const access = platformSettings('wecom');
      const gate = inboundDecision(actorId, { users: access.authorizationUsers, publicMode: access.publicMode });
      if (!gate.allowed) {
        log('warn', `入站被拒绝（${gate.reason}）conv=${convId} user=${actorId || '未知'} type=${body.chattype}`);
        if (shouldSendDenialNotice(convId)) {
          try { await this.replyFrame(frame, denialText(gate.reason), { signal }); } catch { /* 拒绝提示发送失败不影响主流程 */ }
        }
        return;
      }
    }

    if (decision) return this.cmdDecide(frame, convId, pending, decision.outcome, decision);
    if (command) {
      const [, simple, setting, arg = ''] = command;
      if (body.chattype === 'group' && (arg || (simple && simple !== 'status')) && store.memberRole(convId, actorId) !== 'owner' && !isAuthorizationUser(actorId, platformSettings('wecom').authorizationUsers)) {
        return this.replyFrame(frame, '仅指定使用者可以更改群聊设置或重置会话，本次操作未生效。');
      }
      if (simple === 'stop') { store.setAutoReply(convId, false); return this.replyFrame(frame, '已关闭本会话自动回复，切换为人工模式。'); }
      if (simple === 'start') {
        store.setAutoReply(convId, true);
        return this.replyFrame(frame, platformSettings('wecom').autoReply ? '已开启自动回复。' : '本会话已开启，但全局自动回复已关闭，当前仍由人工回复。');
      }
      if (simple === 'status') return this.cmdStatus(frame, convId);
      if (setting === 'model') return this.cmdModel(frame, convId, arg);
      if (setting === 'prompt') return this.cmdPrompt(frame, convId, arg);
      if (setting === 'permission') return this.cmdPermission(frame, convId, arg);
      return this.replyFrame(frame, '请在工作台「会话设置 → 重置上下文」开启新会话，当前上下文未改变。');
    }

    if (signal.aborted) return;
    if (!store.getConversation(convId).autoReply || !platformSettings('wecom').autoReply) {
      log('info', `${convId} 自动回复已关闭，等待人工处理`);
      return;
    }

    if (imageError) {
      store.addMessage({ convId, role: 'assistant', content: imageError, source: 'auto', status: 'error', error: imageError });
      return this.replyFrame(frame, imageError, { signal });
    }
    if (quote?.unavailable && !images.length && MEDIA_QUESTION.test(t)) {
      const hint = '企微只发来了引用提示，没有表情画面。想看动作，请把 GIF 原件作为文件发送，再引用文件问我；只看画面的话，发截图就行。';
      const msg = store.addMessage({ convId, role: 'assistant', source: 'auto', content: hint, status: 'pending' });
      try {
        await this.replyFrame(frame, hint, { signal });
        store.updateMessageStatus(msg.id, 'ok');
      } catch (e) {
        store.updateMessageStatus(msg.id, signal.aborted ? 'cancelled' : e.uncertain ? 'unknown' : 'error', e.message);
      }
      return;
    }

    // 自动回复（流式）
    const draft = store.addMessage({ convId, role: 'assistant', content: '', source: 'auto', status: 'streaming', meta: { streaming: true } });
    try {
      const result = await this.streamReply(frame, convId, draft, (hooks) => dispatchAutoReply(store.getConversation(convId), t, images, {
        ...hooks, wecom: true, quote, actorId, messageId: incoming.id, signal,
      }), signal, incoming.id);
      store.updateMessage(draft.id, { status: 'ok', content: result.text, source: `auto:${result.provider.id}`, meta: { directReplyTo: incoming.id, replyToSender: actorId, tools: result.tools || [], promptId: result.promptId || '', model: result.model || result.provider?.name || '' } });
      log('info', `回复 ${convId} via ${result.provider.id} len=${result.text.length}`);
    } catch (e) {
      if (signal.aborted) {
        store.updateMessage(draft.id, { status: 'cancelled', content: `${signal.reason.message}，自动回复已取消。`, meta: {} });
        return;
      }
      // streamReply 已在原消息中收尾，外层只记录故障，不再创建第二条企微回复。
      log('error', '自动回复失败:', e.message);
      store.setSetting('diag:lastError', { at: Date.now(), where: 'wecom', message: e.message, stack: String(e.stack || '').slice(0, 2000) });
      store.updateMessage(draft.id, { status: e.uncertain ? 'unknown' : 'error', content: e.undeliveredText || `自动回复失败：${e.message}`, error: e.message,
        meta: e.uncertain ? { deliveryUnknown: true } : {} });
    }
  },

  // ---------- 流式回复到企微 ----------
  async streamReply(frame, convId, draft, run, signal, turn) {
    const client = this.client;
    if (!client) throw new Error('企微发送通道未连接');
    const streamId = generateReqId('stream');
    let statusLine = '';
    let hostWaiting = false;
    let hostExpired = false;
    let text = '';
    let lastSent = 0;
    let timer = null;
    let closed = false;
    let hasStickerTool = false;
    const conv = store.getConversation(convId);
    const render = () => (statusLine ? `${statusLine}\n\n` : '') + (text || (statusLine ? '' : '🤔 思考中…'));
    // 增量合并落库：模型每秒几十个 chunk，逐条写库会把事件循环堵住
    const persist = createTextThrottle(
      (content) => store.updateMessage(draft.id, { content, meta: { streaming: true, status: statusLine } }),
      { intervalMs: 120 },
    );
    const pushWeb = () => persist.push(text || (statusLine ? '' : '_思考中…_'));
    const flush = async (finish) => {
      if (closed || signal.aborted) return;
      if (finish) closed = true;
      const content = finish ? (text || '（无回复）') : render();
      try {
        if (finish) await client.replyStream(frame, streamId, content, true);
        else if (client.replyStreamNonBlocking) await client.replyStreamNonBlocking(frame, streamId, content, false);
        else await client.replyStream(frame, streamId, content, false);
      } catch (cause) {
        const e = deliveryError(cause);
        log('warn', '流式帧发送失败:', e.message);
        if (finish) {
          signal.throwIfAborted();
          if (e.uncertain) throw e;
          if (!conv?.chatid || this.client !== client) throw new Error('企微连接已切换，回复未送达');
          try { await this.sendText(conv.chatid, content, { signal }); }
          catch (error) {
            if (error.uncertain) throw error;
            throw new Error(`企微发送失败：${e.message}；补发失败：${error.message}`);
          }
        }
      }
      lastSent = Date.now();
    };
    const schedule = () => {
      if (timer || closed) return;
      timer = setTimeout(async () => { timer = null; await flush(false); }, Math.max(0, 1200 - (Date.now() - lastSent)));
    };
    signal.throwIfAborted();
    const cancelled = Promise.withResolvers();
    const onAbort = () => cancelled.reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    let result;
    try {
      await Promise.race([flush(false), cancelled.promise]);
      signal.throwIfAborted();
      pushWeb();
      result = await Promise.race([run({
        onDelta: (t) => { if (closed || signal.aborted) return; text = hasStickerTool ? hideStreamingMeme(t) : t; pushWeb(); if (Date.now() - lastSent > 1200) flush(false); else schedule(); },
        onStatus: (s) => {
          if (closed || signal.aborted) return;
          if (s.kind === 'tool' && ['send_meme', 'send_dafeiyu_sticker'].includes(s.name)) hasStickerTool = true;
          if (s.kind === 'queued') statusLine = '前一条消息还在处理中，已排队…';
          else if (s.kind === 'started') statusLine = '';
          else if (s.kind === 'host-approval') {
            hostWaiting = true;
            statusLine = `等待 DSH 本机授权：${s.name}（最多 ${s.seconds} 秒，未批准则跳过）${s.workbench ? '，请在 WeBotHub → 审批与权限中处理' : ''}`;
          } else if (s.kind === 'host-approval-done') {
            hostWaiting = false;
            hostExpired = s.expired;
            statusLine = hostExpired ? '未获本机授权，正在整理已有结果…' : '';
          } else if (s.kind === 'tool' && !hostWaiting) statusLine = `⚙️ 正在调用 ${s.name}…`;
          else if (s.kind === 'tool-done' && !hostWaiting) statusLine = hostExpired ? '未获本机授权，正在整理已有结果…' : '';
          else if (s.kind === 'approval') {
            const number = s.approval?.id ? ` ${approvalCode(s.approval.id)}` : '';
            statusLine = s.outcome ? '' : `等待审批，请回复「批准${number}」或「拒绝${number}」`;
          }
          pushWeb();
          schedule();
        },
      }), cancelled.promise]);
    } catch (e) {
      signal.throwIfAborted();
      persist.cancel();
      statusLine = ''; text = '这次回复失败了，请稍后重试。';
      try { await flush(true); }
      catch (delivery) { throw Object.assign(new Error(`${e.message}；${delivery.message}`), { uncertain: delivery.uncertain }); }
      throw e;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
    // 投递失败和模型出错是两类故障，已生成的正文要留在工作台。
    signal.throwIfAborted();
    text = await deliverMeme(convId, result, signal, turn);
    signal.throwIfAborted();
    persist.flush(text);
    try { await flush(true); }
    catch (e) { e.undeliveredText = text; throw e; }
    return { ...result, text };
  },

  // ---------- 命令 ----------
  async cmdHelp(frame) {
    await this.replyFrame(frame, [
      '我是企业微信智能助手，可直接发消息对话（支持图片）。',
      '',
      '可用命令：',
      '/status — 查看当前会话的模型、提示词、权限',
      '重置上下文请使用工作台的会话设置。',
      '/model — 列出可用模型；/model 2 切换',
      '/prompt — 列出提示词；/prompt 2 切换',
      '/permission — 列出权限档位；/permission 2 切换',
      '/stop · /start — 关闭 / 开启自动回复',
      '批准 编号 · 拒绝 编号：处理审批，只有一项时可省略编号',
      ...(frame.body?.chattype === 'group' ? ['更改群聊设置、重置会话和审批仅限指定使用者。'] : []),
    ].join('\n'));
  },

  async cmdStatus(frame, convId) {
    const conv = store.getConversation(convId);
    const identity = identityForCommand(frame, conv);
    const catalog = identity ? [] : await listAllModels();
    const spec = conv.model || store.getSetting('defaultModel', 'dsh') || 'dsh';
    const prompt = conv.promptId ? store.getPrompt(conv.promptId) : null;
    const defPrompt = store.getSetting('defaultPrompt', '');
    const promptName = prompt?.name || (defPrompt ? store.getPrompt(defPrompt)?.name : null) || '未设置';
    const permission = getDshEngine()?.currentPermission?.(convId) || conv.permission || store.getSetting('defaultPermission', '') || '跟随宿主默认';
    const pending = store.pendingApprovals(convId);
    await this.replyFrame(frame, [
      '当前会话设置：',
      `• 模型：${identity ? identity.name : modelLabelOf(spec, catalog) + (isDshModel(spec) ? '' : '（直连）')}`,
      `• 提示词：${promptName}`,
      `• 权限档位：${permission === 'tools-disabled' ? '权限未能应用，工具已暂停' : permission}`,
      `• 自动回复：${!platformSettings('wecom').autoReply ? '关闭（全局自动回复已关闭）' : conv.autoReply ? '开启' : '关闭'}`,
      pending.length ? `• 待审批：${pending.length} 项，回复「批准 编号」或「拒绝 编号」` : '',
      ...pending.map(a => `#${approvalCode(a.id)} ${a.toolName}`),
    ].filter(Boolean).join('\n'));
  },

  async cmdModel(frame, convId, arg) {
    const conv = store.getConversation(convId);
    const identity = identityForCommand(frame, conv);
    const list = await listAllModels();
    if (!list.length) return this.replyFrame(frame, identity ? '当前暂无可用助手配置，请联系管理员。' : '没有可用模型：请先在 DSH 中配置模型，或在 Web 工作台「模型」页添加直连模型。');
    const label = (model, index) => identity ? `${identity.name} · 配置 ${index + 1}` : model.label;
    if (!arg) {
      const curId = conv.model || store.getSetting('defaultModel', 'dsh') || 'dsh';
      const curIdx = list.findIndex((m) => m.id === curId);
      const cur = list[curIdx];
      // 模型很多时（DSH 目录常有 60+），全量列表会被切成十几条企微消息；
      // 只展示当前模型附近的 20 个，其余提示到 Web 工作台查看
      const MAX = 20;
      const start = Math.max(0, Math.min(curIdx - Math.floor(MAX / 2), list.length - MAX));
      const shown = list.slice(start, start + MAX);
      const lines = shown.map((m, i) => `${start + i + 1}. ${label(m, start + i)}${!identity && m.kind === 'direct' ? '（直连）' : ''}${curId === m.id ? '  ← 当前' : ''}`);
      const more = list.length > shown.length ? `\n…共 ${list.length} 个${identity ? '配置' : '模型'}，其余请到 Web 工作台「模型」页查看。` : '';
      return this.replyFrame(frame, `可用${identity ? '助手配置' : '模型'}（发送 /model 序号 切换）：\n${lines.join('\n')}${more}${cur ? `\n当前：${label(cur, curIdx)}` : ''}`);
    }
    const n = parseInt(arg, 10);
    const m = list[n - 1];
    if (!m) return this.replyFrame(frame, `序号无效，请发送 /model 查看（1-${list.length}）。`);
    store.setConversationSettings(convId, { model: m.id });
    await getDshEngine()?.applyConversationSettings?.(store.getConversation(convId));
    store.addMessage({ convId, role: 'system', content: `模型切换为 ${m.label}`, source: 'system' });
    return this.replyFrame(frame, identity ? `✅ 已切换助手配置：${label(m, n - 1)}` : `✅ 已切换模型：${m.label}${isDshModel(m.id) ? '（DSH Agent，支持工具）' : '（直连，无工具能力）'}`);
  },

  async cmdPrompt(frame, convId, arg) {
    const list = store.listPrompts();
    if (!arg) {
      const conv = store.getConversation(convId);
      const lines = list.map((p, i) => `${i + 1}. ${p.name}${p.builtin ? '（内置）' : ''}${(conv.promptId || '') === p.id ? '  ← 当前' : ''}`);
      return this.replyFrame(frame, `可用提示词（发送 /prompt 序号 切换，/prompt 0 清除）：\n${lines.join('\n')}`);
    }
    const n = parseInt(arg, 10);
    if (n === 0) {
      store.setConversationSettings(convId, { promptId: '' });
      return this.replyFrame(frame, '✅ 已清除会话提示词（将使用全局默认）。');
    }
    const p = list[n - 1];
    if (!p) return this.replyFrame(frame, `序号无效，请发送 /prompt 查看（1-${list.length}）。`);
    store.setConversationSettings(convId, { promptId: p.id });
    await getDshEngine()?.applyConversationSettings?.(store.getConversation(convId));
    store.addMessage({ convId, role: 'system', content: `提示词切换为「${p.name}」`, source: 'system' });
    return this.replyFrame(frame, `✅ 已切换提示词：${p.name}\n${p.description || ''}`);
  },

  async cmdPermission(frame, convId, arg) {
    const dsh = getDshEngine();
    const cat = dsh?.permissionCatalog?.() || { options: [] };
    if (!cat.options.length) return this.replyFrame(frame, '当前应答引擎不支持权限档位（需在 DSH 内运行）。你仍可在 Web 工作台「审批」页配置命令规则。');
    if (!arg) {
      const cur = dsh.currentPermission?.(convId) || store.getConversation(convId).permission || cat.defaultPreset;
      const lines = cat.options.map((o, i) => `${i + 1}. ${o.name}${o.value === cur ? '  ← 当前' : ''}${o.description ? `\n   ${o.description}` : ''}`);
      return this.replyFrame(frame, `权限档位（发送 /permission 序号 切换）：\n${lines.join('\n')}`);
    }
    const n = parseInt(arg, 10);
    const o = cat.options[n - 1];
    if (!o) return this.replyFrame(frame, `序号无效，请发送 /permission 查看（1-${cat.options.length}）。`);
    const permission = normalizePermission(o.value);
    const conv = store.setConversationSettings(convId, { permission });
    if (dsh.applyConversationSettings) await dsh.applyConversationSettings(conv);
    else await dsh.applyPermission?.(conv, permission);
    const current = dsh.currentPermission?.(convId);
    const content = current === permission ? `权限档位已切换：${o.name}`
      : !current ? `已保存「${o.name}」，将在下次创建会话时应用。`
      : `「${o.name}」未能生效，${current === 'tools-disabled' ? '工具已暂停' : `当前权限：${current}`}。`;
    store.addMessage({ convId, role: 'system', content, source: 'system' });
    bus.emit('status');
    return this.replyFrame(frame, content);
  },

  async cmdDecide(frame, convId, pending, outcome, { code, invalid } = {}) {
    const actorId = frame.body?.from?.userid || '';
    const conv = store.getConversation(convId);
    if (!canApprove(conv, actorId, platformSettings('wecom').authorizationUsers)) {
      await this.replyFrame(frame, '⛔ 仅本群拥有者、管理员或白名单使用者可以执行审批，本次决定未生效。');
      return;
    }
    const list = Array.isArray(pending) ? pending : [pending];
    if (invalid) return this.replyFrame(frame, invalid);
    if (!list.length) return this.replyFrame(frame, '该审批已处理或已失效。');
    const matches = code ? list.filter(a => approvalCode(a.id) === code || a.id.toLowerCase() === code) : list;
    if (matches.length !== 1) {
      const lines = list.map(a => {
        const short = approvalCode(a.id);
        const duplicate = list.some(other => other !== a && approvalCode(other.id) === short);
        return `#${duplicate ? a.id : short} ${a.toolName}`;
      });
      const reason = !code ? '有多项待审批操作' : matches.length ? '编号重复，请使用完整编号' : '该审批编号无效或已失效';
      return this.replyFrame(frame, `${reason}，请回复「批准 编号」或「拒绝 编号」：\n${lines.join('\n')}`);
    }
    const [approval] = matches;
    const hardReason = hardDenial(approval.toolName, approval.args);
    if (hardReason) {
      getDshEngine()?.decide?.(approval.id, 'rejected', 'hard-deny');
      await this.replyFrame(frame, `⛔ ${hardReason}，不可审批放行。`);
      return;
    }
    const ok = getDshEngine()?.decide?.(approval.id, outcome, `im:${actorId}`);
    if (!ok) { await this.replyFrame(frame, '该审批已处理或已失效。'); return; }
    const decided = store.getApproval(approval.id);
    const number = approvalCode(approval.id);
    await this.replyFrame(frame, outcome === 'allowed-once' ? `已批准 #${number}：${decided.toolName}（仅本次有效）` : `已拒绝 #${number}：${decided.toolName}`);
    store.addMessage({ convId, role: 'system', content: `${outcome === 'allowed-once' ? '已批准' : '已拒绝'}操作 ${decided.toolName}`, source: 'system', meta: { approvalId: approval.id } });
  },

  async notifyApproval(a, { signal } = {}) {
    const conv = store.getConversation(a.convId);
    if (!conv?.chatid || !this.client || !conv.autoReply || !platformSettings('wecom').autoReply || signal?.aborted) return;
    const number = approvalCode(a.id);
    const args = a.args ? `\n内容：${String(a.args).slice(0, 300)}` : '';
    const reason = a.reason ? `\n原因：${a.reason}` : '';
    await this.sendText(conv.chatid, `助手请求授权 #${number}\n工具：${a.toolName}${args}${reason}\n仅指定使用者可回复「批准 ${number}」或「拒绝 ${number}」。`, { signal });
  },

  // ---------- 消息解析与发送 ----------
  async extract(body) {
    const text = messageText(body);
    const ownImages = imageParts(body, body.msgtype === 'file');
    const quotedText = messageText(body.quote);
    const missing = quotedText === UNAVAILABLE_QUOTE;
    const images = [...ownImages, ...imageParts(body.quote, body.quote?.msgtype === 'file' || missing)];
    // 不保存回调中的临时下载地址或解密密钥。
    const author = body.quote?.from?.userid;
    const quote = body.quote && { type: body.quote.msgtype, text: missing ? '' : quotedText, imageCount: 0,
      ...(typeof author === 'string' && author && { senderId: author }) };
    const dataUrls = [];
    let imageError;
    for (const [index, img] of images.entries()) {
      try {
        if (!img?.url) throw new Error('missing image URL');
        const { buffer } = await this.client.downloadFile(img.url, img.aeskey);
        const file = img === body.file || img === body.quote?.file;
        if (file && buffer.length > 10 * 1024 * 1024) { imageError = '图片文件超过 10 MB，请压缩后重发。'; continue; }
        const type = imageType(buffer);
        if (!type) { imageError = '图片格式无法识别，请发 GIF、PNG、JPG 或 WebP 原图。'; continue; }
        dataUrls.push(`data:image/${type};base64,${buffer.toString('base64')}`);
        if (index >= ownImages.length) quote.imageCount++;
      } catch (e) {
        log('warn', '企微图片下载或解密失败:', e.code || e.name);
        imageError = '有图片没能从企微下载或解密，请直接重发原图。';
      }
    }
    if (missing && !quote.imageCount) {
      quote.unavailable = true;
      log('info', '企微仅返回引用占位符，没有可读取的引用附件');
    }
    return { text, images: dataUrls, ...(quote && { quote }), ...(imageError && { imageError }) };
  },

  async replyFrame(frame, text, { signal } = {}) {
    signal?.throwIfAborted();
    const client = this.client;
    if (!client) throw new Error('企微发送通道未连接');
    try { await client.replyStream(frame, generateReqId('stream'), text, true); }
    catch (cause) {
      signal?.throwIfAborted();
      const e = deliveryError(cause);
      if (e.uncertain) throw e;
      log('warn', 'replyStream 失败，改用 sendMessage:', e.message);
      const chatid = frame.body?.chattype === 'group' ? frame.body.chatid : frame.body?.from?.userid;
      if (!chatid || client !== this.client) throw e;
      await this.sendText(chatid, text, { signal });
    }
  },

  async sendText(chatid, text, { signal } = {}) {
    const client = this.client;
    if (!client) throw new Error('企微发送通道未连接');
    for (const c of chunkText(text)) {
      signal?.throwIfAborted();
      if (this.client !== client) throw new Error('企微连接已切换，文字发送中断');
      try { await client.sendMessage(chatid, { msgtype: 'markdown', markdown: { content: c } }); }
      catch (cause) { throw deliveryError(cause); }
    }
    return true;
  },

  /** GIF uses a file message: the image channel may render only a still frame. */
  async sendImage(chatid, dataUrl, { signal } = {}) {
    signal?.throwIfAborted();
    const client = this.client;
    if (!client) throw new Error('企微发送通道未连接');
    const m = String(dataUrl).match(/^data:image\/([a-z]+);base64,(.+)$/i);
    if (!m) throw new Error('图片数据格式无效');
    const buffer = Buffer.from(m[2], 'base64');
    if (!buffer.length) throw new Error('图片数据为空');
    const ext = (imageType(buffer) || m[1].toLowerCase()).replace(/^jpeg$/, 'jpg');
    const type = ext === 'gif' ? 'file' : 'image';
    if (this.mock) { log('info', `[mock] sendImage→${chatid}: ${buffer.length} bytes (${ext}, ${type})`); return true; }
    try {
      const up = await client.uploadMedia(buffer, { type, filename: `image.${ext}` });
      signal?.throwIfAborted();
      if (this.client !== client) throw new Error('企微连接已切换，图片发送中断');
      if (!up?.media_id) throw new Error('企微上传未返回媒体 ID');
      await client.sendMessage(chatid, { msgtype: type, [type]: { media_id: up.media_id } });
      log('info', `${type === 'file' ? 'GIF 原文件' : '图片'}已发送 → ${chatid}（${ext}，${buffer.length} 字节）`);
      return true;
    } catch (cause) {
      signal?.throwIfAborted();
      const e = deliveryError(cause);
      log('error', '图片发送失败:', e.message);
      throw e;
    }
  },
};
}

// ---------- 多机器人账号管理 ----------
/** accountId → WecomChannel 实例 */
const channels = new Map();
let mockChannel = null;

export function channelFor(accountId) {
  if (accountId && channels.has(accountId)) return channels.get(accountId);
  return [...channels.values()].find((c) => c.status === 'connected') || channels.values().next().value || null;
}

/** 审批请求按会话所属机器人投递；只注册一次，避免多账号互相覆盖。 */
function installApprovalBridge() {
  const engine = getDshEngine();
  if (!engine) return;
  engine.onApprovalAsked = (approval, options) => {
    const conv = store.getConversation(approval.convId);
    const target = (conv?.account && channels.get(conv.account)) || channelFor(conv?.account) || mockChannel;
    return target?.notifyApproval(approval, options);
  };
}

export function listChannelStates() {
  return [...channels.values()].map((c) => ({
    id: c.account.id, name: c.account.name, status: c.status, text: c.statusText,
  }));
}

export function connectAccount(account) {
  if (!account?.id) throw new Error('缺少机器人账号 id');
  if (!account.botId || !account.secret) throw new Error('机器人缺少 Bot ID / Secret');
  const existing = channels.get(account.id);
  if (existing) {
    existing.account = { ...existing.account, ...account };
    existing.connect(account).catch((e) => log('error', `机器人「${account.name}」重连失败:`, e.message));
    return existing;
  }
  const instance = createWecomChannel(account);
  channels.set(account.id, instance);
  log('info', `接入企业微信机器人「${account.name}」`);
  instance.connect(account).catch((e) => log('error', `机器人「${account.name}」连接失败:`, e.message));
  return instance;
}

export function connectAccounts(accounts = []) {
  for (const account of accounts) {
    try { connectAccount(account); }
    catch (e) { log('error', `机器人「${account.name}」未接入:`, e.message); }
  }
}

export function disconnectAccount(id) {
  const instance = channels.get(id);
  if (!instance) return false;
  instance.disconnect();
  channels.delete(id);
  return true;
}

export function stopAllChannels() {
  for (const instance of channels.values()) instance.disconnect();
  channels.clear();
  if (mockChannel) { mockChannel.disconnect(); mockChannel = null; }
}

/**
 * 兼容旧调用：单账号时代用的 channel.xxx。
 * 新代码请用 channelFor(accountId) / connectAccount / stopAllChannels。
 */
export const channel = {
  get accounts() { return channels; },
  get mockChannel() { return mockChannel; },
  get mock() { return !!mockChannel; },
  channelFor,
  get client() { return channelFor()?.client || null; },
  get status() {
    if (mockChannel) return 'connected';
    const list = [...channels.values()];
    if (!list.length) return 'disconnected';
    if (list.some((c) => c.status === 'connected')) return 'connected';
    if (list.some((c) => c.status === 'connecting')) return 'connecting';
    if (list.some((c) => c.status === 'error')) return 'error';
    return 'disconnected';
  },
  get statusText() {
    if (mockChannel) return '模拟模式（未连接企微）';
    const list = [...channels.values()];
    if (!list.length) return '未配置';
    const online = list.filter((c) => c.status === 'connected').length;
    if (online && list.length === 1) return '已连接 · 等待消息';
    if (online) return `${online}/${list.length} 个机器人在线`;
    return list.map((c) => `${c.account.name}：${c.statusText}`).join('；');
  },
  connect(config = {}) {
    const existing = [...channels.values()][0];
    return connectAccount({
      id: existing?.account.id || 'default',
      name: existing?.account.name || '企业微信机器人',
      legacy: existing?.account.legacy ?? true,
      ...config,
    });
  },
  async connectMock() {
    if (mockChannel) { mockChannel.disconnect(); mockChannel = null; }
    mockChannel = createWecomChannel({ id: 'mock', name: '模拟会话', legacy: true });
    return mockChannel.connectMock();
  },
  disconnect() { stopAllChannels(); },
  async sendText(chatid, text, options) {
    const target = channelFor();
    if (!target) throw new Error('企业微信未连接');
    return target.sendText(chatid, text, options);
  },
  async sendImage(chatid, dataUrl, options) {
    const target = channelFor();
    if (!target) throw new Error('企业微信未连接');
    return target.sendImage(chatid, dataUrl, options);
  },
};
