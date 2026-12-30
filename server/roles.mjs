/**
 * 群内角色与「本群权限」。
 *
 * - 拥有者（owner）：每个群唯一，拥有全部权限（内置硬限制除外）。
 * - 管理员（admin）：多人，能力由本群矩阵决定。
 * - 成员（member）：能力同样由本群矩阵决定。
 * 单聊不套用本群矩阵，仍然只受全局能力开关约束。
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
