/**
 * 钉钉适配器：官方 dingtalk-stream 流式连接，无需公网回调地址。
 * 入站 TOPIC_ROBOT（群聊/单聊机器人消息），出站走消息自带的 sessionWebhook。
 */
import { log, bus } from '../store.mjs';
import { ingestIncoming } from '../ingest.mjs';

export const DINGTALK_META = { id: 'dingtalk', name: '钉钉', color: '#ff7d00' };

let stream = null;
let topicRobot = '/v1.0/im/bot/messages/get';
// sessionWebhook 属于会话级临时凭证，只放内存；重启后等对方再发一条即可恢复。
const webhooks = new Map();
let state = { status: 'disconnected', text: '未配置' };

function setState(status, text) {
  state = { status, text };
  bus.emit('status');
}

export const dingtalk = {
  ...DINGTALK_META,
  status: () => state,

  async connect(config = {}) {
    await this.disconnect();
    const clientId = String(config.clientId || '').trim();
    const clientSecret = String(config.clientSecret || '').trim();
    if (!clientId || !clientSecret) { setState('disconnected', '未配置'); return; }

    setState('connecting', '连接中…');
    try {
      const { DWClient, TOPIC_ROBOT } = await import('dingtalk-stream');
      topicRobot = TOPIC_ROBOT || topicRobot;
      stream = new DWClient({ clientId, clientSecret, keepAlive: true });
      stream.registerCallbackListener(topicRobot, (downstream) => {
        // 先回执，避免服务端 60 秒后重推同一条消息
        try { stream.socketCallBackResponse(downstream.headers.messageId, { status: 'SUCCESS' }); } catch { /* 忽略回执异常 */ }
        this.onMessage(downstream).catch((error) => log('error', '钉钉消息处理失败:', error.message));
      });
      await stream.connect();
      setState('connected', '已连接 · 等待消息');
      log('info', '钉钉流式连接已建立');
    } catch (error) {
      this.teardown();
      setState('error', `连接失败：${error.message}`);
      log('error', '钉钉连接失败:', error.message);
    }
  },

  async disconnect() {
    this.teardown();
    if (state.status !== 'disconnected') setState('disconnected', '已断开');
  },

  teardown() {
    try { stream?.disconnect?.(); } catch { /* 忽略关闭异常 */ }
    stream = null;
    webhooks.clear();
  },

  async onMessage(downstream) {
    let payload;
    try { payload = JSON.parse(downstream?.data || '{}'); } catch { return; }
    if (payload.msgtype !== 'text') {
      log('info', '钉钉暂只处理文本消息，已忽略', payload.msgtype);
      return;
    }
    const text = String(payload.text?.content || '').replace(/^@\S+\s*/, '').trim();
    if (!text) return;
    const convId = `dd_${payload.conversationId}`;
    if (payload.sessionWebhook) webhooks.set(convId, payload.sessionWebhook);
    await ingestIncoming({
      platform: 'dingtalk',
      convId,
      type: payload.conversationType === '2' ? 'group' : 'single',
      chatid: payload.conversationId,
      userId: payload.senderStaffId || payload.senderId || '',
      text,
      msgid: payload.msgId,
    });
  },

  async sendText(conv, text) {
    const webhook = webhooks.get(conv.id);
    if (!webhook) throw new Error('钉钉会话凭证已过期，请等对方发一条消息后再回复');
    const response = await fetch(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ msgtype: 'text', text: { content: text } }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || (body.errcode && body.errcode !== 0)) {
      throw new Error(`钉钉发送失败：${body.errmsg || response.status}`);
    }
    return true;
  },
};
