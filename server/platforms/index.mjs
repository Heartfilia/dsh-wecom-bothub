/**
 * 平台注册表：统一管理各接入平台的元数据、授权配置与连接状态。
 * 企业微信沿用原有 channel；飞书/钉钉走各自适配器。
 */
import { store, bus, log } from '../store.mjs';
import { channel, listChannelStates, connectAccount, stopAllChannels } from '../channel.mjs';
import { listAccounts, upsertByBotId } from '../wecom-accounts.mjs';
import { feishu } from './feishu.mjs';
import { dingtalk } from './dingtalk.mjs';
import { platformSettings, savePlatformSettings } from '../platform-settings.mjs';

export { platformSettings, savePlatformSettings };

export const PLATFORMS = [
  {
    id: 'wecom', name: '企业微信', color: '#10a37f', auth: 'qr', qr: true, available: true,
    fields: [{ key: 'botId', label: 'Bot ID' }, { key: 'secret', label: 'Secret', secret: true }],
  },
  {
    id: 'feishu', name: '飞书', color: '#3370ff', auth: 'app', qr: true, available: true,
    fields: [{ key: 'appId', label: 'App ID' }, { key: 'appSecret', label: 'App Secret', secret: true }],
  },
  {
    id: 'dingtalk', name: '钉钉', color: '#ff7d00', auth: 'app', qr: true, available: true,
    fields: [{ key: 'clientId', label: 'Client ID' }, { key: 'clientSecret', label: 'Client Secret', secret: true }],
  },
  {
    id: 'weixin', name: '微信', color: '#07c160', auth: 'none', qr: false, available: false,
    fields: [], note: '个人微信需要 ilink 协议，暂未接入；可先用企业微信或企业微信客服。',
  },
];

const byId = new Map(PLATFORMS.map((p) => [p.id, p]));
export const platformMeta = (id) => byId.get(id) || null;

/** 已保存的授权配置（企业微信仍在 settings.wecom，这里只存新平台）。 */
export function platformConfigs() {
  const saved = store.getSetting('platforms', {});
  return saved && typeof saved === 'object' ? saved : {};
}

function saveConfig(id, patch) {
  const all = { ...platformConfigs(), [id]: { ...(platformConfigs()[id] || {}), ...patch } };
  store.setSetting('platforms', all);
  return all[id] || {};
}

export function platformStatus() {
  const configs = platformConfigs();
  return PLATFORMS.map((meta) => {
    if (meta.id === 'wecom') {
      const accounts = listAccounts();
      const states = new Map(listChannelStates().map((c) => [c.id, c]));
      return {
        ...meta,
        status: channel.status,
        text: channel.statusText,
        configured: accounts.length > 0,
        mock: channel.mock,
        accounts: accounts.map(({ secret, ...rest }) => ({
          ...rest,
          configured: !!secret,
          status: states.get(rest.id)?.status || 'disconnected',
          statusText: states.get(rest.id)?.text || (secret ? '未连接' : '未配置'),
        })),
        settings: platformSettings('wecom'),
      };
    }
    if (!meta.available) {
      return { ...meta, status: 'unavailable', text: meta.note || '暂未支持', configured: false, settings: platformSettings(meta.id) };
    }
    const adapter = meta.id === 'feishu' ? feishu : dingtalk;
    const state = adapter.status();
    const cfg = configs[meta.id] || {};
    return { ...meta, status: state.status, text: state.text, configured: !!cfg[meta.fields[0].key], settings: platformSettings(meta.id) };
  });
}

/** 保存配置并连接；返回该平台最新状态。 */
export async function configurePlatform(id, input = {}) {
  const meta = platformMeta(id);
  if (!meta) throw new Error('未知平台');
  if (!meta.available) throw new Error(meta.note || '该平台暂未支持');

  if (id === 'wecom') {
    const botId = String(input.botId || '').trim();
    const secret = String(input.secret || '').trim();
    if (!botId || !secret) throw new Error('添加机器人需要 Bot ID 与 Secret');
    const account = upsertByBotId({ botId, secret, name: input.name });
    connectAccount(account);
    bus.emit('status');
    return platformStatus().find((p) => p.id === id);
  }

  const patch = {};
  for (const field of meta.fields) {
    const value = String(input[field.key] ?? '').trim();
    if (value) patch[field.key] = value;
    else if (field.secret) {
      // 密钥留空代表沿用已保存的值
      const existing = platformConfigs()[id]?.[field.key];
      if (existing) patch[field.key] = existing;
    }
  }
  const cfg = saveConfig(id, patch);
  const adapter = id === 'feishu' ? feishu : dingtalk;
  await adapter.connect(cfg);
  bus.emit('status');
  return platformStatus().find((p) => p.id === id);
}

export async function disconnectPlatform(id) {
  const meta = platformMeta(id);
  if (!meta?.available) throw new Error('该平台暂未支持');
  if (id === 'wecom') stopAllChannels();
  else if (id === 'feishu') await feishu.disconnect();
  else if (id === 'dingtalk') await dingtalk.disconnect();
  bus.emit('status');
  return platformStatus().find((p) => p.id === id);
}

/** 启动时恢复已配置的非企微平台。 */
export async function bootPlatforms() {
  const configs = platformConfigs();
  for (const [id, cfg] of Object.entries(configs)) {
    const meta = platformMeta(id);
    if (!meta?.available || id === 'wecom') continue;
    if (!cfg?.[meta.fields[0].key]) continue;
    const adapter = id === 'feishu' ? feishu : dingtalk;
    await adapter.connect(cfg).catch((e) => log('error', `${meta.name} 自动连接失败:`, e.message));
  }
}
