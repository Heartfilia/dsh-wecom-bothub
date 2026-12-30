/**
 * 群内角色与「本群权限」。
 *
 * - 拥有者（owner）：每个群唯一，拥有全部权限（内置硬限制除外）。
 * - 管理员（admin）：多人，能力由本群矩阵决定。
 * - 成员（member）：能力同样由本群矩阵决定。
 * 单聊不套用本群矩阵：默认跟随全局能力开关，也可以在该会话里改成自定义。
 */
import { store } from './store.mjs';
import { capabilityOf, isCapabilityAllowed } from './capabilities.mjs';

export const ROLE_LABELS = { owner: '拥有者', admin: '管理员', member: '成员' };

const DEFAULT_MATRIX = {
  member: { read: true, write: true, exec: true, net: true, skills: true },
  admin: { read: true, write: true, exec: true, net: true, skills: true },
};

/** 合并默认值与本群保存的矩阵；电脑控制始终锁定。 */
export function accessMatrix(conv) {
  const saved = (conv && conv.access) || {};
  const pick = (role) => ({ ...DEFAULT_MATRIX[role], ...(saved[role] || {}) });
  return { member: pick('member'), admin: pick('admin') };
}

export function memberRole(conv, userId) {
  if (!conv || conv.type !== 'group' || !userId) return 'member';
  return store.memberRole(conv.id, userId);
}

/** 角色能力拒绝原因；空串表示放行（仍会继续走全局能力与安全规则）。 */
export function roleCapabilityDenial(conv, userId, toolName) {
  if (!conv || conv.type !== 'group') return '';
  const cap = capabilityOf(toolName);
  if (!cap || cap.locked) return '';           // 锁定的交给内置安全规则
  if (!isCapabilityAllowed(toolName)) return ''; // 全局已关，交给全局提示
  const role = memberRole(conv, userId);
  if (role === 'owner') return '';
  const matrix = accessMatrix(conv)[role === 'admin' ? 'admin' : 'member'];
  if (matrix[cap.id] === false) {
    return `「${cap.name}」在本群对${ROLE_LABELS[role]}已关闭，本次调用被拒绝。拥有者可在本群「审批与权限」里调整。`;
  }
  return '';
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

const DEFAULT_VALUES = { read: true, write: true, exec: true, net: true, skills: true };

/** 单聊权限：默认 inherit（跟随全局），custom 时使用自己的 values。 */
export function singleAccess(conv) {
  const saved = (conv?.access && conv.access.single) || {};
  return {
    mode: saved.mode === 'custom' ? 'custom' : 'inherit',
    values: { ...DEFAULT_VALUES, ...(saved.values || {}) },
  };
}

/** 单聊自定义权限的拒绝原因；inherit 时返回空串。 */
export function singleAccessDenial(conv, toolName) {
  if (!conv || conv.type === 'group') return '';
  const access = singleAccess(conv);
  if (access.mode !== 'custom') return '';
  const cap = capabilityOf(toolName);
  if (!cap || cap.locked) return '';
  if (!isCapabilityAllowed(toolName)) return '';
  if (access.values[cap.id] === false) {
    return `「${cap.name}」在本会话的自定义权限里已关闭，本次调用被拒绝。可在会话设置 → 本会话权限 里调整。`;
  }
  return '';
}
