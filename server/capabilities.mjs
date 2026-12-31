/**
 * 能力开关：把「聊天」和「动手」分开管控。
 *
 * 入站门控决定谁能跟机器人说话；这里决定机器人能调用哪一类工具。
 * 默认只开放读取/写入/命令/联网/技能，电脑控制始终锁定（内置硬拒绝，勾选也不能放开）。
 */
import { store, bus } from './store.mjs';
import { APPS_TOOL, PLUGINS_TOOL } from './inventory.mjs';

const SETTING = 'capabilities';

export const CAPABILITIES = [
  { id: 'read', name: '读取文件', hint: 'read / glob / grep 等只读工具', patterns: [/^(?:read|read_file|glob|grep|ls|list_files|list_dir)$/i] },
  { id: 'write', name: '写入文件', hint: 'write / edit / apply_patch 等修改工作区的工具', patterns: [/^(?:write|write_file|edit|apply_patch|create_file|delete_file|move_file|mkdir)$/i] },
  { id: 'exec', name: '执行命令', hint: 'bash / shell / 终端命令，含 open -a 这类打开本地应用的操作', patterns: [/^(?:bash|sh|shell|exec|run_command|terminal|powershell|cmd)$/i] },
  { id: 'net', name: '联网', hint: 'web_search / web_fetch', patterns: [/^web_(?:search|fetch)$/i] },
  { id: 'skills', name: '技能', hint: '调用已启用的技能', patterns: [/^skill$/i] },
  { id: 'apps', name: '查看后台运行应用', hint: '仅返回机器人所在 Mac 的运行应用名称，群内回复全群可见', defaultOn: false, tool: APPS_TOOL },
  { id: 'plugins', name: '查看 DSH 插件列表', hint: '仅返回已安装插件包的名称、版本及启用状态，不允许管理插件', defaultOn: false, tool: PLUGINS_TOOL },
  { id: 'computer', name: '控制电脑', hint: '仅限经核验的本群拥有者，仍受 DSH 和操作系统授权限制', locked: true, patterns: [/computer|screenshot|screencapture|clipboard|gui|mouse|keyboard|^cua_run_code$/i] },
];

const byId = new Map(CAPABILITIES.map((c) => [c.id, c]));

/** 工具属于哪一类能力；没有匹配的返回 null（视为不受限）。 */
export function capabilityOf(toolName) {
  const name = String(toolName || '');
  for (const cap of CAPABILITIES) {
    if (cap.tool === name || cap.patterns?.some((re) => re.test(name))) return cap;
  }
  return null;
}

/** 新增主机清单能力须显式开启。 */
export function capabilitySettings() {
  const saved = store.getSetting(SETTING, {});
  const values = {};
  for (const cap of CAPABILITIES) {
    values[cap.id] = !cap.locked && (typeof saved?.[cap.id] === 'boolean' ? saved[cap.id] : cap.defaultOn !== false);
  }
  return values;
}

export function isCapabilityAllowed(toolName) {
  const cap = capabilityOf(toolName);
  if (!cap) return true;
  if (cap.locked) return false;
  return capabilitySettings()[cap.id] !== false;
}

export function saveCapabilities(patch = {}) {
  const current = capabilitySettings();
  const next = { ...current };
  for (const cap of CAPABILITIES) {
    if (cap.locked) continue;
    if (patch[cap.id] !== undefined) next[cap.id] = !!patch[cap.id];
  }
  store.setSetting(SETTING, next);
  bus.emit('status');
  return next;
}

export function capabilityCatalog() {
  const values = capabilitySettings();
  return CAPABILITIES.map(({ patterns, ...cap }) => ({ ...cap, enabled: values[cap.id] }));
}

export function capabilityDenial(toolName) {
  const cap = capabilityOf(toolName);
  if (!cap || isCapabilityAllowed(toolName)) return '';
  return cap.locked
    ? `「${cap.name}」属于内置安全限制，不能通过能力开关放开（${toolName}）。`
    : `「${cap.name}」能力已在「审批与权限 → 能力」里关闭，本次调用已拒绝（${toolName}）。`;
}
