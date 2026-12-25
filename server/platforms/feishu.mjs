/**
 * 飞书（Lark）适配器：官方 SDK 的 WebSocket 长连接，无需公网回调地址。
 * 只处理文本：入站 im.message.receive_v1，出站 im.message.create（按 chat_id）。
 */
import { log, bus } from '../store.mjs';
import { ingestIncoming } from '../ingest.mjs';

export const FEISHU_META = { id: 'feishu', name: '飞书', color: '#3370ff' };

let ws = null;
let client = null;
let state = { status: 'disconnected', text: '未配置' };

function setState(status, text) {
  state = { status, text };
  bus.emit('status');
}

export const feishu = {
  ...FEISHU_META,
  status: () => state,

  async connect(config = {}) {
    await this.disconnect();
    const appId = String(config.appId || '').trim();
    const appSecret = String(config.appSecret || '').trim();
    if (!appId || !appSecret) { setState('disconnected', '未配置'); return; }

    setState('connecting', '连接中…');
    try {
      const lark = await import('@larksuiteoapi/node-sdk');
      client = new lark.Client({ appId, appSecret, appType: lark.AppType.SelfBuild });
      ws = new lark.WSClient({
        appId,
        appSecret,
        loggerLevel: lark.LoggerLevel.warn,
        onError: (error) => log('error', '飞书长连接错误:', error?.message || String(error)),
      });
      const dispatcher = new lark.EventDispatcher({}).register({
        'im.message.receive_v1': (event) => {
          this.onMessage(event).catch((error) => log('error', '飞书消息处理失败:', error.message));
        },
      });
      await ws.start({ eventDispatcher: dispatcher });
      setState('connected', '已连接 · 等待消息');
      log('info', '飞书长连接已建立');
    } catch (error) {
      this.teardown();
      setState('error', `连接失败：${error.message}`);
      log('error', '飞书连接失败:', error.message);
    }
  },

  async disconnect() {
    this.teardown();
    if (state.status !== 'disconnected') setState('disconnected', '已断开');
  },

  teardown() {
    try { ws?.close?.(); } catch { /* 忽略关闭异常 */ }
    ws = null;
    client = null;
  },

  async onMessage(event) {
    const message = event?.message;
    if (!message || message.message_type !== 'text') {
      if (message) log('info', '飞书暂只处理文本消息，已忽略', message.message_type);
      return;
    }
    let text = '';
    try { text = JSON.parse(message.content || '{}').text || ''; } catch { /* 非文本内容 */ }
    text = text.replace(/@_user_\d+/g, '').trim(); // 去掉 @ 占位符
    if (!text) return;
    await ingestIncoming({
      platform: 'feishu',
      convId: `fs_${message.chat_id}`,
      type: message.chat_type === 'p2p' ? 'single' : 'group',
      chatid: message.chat_id,
      userId: event.sender?.sender_id?.open_id || '',
      text,
      msgid: message.message_id,
    });
  },

  async sendText(conv, text) {
    if (!client) throw new Error('飞书未连接');
    await client.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: { receive_id: conv.chatid, msg_type: 'text', content: JSON.stringify({ text }) },
    });
    return true;
  },
};
