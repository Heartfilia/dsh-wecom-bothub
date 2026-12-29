/**
 * 按平台的行为设置（机器人名称 / 自动回复 / 审批授权使用者）。
 * 独立成模块，避免 channel ↔ platforms 的循环依赖。
 */
import { store, bus } from './store.mjs';

const DEFAULT_BOT_NAME = { wecom: '企微助手', feishu: '飞书助手', dingtalk: '钉钉助手', weixin: '微信助手' };

/** 未单独设置时回落到全局默认值，保证旧配置继续生效。 */
export function platformSettings(id) {
  const all = store.getSetting('platformSettings', {});
  const saved = (all && typeof all === 'object' && all[id]) || {};
  return {
    botName: typeof saved.botName === 'string' && saved.botName.trim()
      ? saved.botName.trim()
      : (store.getSetting('botName', '') || DEFAULT_BOT_NAME[id] || '助手'),
    autoReply: saved.autoReply === undefined ? store.getSetting('autoReply', true) : !!saved.autoReply,
    authorizationUsers: Array.isArray(saved.authorizationUsers)
      ? saved.authorizationUsers
      : store.getSetting('authorizationUsers', []),
    // 默认关闭：白名单为空时拒绝所有外部消息，除非机主显式开启
    publicMode: saved.publicMode === true,
  };
}

export function savePlatformSettings(id, patch = {}) {
  const all = { ...(store.getSetting('platformSettings', {}) || {}) };
  const next = { ...(all[id] || {}) };
  if (patch.botName !== undefined) next.botName = String(patch.botName || '').trim().replace(/^@/, '').slice(0, 64);
  if (patch.autoReply !== undefined) next.autoReply = !!patch.autoReply;
  if (patch.authorizationUsers !== undefined) next.authorizationUsers = patch.authorizationUsers;
  if (patch.publicMode !== undefined) next.publicMode = !!patch.publicMode;
  all[id] = next;
  store.setSetting('platformSettings', all);
  bus.emit('status');
  return platformSettings(id);
}
