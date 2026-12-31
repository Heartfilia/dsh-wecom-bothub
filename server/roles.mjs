/**
 * 群内角色与「本群权限」。
 *
 * - 拥有者（owner）：每个群唯一，拥有全部权限（内置硬限制除外）。
 * - 管理员（admin）：多人，能力由本群矩阵决定。
 * - 成员（member）：能力同样由本群矩阵决定。
 * 单聊不套用本群矩阵：默认跟随全局能力开关，也可以在该会话里改成自定义。
 */
import { store } from './store.mjs';
import { capabilityOf, capabilitySettings } from './capabilities.mjs';

export const ROLE_LABELS = { owner: '拥有者', admin: '管理员', member: '成员' };

function effectiveValues(saved, defaults = capabilitySettings()) {
  return Object.fromEntries(Object.entries(defaults).filter(([id]) => id !== 'computer')
    .map(([id, value]) => [id, typeof saved?.[id] === 'boolean' ? saved[id] : value]));
}

/** 合并默认值与本群保存的矩阵；电脑控制始终锁定。 */
export function accessMatrix(conv) {
  const saved = (conv && conv.access) || {};
  const defaults = capabilitySettings();
  const pick = role => effectiveValues(saved[role], defaults);
  return { member: pick('member'), admin: pick('admin'), owner: { apps: true, plugins: true } };
}

export function memberRole(conv, userId) {
  if (!conv || conv.type !== 'group' || !userId) return 'member';
  return store.memberRole(conv.id, userId);
}

// Require both the immutable inbound sender and the current role. Never infer from text or quotes.
export function isOwnerTurn(conv, turn) {
  return !!turn?.ownerAtStart && !turn.signal?.aborted && memberRole(conv, turn.actorId) === 'owner'
    && store.matchesInbound(conv, turn.messageId, turn.actorId);
}

/** 某项能力在会话里是否启用：单聊/群聊有单独设置就用它，否则用默认值。 */
export function conversationCapabilityEnabled(conv, userId, capId) {
  if (memberRole(conv, userId) === 'owner') return true;
  if (capId === 'computer') return false;
  if (!conv) return capabilitySettings()[capId] === true;
  if (conv.type === 'group') {
    const role = memberRole(conv, userId);
    return accessMatrix(conv)[role === 'admin' ? 'admin' : 'member'][capId] === true;
  }
  const access = singleAccess(conv);
  return access.values[capId] === true;
}

/**
 * 统一的能力拒绝原因：空串表示放行（继续走权限档位、命令规则与硬拒绝）。
 * 优先级：会话单独设置 > 默认能力；拥有者在群里始终全权。
 */
export function conversationCapabilityDenial(conv, userId, toolName) {
  const cap = capabilityOf(toolName);
  if (!cap) return '';
  if (conversationCapabilityEnabled(conv, userId, cap.id)) return '';
  if (cap.locked) return '控制电脑仅限本群拥有者。';
  const scope = !conv ? '默认' : conv.type === 'group' ? ROLE_LABELS[memberRole(conv, userId)] : '本会话';
  const target = !conv ? '审批与权限 → 默认能力' : conv.type === 'group' ? '会话设置 → 本群权限' : '会话设置 → 本会话权限';
  return `「${cap.name}」在${scope}权限里已关闭，请机主在「${target}」调整。不要改用其他工具重试。`;
}

/** 审批决策权：拥有者 / 管理员，或全局白名单。 */
export function canApprove(conv, userId, whitelist = []) {
  const id = String(userId || '').trim();
  if (!id) return false;
  if (conv?.type === 'group') {
    const role = memberRole(conv, id);
    if (role === 'owner' || role === 'admin') return true;
  }
  return Array.isArray(whitelist) && whitelist.includes(id);
}

/** 单聊权限：默认 inherit（跟随全局），custom 时使用自己的 values。 */
export function singleAccess(conv) {
  const saved = (conv?.access && conv.access.single) || {};
  return {
    mode: saved.mode === 'custom' ? 'custom' : 'inherit',
    values: effectiveValues(saved.mode === 'custom' ? saved.values : null),
  };
}
