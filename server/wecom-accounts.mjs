/**
 * 企业微信机器人账号：一个机器人一条记录，支持同一平台接入多个机器人。
 *
 * 旧版本把凭据存在 settings.wecom（单个对象）里；这里在读取时做一次迁移，
 * 把旧配置变成一条 legacy 账号，保证历史会话（id 形如 s_xxx / g_xxx）继续可用。
 */
import { randomBytes } from 'node:crypto';
import { store, bus } from './store.mjs';

const SETTING = 'wecomAccounts';

const newId = () => `wa_${randomBytes(4).toString('hex')}`;

function cleanAccount(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const botId = typeof raw.botId === 'string' ? raw.botId.trim() : '';
  const secret = typeof raw.secret === 'string' ? raw.secret.trim() : '';
  if (!botId || !secret) return null;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `wa_${index}`,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 64) : `机器人 ${index + 1}`,
    botId,
    secret,
    legacy: raw.legacy === true,
    createdAt: Number(raw.createdAt) || Date.now(),
  };
}

/** 读取全部账号；必要时把旧版单账号配置迁移成一条 legacy 账号。 */
export function listAccounts() {
  const saved = store.getSetting(SETTING, null);
  if (Array.isArray(saved)) {
    return saved.map(cleanAccount).filter(Boolean);
  }
  const legacy = store.getSetting('wecom', null);
  if (legacy?.botId && legacy?.secret) {
    const account = {
      id: newId(), name: '企业微信机器人', botId: legacy.botId, secret: legacy.secret,
      legacy: true, createdAt: Date.now(),
    };
    store.setSetting(SETTING, [account]);
    // 迁移后保留旧键作为历史记录，避免降级时丢凭据
    return [account];
  }
  return [];
}

export function getAccount(id) {
  return listAccounts().find((a) => a.id === id) || null;
}

/** 首个 legacy 账号沿用旧的会话 id 规则（s_xxx / g_xxx）。 */
export function legacyAccountId() {
  return listAccounts().find((a) => a.legacy)?.id || '';
}

export function addAccount({ botId, secret, name }) {
  const accounts = listAccounts();
  const id = newId();
  const account = {
    id,
    name: String(name || '').trim().slice(0, 64) || `机器人 ${accounts.length + 1}`,
    botId: String(botId || '').trim(),
    secret: String(secret || '').trim(),
    legacy: accounts.length === 0 && !accounts.some((a) => a.legacy),
    createdAt: Date.now(),
  };
  if (!account.botId || !account.secret) throw new Error('机器人需要 Bot ID 与 Secret');
  accounts.push(account);
  store.setSetting(SETTING, accounts);
  bus.emit('status');
  return account;
}

/** 同一个 Bot ID 视为同一个机器人：更新凭据而不是新增。 */
export function upsertByBotId({ botId, secret, name }) {
  const accounts = listAccounts();
  const existing = accounts.find((a) => a.botId === botId);
  if (existing) {
    existing.secret = String(secret || existing.secret).trim();
    if (name) existing.name = String(name).trim().slice(0, 64);
    store.setSetting(SETTING, accounts);
    bus.emit('status');
    return existing;
  }
  return addAccount({ botId, secret, name });
}

export function removeAccount(id) {
  const accounts = listAccounts();
  const next = accounts.filter((a) => a.id !== id);
  if (next.length === accounts.length) return false;
  store.setSetting(SETTING, next);
  bus.emit('status');
  return true;
}

export function renameAccount(id, name) {
  const accounts = listAccounts();
  const account = accounts.find((a) => a.id === id);
  if (!account) return null;
  account.name = String(name || '').trim().slice(0, 64) || account.name;
  store.setSetting(SETTING, accounts);
  bus.emit('status');
  return account;
}

/** 对外展示用：不返回 secret。 */
export function publicAccounts() {
  return listAccounts().map(({ secret, ...rest }) => ({ ...rest, configured: !!secret }));
}
