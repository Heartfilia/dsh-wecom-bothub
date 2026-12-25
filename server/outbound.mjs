/**
 * 统一出站：按会话所属平台选择发送通道。
 * 适配器用动态 import 载入，避免 ingest → adapter → outbound 的循环依赖。
 */
import { channel } from './channel.mjs';

async function adapterFor(platform) {
  if (platform === 'feishu') return (await import('./platforms/feishu.mjs')).feishu;
  if (platform === 'dingtalk') return (await import('./platforms/dingtalk.mjs')).dingtalk;
  return null;
}

export async function sendText(conv, text) {
  if (!text) return true;
  const platform = conv?.platform || 'wecom';
  if (platform === 'wecom') {
    const target = conv?.id?.startsWith('mock_') ? channel.mockChannel : channel.channelFor(conv?.account);
    if (!target) throw new Error('企业微信未连接');
    return target.sendText(conv.chatid, text);
  }
  const adapter = await adapterFor(platform);
  if (!adapter) throw new Error(`暂不支持向 ${platform} 发送消息`);
  return adapter.sendText(conv, text);
}

export async function sendImage(conv, dataUrl, options = {}) {
  const platform = conv?.platform || 'wecom';
  if (platform === 'wecom') {
    const target = conv?.id?.startsWith('mock_') ? channel.mockChannel : channel.channelFor(conv?.account);
    if (!target) throw new Error('企业微信未连接');
    return target.sendImage(conv.chatid, dataUrl, options);
  }
  const adapter = await adapterFor(platform);
  if (!adapter?.sendImage) throw new Error(`${platform} 暂不支持发送图片`);
  return adapter.sendImage(conv, dataUrl, options);
}
