/**
 * 统一入站：各平台适配器收到消息后都走这里。
 * 只负责「落库 → 触发 Agent → 把回复发回原平台」，与具体协议无关。
 */
import { store, log, bus } from './store.mjs';
import { dispatchAutoReply } from './engine.mjs';
import { sendText } from './outbound.mjs';
import { createTextThrottle } from './stream-throttle.mjs';
import { platformSettings } from './platform-settings.mjs';
import { inboundDecision, shouldSendDenialNotice, denialText } from './safety.mjs';

/**
 * @param {object} input
 * @param {'wecom'|'feishu'|'dingtalk'} input.platform
 * @param {string} input.convId 会话 id（各平台前缀不同）
 * @param {'single'|'group'} input.type
 * @param {string} input.chatid 平台侧会话 id，用于回复
 * @param {string} [input.userId]
 * @param {string} [input.name]
 * @param {string} input.text
 * @param {string} [input.msgid] 平台消息 id，用于去重
 * @param {string[]} [input.images]
 */
export async function ingestIncoming({ platform, convId, type = 'single', chatid, userId = '', name = '', text = '', msgid = '', images = [] }) {
  if (!text.trim() && !images.length) return;
  let conv = store.getConversation(convId);
  if (!conv) conv = store.upsertConversation({ id: convId, type, chatid, userid: userId, name, platform });
  if (msgid && !store.claimInbound(msgid)) return;

  // source 仍记为 'wecom'：它表示「来自 IM 的对方消息」，历史/未读等查询都按这个约定。
  const message = store.addMessage({
    convId,
    msgid,
    role: 'user',
    content: text || '[图片]',
    source: 'wecom',
    images,
    meta: { platform, senderId: userId, ...(name ? { senderName: name } : {}) },
  });
  bus.emit('conversation', store.getConversation(convId));

  // 默认拒绝：外部 IM 消息必须先通过身份门控，才会驱动 DSH Agent。
  const access = platformSettings(platform);
  const gate = inboundDecision(userId, { users: access.authorizationUsers, publicMode: access.publicMode });
  if (!gate.allowed) {
    log('warn', `${platform} 入站被拒绝（${gate.reason}）conv=${convId} user=${userId || '未知'}`);
    if (shouldSendDenialNotice(convId)) await sendText(conv, denialText(gate.reason)).catch(() => {});
    return;
  }

  if (!conv.autoReply || !access.autoReply) return;
  const draft = store.addMessage({
    convId, role: 'assistant', content: '', source: 'auto:dsh',
    status: 'streaming', meta: { platform, streaming: true },
  });
  try {
    const throttle = createTextThrottle((content) => store.updateMessage(draft.id, { content }), { intervalMs: 120 });
    const result = await dispatchAutoReply(conv, text || '请描述这张图片', images, {
      messageId: message.id,
      actorId: userId,
      internal: false,
      onDelta: (content) => throttle.push(content),
    }).finally(() => throttle.cancel());
    // 与企微一致：确认投递成功后才让本次答复进入可共享历史。
    await sendText(conv, result.text);
    store.updateMessage(draft.id, {
      status: 'ok',
      content: result.text,
      source: `auto:${result.provider.id}`,
      meta: { platform, directReplyTo: message.id, replyToSender: userId, tools: result.tools || [], promptId: result.promptId || '', model: result.model || result.provider?.name || '' },
    });
  } catch (error) {
    log('error', `${platform} 自动回复失败（${convId}）:`, error.message);
    store.setSetting('diag:lastError', { at: Date.now(), where: platform, message: error.message, stack: String(error.stack || '').slice(0, 2000) });
    store.updateMessage(draft.id, { status: 'error', content: `回复失败：${error.message}`, error: error.message, meta: { platform } });
    await sendText(conv, `回复失败：${error.message}`).catch(() => {});
  }
}
