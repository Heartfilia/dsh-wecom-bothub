/**
 * DSH 宿主技能的启用开关。
 *
 * DSH 的 skill 目录由宿主生成并随系统提示词下发，我们无法按会话删减目录本身；
 * 但可以在工具真正执行前拦掉未启用的 skill 调用，并在企微的提示里只列出允许的技能。
 * 未配置（null）时表示「全部允许」，保持与升级前一致。
 */
import { store, bus } from './store.mjs';

const SETTING = 'dshSkills';

/** @returns {string[] | null} 允许的技能名；null 表示不限制 */
export function enabledDshSkills() {
  const value = store.getSetting(SETTING, null);
  return Array.isArray(value) ? value : null;
}

export function isDshSkillBlocked(name) {
  const enabled = enabledDshSkills();
  if (!enabled) return false;
  return !enabled.includes(String(name || ''));
}

export function saveEnabledDshSkills(list) {
  const value = Array.isArray(list)
    ? [...new Set(list.map((x) => String(x || '').trim()).filter(Boolean))]
    : null;
  store.setSetting(SETTING, value);
  bus.emit('status');
  return value;
}
