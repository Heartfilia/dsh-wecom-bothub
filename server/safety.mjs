import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shellNetworkCommand } from './network-permissions.mjs';

/** 统一安全边界：前置工具钩子、审批层和 IM/Web 设置共用。 */
export const SAFE_PERMISSIONS = ['read-only', 'workspace-write'];

// 用户已明确授权的表情能力：只开放固定工具，不扩展到图库维护或任意文件发送。
export const OPEN_STICKER_TOOLS = Object.freeze(['send_dafeiyu_sticker', 'send_meme', 'meme_list']);
export const isOpenStickerTool = (name) => OPEN_STICKER_TOOLS.includes(name);

export function normalizePermission(value, fallback = 'read-only') {
  const v = String(value || '').trim();
  if (SAFE_PERMISSIONS.includes(v)) return v;
  return SAFE_PERMISSIONS.includes(fallback) ? fallback : 'read-only';
}

export function normalizeAuthorizationUsers(value) {
  const input = Array.isArray(value) ? value : String(value || '').split(/[\s,，;；]+/);
  return [...new Set(input.map((id) => String(id || '').trim()).filter((id) => id && id.length <= 128))].slice(0, 100);
}

export function isAuthorizationUser(userId, users) {
  const id = String(userId || '').trim();
  return !!id && normalizeAuthorizationUsers(users).includes(id);
}

// match 供 SQLite 中的审批规则使用；不要再加 JavaScript 不支持的 (?i) 前缀。
export const HARD_DENY_RULES = [
  {
    id: 'builtin_deny_process_kill', label: '结束进程或软件', decision: 'deny',
    match: String.raw`\b(?:kill|killall|pkill|taskkill)\b|\bStop-Process\b|\b(?:process\.kill|os\.kill|Process\.Kill|TerminateProcess)\s*\(|\bSIG(?:TERM|KILL)\b`,
    pattern: /\b(?:kill|killall|pkill|taskkill)\b|\bStop-Process\b|\b(?:process\.kill|os\.kill|Process\.Kill|TerminateProcess)\s*\(|\bSIG(?:TERM|KILL)\b/i,
  },
  {
    id: 'builtin_deny_screenshot', label: '截图或屏幕采集', decision: 'deny',
    match: String.raw`\b(?:screencapture|screencap|screenshot|gnome-screenshot|spectacle|scrot)\b|screen[-_ ]?capture|ScreenCaptureKit|CGWindowListCreateImage|getDisplayMedia|captureScreenshot|ImageGrab|grabscreen|\bmss\s*\.|\.screenshot\s*\(`,
    pattern: /\b(?:screencapture|screencap|screenshot|gnome-screenshot|spectacle|scrot)\b|screen[-_ ]?capture|ScreenCaptureKit|CGWindowListCreateImage|getDisplayMedia|captureScreenshot|ImageGrab|grabscreen|\bmss\s*\.|\.screenshot\s*\(/i,
  },
  {
    id: 'builtin_deny_screen_record', label: '录屏或屏幕录制', decision: 'deny',
    match: String.raw`screen[-_ ]?record|record[-_ ]?screen|\brecordMyDesktop\b|\bAVCaptureScreenInput\b|\bffmpeg\b[^\n]*(?:avfoundation|gdigrab|x11grab)`,
    pattern: /screen[-_ ]?record|record[-_ ]?screen|\brecordMyDesktop\b|\bAVCaptureScreenInput\b|\bffmpeg\b[^\n]*(?:avfoundation|gdigrab|x11grab)/i,
  },
  {
    id: 'builtin_deny_gui_control', label: 'GUI 自动化或桌面控制', decision: 'deny',
    match: String.raw`\b(?:osascript|xdotool|pyautogui|pynput|robotjs|AutoHotkey)\b|System Events|AppleScript|CGEventCreate|\bSendInput\b|\bkeybd_event\b|\bmouse_event\b|\badb\s+shell\s+input\b`,
    pattern: /\b(?:osascript|xdotool|pyautogui|pynput|robotjs|AutoHotkey)\b|System Events|AppleScript|CGEventCreate|\bSendInput\b|\bkeybd_event\b|\bmouse_event\b|\badb\s+shell\s+input\b/i,
  },
  {
    id: 'builtin_deny_power', label: '关机、重启或注销系统', decision: 'deny',
    match: String.raw`\b(?:shutdown|reboot|halt|poweroff|logoff)\b|\b(?:Restart-Computer|Stop-Computer)\b|\bshutdown\.exe\b`,
    pattern: /\b(?:shutdown|reboot|halt|poweroff|logoff)\b|\b(?:Restart-Computer|Stop-Computer)\b|\bshutdown\.exe\b/i,
  },
];

const TOOL_NAME_DENIALS = [
  { label: '结束进程或软件', pattern: /(?:^|[_-])(?:kill|terminate)(?:[_-]|$)|(?:^|[_-])(?:process|app)(?:[_-])?(?:kill|terminate)(?:$|[_-])/i },
  { label: '截图或屏幕采集', pattern: /screenshot|screen[-_ ]?capture|capture[-_ ]?screen|get_current_page_screenshot/i },
  { label: '录屏或屏幕录制', pattern: /screen[-_ ]?record|record[-_ ]?screen|^start[_-]?(?:computer[_-]?)?recording$/i },
  { label: 'GUI 自动化或桌面控制', pattern: /^omni_device_use$|computer[-_ ]?use|desktop[-_ ]?control|gui[-_ ]?(?:action|control)|applescript/i },
];

const SHELL_TOOLS = new Set([
  'bash', 'shell', 'exec', 'exec_command', 'run', 'run_command', 'terminal', 'local_shell',
  'powershell', 'pwsh', 'cmd', 'shell_exec', 'run_shell_command',
]);
const COMMAND_KEYS = ['command', 'cmd', 'script', 'code', 'input'];

function shellCommand(args) {
  if (typeof args === 'string') return args;
  if (!args || typeof args !== 'object') return '';
  return COMMAND_KEYS.filter((key) => typeof args[key] === 'string').map((key) => args[key]).join('\n');
}

const FILE_TOOLS = new Set([
  'read', 'write', 'edit', 'read_image', 'glob', 'grep', 'ls', 'list', 'list_directory',
  'read_file', 'write_file', 'edit_file', 'create_file', 'delete_file', 'move_file', 'copy_file',
]);
const PATH_KEYS = [
  'file_path', 'filePath', 'path', 'paths', 'root', 'rootPath', 'directory', 'dir',
  'cwd', 'workdir', 'workingDirectory', 'source', 'destination', 'target', 'output', 'outputPath',
  'image', 'imagePath', 'oldPath', 'newPath',
];
const PARENT_PATH_REFERENCE = /(?:^|[\s"'`=(:,;])\.\.(?=$|[\s\\/)"'`,;])/;
const HOME_PATH_REFERENCE = /\$(?:HOME|\{HOME\})|~[\\/]|file:\/\/|Path\.home\s*\(|os\.homedir\s*\(|expanduser\s*\(|process\.env\.HOME|os\.environ\[['"]HOME['"]\]/i;
const WORKSPACE_REASON = '安全策略禁止访问当前工作区之外的文件或目录';

function expandHome(value) {
  const text = String(value || '').trim();
  if (text === '~') return os.homedir();
  return text.startsWith('~/') ? path.join(os.homedir(), text.slice(2)) : text;
}

function insideRoot(root, target) {
  return target === root || target.startsWith(root + path.sep);
}

function nearestRealPath(input) {
  let current = path.resolve(input);
  const suffix = [];
  while (true) {
    try { return path.join(fs.realpathSync(current), ...suffix); }
    catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(input);
      suffix.unshift(path.basename(current));
      current = parent;
    }
  }
}

function checkWorkspacePath(input, cwd, { urlAllowed = false } = {}) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  if (raw.includes('\0')) return WORKSPACE_REASON;
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(raw)) return urlAllowed ? '' : WORKSPACE_REASON;
  const root = path.resolve(expandHome(cwd));
  if (root === path.parse(root).root) return '安全策略拒绝使用系统根目录作为企微工作区';
  const target = path.resolve(root, expandHome(raw));
  if (!insideRoot(root, target)) return WORKSPACE_REASON;
  const realRoot = nearestRealPath(root);
  const realTarget = nearestRealPath(target);
  return insideRoot(realRoot, realTarget) ? '' : WORKSPACE_REASON;
}

function shellTokens(command) {
  return (command.match(/"(?:\\.|[^"])*"|'[^']*'|[^\s;|&<>()]+/g) || []).map((token) => {
    if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) return token.slice(1, -1);
    return token;
  });
}

/**
 * 文件工具与 Shell 的工作区硬边界。返回非空原因时必须在工具 body 前拒绝。
 * 表情技能不接受路径参数，因此不受内部固定资源路径影响。
 */
export function workspaceViolation(toolName, args = {}, cwd) {
  const name = String(toolName || '').trim().toLowerCase();
  const isShell = SHELL_TOOLS.has(name);
  const isFile = FILE_TOOLS.has(name);
  const objectArgs = args && typeof args === 'object' ? args : {};
  if (!isShell && !isFile && !('file_path' in objectArgs) && !('filePath' in objectArgs)) return '';
  if (!cwd) return '安全策略未确定当前工作区，已拒绝文件访问';

  if (isFile || 'file_path' in objectArgs || 'filePath' in objectArgs) {
    const keys = new Set(['file_path', 'filePath']);
    if (isFile) for (const key of PATH_KEYS) keys.add(key);
    for (const key of keys) {
      const values = Array.isArray(objectArgs[key]) ? objectArgs[key] : [objectArgs[key]];
      for (const value of values) {
        if (typeof value !== 'string' || !value.trim()) continue;
        const reason = checkWorkspacePath(value, cwd);
        if (reason) return reason;
      }
    }
    if (name === 'glob' && typeof objectArgs.pattern === 'string') {
      const reason = checkWorkspacePath(objectArgs.pattern, cwd);
      if (reason) return reason;
    }
  }
  if (!isShell) return '';

  const command = shellCommand(args);
  let commandCwd = cwd;
  const explicitCwd = objectArgs.cwd || objectArgs.workdir || objectArgs.workingDirectory;
  if (explicitCwd) {
    const reason = checkWorkspacePath(explicitCwd, cwd);
    if (reason) return reason;
    commandCwd = path.resolve(path.resolve(expandHome(cwd)), expandHome(explicitCwd));
  }
  if (PARENT_PATH_REFERENCE.test(command) || HOME_PATH_REFERENCE.test(command)) return WORKSPACE_REASON;
  // Download destinations may be attached to options, so token path checks alone are insufficient.
  for (const output of shellNetworkCommand(name, args)?.paths || []) {
    const reason = checkWorkspacePath(output, commandCwd);
    if (reason) return reason;
  }
  const absolute = /(?:^|[\s"'`=(,;])(\/[^\s"'`$;|&<>()]+)/g;
  for (const match of command.matchAll(absolute)) {
    const reason = checkWorkspacePath(match[1], commandCwd);
    if (reason) return reason;
  }
  // 对已存在的相对文件参数再检查真实路径，拦截工作区内指向外部的符号链接。
  for (const token of shellTokens(command)) {
    if (!token || token.startsWith('-') || token.includes('://') || token.includes('=')) continue;
    if (!/[\w.@/\\~-]/u.test(token)) continue;
    const candidate = path.resolve(path.resolve(expandHome(commandCwd)), expandHome(token));
    if (!fs.existsSync(candidate)) continue;
    const reason = checkWorkspacePath(token, commandCwd, { urlAllowed: true });
    if (reason) return reason;
  }
  return '';
}

/** 返回非空拒绝原因；调用方必须在任何工具 body 执行前检查。 */
export function hardDenial(toolName, args = {}) {
  const name = String(toolName || '').trim();
  for (const rule of TOOL_NAME_DENIALS) if (rule.pattern.test(name)) return `安全策略禁止${rule.label}：${name}`;
  if (!SHELL_TOOLS.has(name.toLowerCase())) return '';
  const command = shellCommand(args);
  if (!command) return '';
  for (const rule of HARD_DENY_RULES) if (rule.pattern.test(command)) return `安全策略禁止${rule.label}`;
  return '';
}

export function hardDenyStoreRules() {
  return HARD_DENY_RULES.map(({ id, match, decision }) => ({ id, tool: '*', match, decision }));
}

export function mergeHardDenyRules(rules = []) {
  const rest = (Array.isArray(rules) ? rules : []).filter((rule) => !HARD_DENY_RULES.some((deny) => deny.id === rule?.id));
  return [...hardDenyStoreRules(), ...rest];
}

/**
 * 外部 IM 入站的默认拒绝门控。
 * - 开启「公开模式」（所有人）：忽略白名单，任何有 ID 的发送者都能触发（白名单只用于审批）；
 * - 未开公开模式且配置了白名单：只有名单内的人能触发；
 * - 未开公开模式且白名单为空：拒绝所有外部发送者；
 * - 连发送者 ID 都拿不到时一律拒绝（无法核验身份）。
 * @returns {{allowed: boolean, reason: 'whitelisted'|'public-mode'|'not-whitelisted'|'no-whitelist'|'no-sender'}}
 */
export function inboundDecision(userId, { users = [], publicMode = false } = {}) {
  const id = String(userId || '').trim();
  if (!id) return { allowed: false, reason: 'no-sender' };
  // 「所有人」是机主的显式选择，优先于白名单；白名单此时只用于审批决策。
  if (publicMode) return { allowed: true, reason: 'public-mode' };
  const list = Array.isArray(users) ? users.filter(Boolean) : [];
  if (list.length) return isAuthorizationUser(id, list)
    ? { allowed: true, reason: 'whitelisted' }
    : { allowed: false, reason: 'not-whitelisted' };
  return { allowed: false, reason: 'no-whitelist' };
}

const denialNotices = new Map();
/** 拒绝提示每会话最多 5 分钟一次，避免刷屏。 */
export function shouldSendDenialNotice(convId, intervalMs = 5 * 60_000) {
  const now = Date.now();
  const last = denialNotices.get(convId) || 0;
  if (now - last < intervalMs) return false;
  denialNotices.set(convId, now);
  if (denialNotices.size > 500) denialNotices.delete(denialNotices.keys().next().value);
  return true;
}

export function denialText(reason) {
  if (reason === 'no-whitelist') return '未授权：这个机器人还没有配置使用者白名单，外部消息不会触发 Agent。请机主在 WeBotHub「审批与权限 → 授权使用者」里添加白名单，或把对话准入切到「所有人」。';
  if (reason === 'not-whitelisted') return '未授权：你不在这个机器人的使用者白名单内，消息不会触发 Agent。请联系机主在 WeBotHub 中添加。';
  return '未授权：无法核验发送者身份，消息不会触发 Agent。';
}
