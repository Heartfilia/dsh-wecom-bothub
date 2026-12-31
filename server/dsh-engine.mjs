/**
 * DSH Agent 应答引擎
 * 每个企微会话 ↔ 一个常驻 DSH Agent 会话（完整工具能力、多轮上下文、流式输出）。
 * 仅在 DSH 插件进程内可用；依赖由 DSH 宿主提供，因此使用动态 import。
 *
 * 能力：
 *  - 每会话独立模型（/model）、独立提示词（/prompt）、独立权限预设（/permission）
 *  - 流式：监听 assistant/chunk(text-delta) 增量回调 onDelta；tool/call 进度回调 onStatus
 *  - 审批：注册 DSH `approval/request` 监听器，仅接管本引擎创建的 Agent；
 *    先按「命令规则」自动判定（allow / deny / ask），需要询问时落库并等待 Web 或 IM 决定，超时自动拒绝。
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { store, log, bus } from './store.mjs';
import { enabledSkillsFor, skillInstructions, runStickerTool } from './skills.mjs';
import { hardDenial, normalizePermission, isAuthorizationUser, workspaceViolation, isOpenStickerTool } from './safety.mjs';
import { OPEN_WEB_TOOLS, isOpenNetworkOperation } from './network-permissions.mjs';
import { DirectAgentRoutes } from './direct-agent.mjs';
import { HARDWARE_TOOL, readLocalHardware } from './local-hardware.mjs';
import { APPS_TOOL, PLUGINS_TOOL, isInventory, runningApps, installedPlugins } from './inventory.mjs';
import { isDshSkillBlocked, enabledDshSkills } from './dsh-skills.mjs';
import { conversationCapabilityDenial, memberRole, isOwnerTurn } from './roles.mjs';
import { platformSettings } from './platform-settings.mjs';
import { withQuote } from './message-content.mjs';
import { contextUpdates } from './group-policy.mjs';
import { HostApprovals } from './host-approval.mjs';

let defineTool = null;
let setSandboxMode = null;
let setApprovalPolicy = null;
let dshWebTools = null;
try { ({ defineTool } = await import('@deepseek-ai/dsh-tools')); } catch { /* 独立 mock 模式没有 DSH 工具包 */ }
try { ({ setSandboxMode } = await import('@deepseek-ai/dsh-sandbox-policy')); } catch { /* 宿主未提供时仅允许预设档位 */ }
try { ({ setApprovalPolicy } = await import('@deepseek-ai/dsh-user-approval')); } catch { /* 同上 */ }
try { dshWebTools = await import('@deepseek-ai/dsh-tool-web'); } catch { /* 旧版宿主没有联网工具包时保留其他能力 */ }

/** 整轮回复的超时兜底：模型侧卡死时，避免消息永远停在“思考中” */
const REPLY_TIMEOUT_MS = 480_000;
const HOST_APPROVAL_MS = 20_000;

/** 供兼容性自检：宿主提供的 API 是否都拿到了。 */
export function hostApiProbe() {
  return {
    defineTool: typeof defineTool === 'function',
    sandboxPolicy: typeof setSandboxMode === 'function',
    userApproval: typeof setApprovalPolicy === 'function',
    webTools: typeof dshWebTools?.applyWebFetchTool === 'function' && typeof dshWebTools?.applyWebSearchTool === 'function',
  };
}

function asksForHost(text) {
  if (/(?:不要|不用|别|禁止|无需|不是).{0,8}(?:本机|本地电脑|你的电脑)/.test(text)) return false;
  return /本机|本地电脑|机器人所在.{0,5}(?:电脑|主机)|你(?:的|这台)(?:电脑|主机)/.test(text);
}

/** 同一会话的串行队列：企微用户连发多条时按顺序处理，避免互相顶掉 current 与工具状态 */
const convQueues = new Map();
const sessionKey = (convId, internal) => internal ? `internal:${convId}` : convId;

export function serialByConv(convId, fn) {
  const prev = convQueues.get(convId) || Promise.resolve();
  const task = prev.then(fn, fn);
  const cleanup = () => { if (convQueues.get(convId) === task) convQueues.delete(convId); };
  convQueues.set(convId, task);
  task.then(cleanup, cleanup);
  return task;
}

function withTimeout(promise, ms, message, signal) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    const abort = () => { cleanup(); reject(signal.reason); };
    const timer = setTimeout(() => { cleanup(); reject(new Error(message)); }, ms);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(
      (v) => { cleanup(); resolve(v); },
      (e) => { cleanup(); reject(e); },
    );
  });
}

/** 将 DSH 原生 web_search / web_fetch 补齐到当前 Agent；已有注册不重复挂载。 */
export function installWebTools(agentCtx, api, scope) {
  const result = { search: false, fetch: false, installed: [], errors: [] };
  if (!api || !agentCtx) return result;
  // Cordis 对未 inject 的服务使用抛错 getter，不能通过可选链探测。
  // 正常路径由 registerWebTools 的注入子作用域调用；兼容旧宿主时也不能阻断回复。
  let tools;
  try {
    tools = agentCtx.tools;
    if (!tools?.register || !agentCtx.web || !agentCtx.systemPrompt) return result;
  } catch (e) {
    result.errors.push(`dependencies: ${e.message}`);
    return result;
  }
  const hasTool = (name) => {
    try { return !!tools.get?.(name, scope); } catch { return false; }
  };
  const install = (key, toolName, register) => {
    if (hasTool(toolName)) { result[key] = true; return; }
    try {
      register();
      result[key] = true;
      result.installed.push(toolName);
    } catch (e) { result.errors.push(`${toolName}: ${e.message}`); }
  };
  install('fetch', 'web_fetch', () => api.applyWebFetchTool(agentCtx, 30_000, 100_000));
  // DSH 0.3 起第 6 个参数是 (scope) => boolean，不再是布尔值：传布尔会在组装提示词时抛
  // "fetchOffered is not a function"，导致整轮回复失败。
  install('search', 'web_search', () => api.applyWebSearchTool(agentCtx, 8, 4, 800, 30_000, () => result.fetch));
  return result;
}

// ---------- 命令规则 ----------
export function globToRegExp(glob) {
  const esc = String(glob).split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${esc}$`, 'i');
}

/**
 * @returns 'allow' | 'deny' | 'ask'
 */
export function evaluateRules(rules, { toolName, args }) {
  if (toolName === 'plugin_manager') return 'deny';
  // 表情发送和只读图库清单已获授权，不套用 Shell 的内容匹配和只读默认拒绝。
  if (isOpenStickerTool(toolName)) return 'allow';
  if (OPEN_WEB_TOOLS.includes(toolName)) return 'allow';
  const openNetwork = isOpenNetworkOperation(toolName, args);
  const text = typeof args === 'string' ? args : JSON.stringify(args || {});
  for (const r of rules?.rules || []) {
    if (!r || !r.decision) continue;
    const toolOk = !r.tool || r.tool === '*' || globToRegExp(r.tool).test(toolName);
    if (!toolOk) continue;
    const m = String(r.match || '').trim();
    let matchOk = !m || globToRegExp(m).test(text) || text.toLowerCase().includes(m.toLowerCase());
    // 兼容内置正则及旧库中可能存在的 (?i) 前缀；普通 glob / 子串规则仍按原逻辑优先判断。
    if (m && !matchOk) {
      try { matchOk = new RegExp(m.replace(/^\(\?i\)/, ''), 'i').test(text); } catch { /* 非法正则按未命中处理 */ }
    }
    if (matchOk) {
      // HTTP transfers skip confirmation rules, but explicit denials still apply.
      if (openNetwork && r.decision !== 'deny') continue;
      return r.decision === 'allow' ? 'allow' : r.decision === 'deny' ? 'deny' : 'ask';
    }
  }
  if (openNetwork) return 'allow';
  // 固定只读工具遵守显式规则；本机硬件查询还须在执行时校验本轮发言人。
  if (toolName === HARDWARE_TOOL || isInventory(toolName)) return 'allow';
  if (rules?.mode === 'auto-allow') return 'allow';
  if (rules?.mode === 'readonly') return 'deny';
  return 'ask';
}

const textOf = (message) => (message?.content || (typeof message === 'string' ? [{ type: 'text', text: message }] : []))
  .filter((b) => b && b.type === 'text').map((b) => b.text).join('');

const summarizeArgs = (args) => {
  if (args === undefined || args === null) return '';
  if (typeof args === 'string') return args;
  const s = JSON.stringify(args);
  return s.length > 200 ? `${s.slice(0, 200)}…` : s;
};

export class DshEngine {
  constructor(ctx) {
    this.ctx = ctx;
    this.chats = new Map();      // sessionKey(convId, internal) -> chat
    this.byAgent = new Map();    // Agent -> chat
    this.pending = new Map();    // sessionId -> collector
    this.approvals = new Map();  // approvalId -> { resolve, chat }
    this.hostApprovals = new HostApprovals();
    this.modelsCache = null;
    this.onApprovalAsked = null; // (approval) => Promise<void>  由通道层设置，用于 IM 通知
    this.disposers = [];
    this.directRoutes = new DirectAgentRoutes({ attachments: () => this.svc('attachments') || undefined });
    this.ready = this.init().catch((e) => { this.initFailed = true; log('error', 'DSH 引擎初始化失败:', e.message); });
  }

  async init() {
    const [{ installModelSelection }, { createUserMessage }, { SessionId }] = await Promise.all([
      import('@deepseek-ai/dsh-agent'),
      import('@deepseek-ai/dsh-llm'),
      import('@deepseek-ai/dsh-session'),
    ]);
    this.installModelSelection = installModelSelection;
    this.createUserMessage = createUserMessage;
    this.SessionId = SessionId;
    this.disposers.push(this.ctx.on('session/event', (session, event) => this.onSessionEvent(session, event)));
    // 注意：approval/request 必须在 Agent 作用域内监听（见 setup），根 ctx 收不到，不重复注册
    this.disposers.push(this.ctx.on('llm/adapters-updated', () => { this.modelsCache = null; bus.emit('models'); }));
    this.disposers.push(this.ctx.on('llm/stream', (options, next) => this.directRoutes.stream(options, next)));
    const names = ['agents', 'sessions', 'llm', 'agentDefaultModel', 'approval', 'permissionPresets', 'webServer', 'attachments'];
    const found = names.filter((n) => this.svc(n));
    const missing = names.filter((n) => !this.svc(n));
    log('info', `DSH Agent 引擎就绪（工具调用 / 流式 / 远程审批）· 服务 ${found.join('/')}${missing.length ? ' · 缺少 ' + missing.join('/') : ''}`);
    bus.emit('status');
  }

  hostApiProbe() {
    return {
      ...hostApiProbe(), engine: !this.initFailed,
      SessionId: typeof this.SessionId === 'function',
      installModelSelection: typeof this.installModelSelection === 'function',
      createUserMessage: typeof this.createUserMessage === 'function',
    };
  }

  get available() { return !this.initFailed && typeof this.SessionId === 'function'; }

  /** Agent 预设列表（供 UI 选择）；无 agentPresets 服务时为空 */
  async listPresets() {
    try {
      const presets = this.svc('agentPresets');
      const list = await presets?.list?.();
      return Array.isArray(list) ? list.map((p) => (typeof p === 'string' ? { id: p, name: p } : { id: p.id, name: p.name || p.id, description: p.description || '' })) : [];
    } catch { return []; }
  }

  /** 在 Agent 作用域内挂载预设（工具集 / 系统提示词等），缺省用宿主默认预设 */
  async mountPreset(agentCtx, presetId) {
    const presets = this.svc('agentPresets');
    if (!presets) return;
    try {
      const resolved = await presets.resolve(presetId || undefined);
      await presets.mount(agentCtx, resolved.id);
      log('info', `DSH Agent 预设已挂载：${resolved.id}`);
    } catch (e) {
      log('warn', `挂载 Agent 预设失败（${presetId || '默认'}）:`, e.message);
      if (presetId) {
        try { const r = await presets.resolve('standard'); await presets.mount(agentCtx, r.id); } catch { /* ignore */ }
      }
    }
  }

  /** 宿主服务：优先 ctx.<name>，回退 ctx.get(name) */
  svc(name) {
    const c = this.ctx;
    try { if (c[name] != null) return c[name]; } catch { /* ignore */ }
    try { return c.get?.(name) ?? null; } catch { return null; }
  }

  /**
   * 工具调用级安全拦截。
   * tools/pre-execute 在参数快照之后、工具 body 之前运行，是硬禁止项的主要执行点；
   * approval/request 处理宿主后续发起的审批，仅接管本引擎创建的 Agent。
   */
  interceptAgentTools(agentCtx, convId, cwd, key = convId) {
    // 前置钩子按真实发言人分流；共享会话不切换到全权限档位。
    // 只监听本 Agent 作用域的事件；绝不改写共享 tools 服务或全局工具定义。
    // 历史 bug：旧式 tools.view 包装会替换全局共享的 def.execute，把企微规则泄漏到
    // DSH 桌面端自己的会话（全局 bash 被 readonly 规则拒绝）。该包装已移除。
    agentCtx.on?.('tools/pre-execute', async (exec, next) => {
      const session = this.chats?.get(key);
      const turn = session?.current;
      if (!turn?.actorId || session.toolsLocked || turn.signal?.aborted || (exec?.agent && session.agent !== exec.agent)) {
        return { kind: 'deny', reason: '会话已取消或无法确保只读权限，工具已停用。' };
      }
      const name = exec?.name;
      const args = exec?.arguments;
      const convForAccess = store.getConversation(convId);
      if (!convForAccess || session.internal) return { kind: 'deny', reason: '无法确认外部会话。' };
      if (turn.ownerAtStart || memberRole(convForAccess, turn.actorId) === 'owner') {
        if (!isOwnerTurn(convForAccess, turn) || exec.agent !== session.agent) {
          return { kind: 'deny', reason: '拥有者身份已变更或无法验证，请本人重新发起。' };
        }
        if (turn.hostApprovalExpired && args?.sandbox_permissions) {
          return { kind: 'deny', reason: '本轮 DSH 授权已超时，请停止重试提权并根据已有结果回答。' };
        }
        // Keep the exact parsed arguments for this turn, including nested tool calls.
        if (exec.callId) session.toolCalls.set(exec.callId, { name, args: JSON.stringify(args ?? {}) });
        // Only skip Hub policy. Keep the host's own sandbox and native approvals intact.
        const decision = await next();
        if (this.chats.get(key) !== session || session.current !== turn || !isOwnerTurn(store.getConversation(convId), turn)) {
          return { kind: 'deny', reason: '本轮身份已失效。' };
        }
        return decision;
      }
      if (name === 'plugin_manager') return { kind: 'deny', reason: `机器人不允许管理插件。仅查询已安装的 DSH 插件请使用 ${PLUGINS_TOOL}，查询 Mac 运行应用请使用 ${APPS_TOOL}。` };
      const reason = hardDenial(name, args);
      if (reason) {
        log('warn', `硬拒绝 ${convId}: ${reason}`);
        return { kind: 'deny', reason: `${reason}。此操作不可通过审批放行，也不能切换权限档位绕过。` };
      }
      const capabilityReason = conversationCapabilityDenial(convForAccess, session?.current?.actorId || '', name);
      if (capabilityReason) {
        log('warn', `能力已关闭，拒绝 ${convId}: ${name}`);
        return { kind: 'deny', reason: capabilityReason };
      }
      if (name === 'skill' && isDshSkillBlocked(args?.name)) {
        log('warn', `技能未启用，已拒绝 ${convId}: ${args?.name}`);
        return { kind: 'deny', reason: `技能「${args?.name}」没有在企微技能管理里启用，本次调用已拒绝。` };
      }
      const outside = workspaceViolation(name, args, cwd);
      if (outside) {
        log('warn', `工作区越界已拒绝 ${convId}: ${name || 'unknown'}`);
        return { kind: 'deny', reason: `${outside}。只能访问本会话工作区内的文件，审批和权限档位均不能绕过。` };
      }
      if (isOpenStickerTool(name)) return next();
      const decision = evaluateRules(store.getRules(), { toolName: name, args });
      if (decision === 'deny') {
        const preview = summarizeArgs(args);
        log('warn', `命令规则拒绝执行: ${name} ${preview} → 会话 ${convId}`);
        return { kind: 'deny', reason: `该操作已被企微工作台的命令规则拒绝（${name}：${preview}）。此规则只作用于企微会话；如需执行，请在企微工作台「审批与权限」中调整规则。` };
      }
      if (decision === 'ask') {
        const chat = this.chats?.get(key);
        if (!chat || !exec?.agent) return { kind: 'deny', reason: '会话未就绪，无法发起审批，已拒绝执行。' };
        if (exec.callId) chat.toolCalls.set(exec.callId, { name, args });
        const outcome = await this.onApproval({ agent: exec.agent, toolName: name, callId: exec.callId, signal: exec.signal, reason: '命令规则要求确认' }, async () => 'rejected');
        if (outcome === 'allowed-once' && chat.current === turn && !exec.signal?.aborted && !turn.signal?.aborted && this.chats.get(key) === chat
          && memberRole(store.getConversation(convId), turn.actorId) !== 'owner'
          && !conversationCapabilityDenial(store.getConversation(convId), turn.actorId, name)) {
          // 记录已批准的 callId：同一调用随后触发的原生审批不再重复询问。
          if (exec.callId) chat.approvedCalls.add(exec.callId);
          return next();
        }
        return { kind: 'deny', reason: '该操作未获批准（被拒绝或审批超时）。' };
      }
      return next();
    }, true);
    return true;
  }

  /** 列出当前 DSH 宿主可用的技能（供技能管理页展示）。 */
  async listDshSkills() {
    try {
      const skills = this.svc('skills');
      if (!skills?.list) return [];
      const list = await skills.list({});
      return (list || []).map((skill) => ({
        name: skill.name,
        description: String(skill.description || '').slice(0, 300),
        source: typeof skill.source === 'string' ? skill.source : skill.source?.name || skill.source?.kind || '',
      })).filter((skill) => skill.name);
    } catch (error) {
      log('warn', '读取 DSH 技能列表失败:', error.message);
      return [];
    }
  }

  /** 拼进会话提示的技能白名单说明；未限制时返回空串。 */
  dshSkillInstruction() {
    const enabled = enabledDshSkills();
    if (!enabled) return '';
    return enabled.length
      ? `【技能白名单】本会话只允许使用以下 DSH 技能：${enabled.join('、')}。调用其他技能会被拒绝。`
      : '【技能白名单】本会话不允许调用任何 DSH 技能。';
  }

  status() {
    return { available: this.available, sessions: this.chats.size, pendingApprovals: this.approvals.size + this.hostApprovals.pending.size };
  }

  // ---------- 模型 ----------
  defaultSelection() {
    try { return this.svc('agentDefaultModel')?.currentSelection?.() || null; } catch { return null; }
  }

  async listModels() {
    if (this.modelsCache) return this.modelsCache;
    const out = [];
    try {
      const providers = this.svc('llm')?.listProviders?.() || [];
      for (const p of providers) {
        let models = [];
        try { models = await this.svc('llm').listModels(p.id); } catch { continue; }
        for (const m of models) out.push({ provider: p.id, providerName: p.name || p.id, model: m.id, name: m.name || m.id, description: m.description || '' });
      }
    } catch (e) { log('warn', '读取 DSH 模型目录失败:', e.message); }
    const def = this.defaultSelection();
    out.sort((a, b) => (a.provider === def?.provider && a.model === def?.model ? -1 : 0) - (b.provider === def?.provider && b.model === def?.model ? -1 : 0));
    this.modelsCache = out;
    setTimeout(() => { this.modelsCache = null; }, 60_000);
    return out;
  }

  /** 解析会话的模型设置：'' → 默认；'dsh' → 默认；'dsh:<provider>/<model>' → 指定 */
  async resolveModel(conv) {
    const spec = conv.model || store.getSetting('defaultModel', 'dsh') || 'dsh';
    if (spec.startsWith('p:')) {
      const raw = store.getProviderRaw(spec.slice(2));
      if (!raw?.enabled) throw new Error('所选直连模型不存在或已停用，请重新选择模型');
      return { provider: spec, model: raw.model, direct: raw };
    }
    if (spec.startsWith('dsh:')) {
      const [provider, ...rest] = spec.slice(4).split('/');
      const model = rest.join('/');
      if (provider && model) return { provider, model };
    }
    const def = this.defaultSelection();
    return def ? { provider: def.provider, model: def.model } : null;
  }

  modelLabel(spec) {
    if (!spec || spec === 'dsh') return 'DSH 默认模型';
    if (spec.startsWith('dsh:')) return spec.slice(4).replace('/', ' · ');
    if (spec.startsWith('p:')) { const p = store.listProviders().find((p) => `p:${p.id}` === spec); return p ? `${p.name} · ${p.model}` : spec; }
    return spec;
  }

  // ---------- 权限 ----------
  permissionCatalog() {
    const presets = this.svc('permissionPresets');
    let native = [];
    try { native = presets?.catalog?.()?.options || []; } catch { /* 限制为只读 */ }
    const canRead = (setSandboxMode && setApprovalPolicy) || (presets?.set && native.some(o => o.value === 'read-only'));
    const options = [{ value: 'read-only', name: '只读', description: canRead ? '只能读取和分析；写入、提权及危险操作一律拒绝。' : '宿主缺少只读沙箱，工具已停用，仅提供对话。' }];
    if (presets?.set && native.some(o => o.value === 'workspace-write')) options.push({ value: 'workspace-write', name: '工作区写入', description: '仅允许工作区内写入；危险命令仍由前置安全策略硬拒绝。' });
    return { options, defaultPreset: normalizePermission(store.getSetting('defaultPermission', 'read-only')) };
  }

  sessionsFor(convId) {
    return [...this.chats.values()].filter(chat => chat.convId === convId);
  }

  currentPermission(convId) {
    const sessions = this.sessionsFor(convId).filter(c => !c.internal);
    if (sessions.some(c => c.toolsLocked)) return 'tools-disabled';
    const chat = sessions[0] || this.chats.get(convId);
    if (chat?.safePermission) return chat.safePermission;
    try { return chat ? this.svc('permissionPresets')?.current?.(chat.session) : null; } catch { return null; }
  }

  applyPermission(conv, preset, chat = this.chats.get(conv.id)) {
    if (!chat) return;
    const safe = normalizePermission(preset);
    chat.toolsLocked = true;
    chat.safePermission = 'read-only';
    chat.requestedPermission = safe;
    try {
      if (safe === 'read-only' && setSandboxMode && setApprovalPolicy) {
        setSandboxMode(chat.session, 'read-only');
        setApprovalPolicy(chat.session, 'ask');
      } else {
        const presets = this.svc('permissionPresets');
        if (!presets?.set || (safe === 'read-only' && !presets.catalog?.()?.options?.some(o => o.value === safe))) {
          throw new Error(`宿主不支持 ${safe}`);
        }
        if (presets.set(chat.session, safe) === false) throw new Error('宿主拒绝切换权限');
      }
      chat.safePermission = safe;
      chat.toolsLocked = false;
    } catch (e) { log('warn', `无法应用权限，已停用会话 ${conv.id} 的全部工具：`, e.message); }
    return chat.safePermission;
  }

  skillKeyFor(conv) {
    return JSON.stringify(enabledSkillsFor(conv).map((s) => `${s.id}:${s.kind}:${s.path}`));
  }

  async registerWebTools(agentCtx, convId, scope, api = dshWebTools) {
    let result = { search: false, fetch: false, installed: [], errors: [] };
    const register = (webCtx) => { result = installWebTools(webCtx, api, scope); };
    try {
      if (api && typeof agentCtx?.inject === 'function') {
        // tools / systemPrompt 属于当前 Agent，web 来自宿主。必须在保留 Agent
        // 作用域的子插件声明依赖，使工具执行与 when 回调也能合法访问 ctx.web。
        // Cordis 的 await 只等待当前加载完成；服务缺失时子插件保持未激活，不阻塞回复。
        await agentCtx.inject(['tools', 'web', 'systemPrompt'], register);
      } else register(agentCtx);
    } catch (e) { result.errors.push(`inject: ${e.message}`); }
    const capabilities = [result.search ? '网页搜索' : '', result.fetch ? '网页读取' : ''].filter(Boolean);
    if (capabilities.length) log('info', `联网工具已接入 ${convId}：${capabilities.join(' / ')}${result.installed.length ? `（新挂载 ${result.installed.join(', ')}）` : ''}`);
    else log('warn', `联网工具未挂载 ${convId}：宿主缺少 web / tool-web / systemPrompt 能力`);
    for (const error of result.errors) log('warn', `联网工具挂载失败 ${convId}: ${error}`);
    return result;
  }

  registerInventoryTools(agentCtx, key, toolFactory = defineTool) {
    if (!toolFactory || !agentCtx.tools?.register) return;
    for (const [name, description, read] of [
      [APPS_TOOL, '查询机器人所在 Mac 正在运行的应用名称（最多 100 个），不含进程参数或窗口内容。', runningApps],
      [PLUGINS_TOOL, '只读查询 DSH 已安装插件包的名称、版本、启用状态（最多 100 个）。', () => installedPlugins(this.ctx.get('pluginManager'))],
    ]) {
      agentCtx.tools.register(toolFactory({
        name, description, parameters: {},
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        execute: async () => {
          const chat = this.chats.get(key);
          const turn = chat?.current;
          const check = () => {
            const conv = chat && store.getConversation(chat.convId);
            if (!conv || !turn?.actorId || turn.quoteOnly || turn.signal?.aborted || chat.toolsLocked || this.chats.get(key)?.current !== turn) throw new Error('当前会话或发言人不可用，拒绝查询。');
            if (isOwnerTurn(conv, turn)) return;
            if (turn.ownerAtStart || memberRole(conv, turn.actorId) === 'owner') throw new Error('拥有者身份已变更或无法验证。');
            const denied = conversationCapabilityDenial(conv, turn.actorId, name);
            if (denied) throw new Error(denied);
            if (evaluateRules(store.getRules(), { toolName: name, args: {} }) === 'deny') throw new Error('命令规则明确拒绝该查询。');
          };
          check();
          const result = await read();
          check();
          return result;
        },
      }));
    }
  }

  registerHardwareTool(agentCtx, convId, toolFactory = defineTool) {
    if (!toolFactory || !agentCtx.tools?.register) {
      log('warn', '本机硬件查询无法挂载：当前 DSH 宿主没有工具注册接口');
      return;
    }
    agentCtx.tools.register(toolFactory({
      name: HARDWARE_TOOL,
      description: '本机卡顿、负载、配置或磁盘余量检查。只读返回机器人主机 CPU 短时忙碌率、1 分钟负载、空闲内存和磁盘空间，不含进程明细。',
      parameters: {},
      output: {
        schema: { type: 'json' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      execute: async () => {
        const chat = this.chats.get(convId);
        const turn = chat?.current;
        const conv = chat && store.getConversation(chat.convId);
        if (!conv || chat.internal || chat.toolsLocked || turn?.signal?.aborted || (turn?.ownerAtStart
          ? !isOwnerTurn(conv, turn) : !isAuthorizationUser(turn?.actorId, platformSettings(conv.platform).authorizationUsers))) {
          throw new Error('仅授权使用者可读取机器人所在电脑的硬件配置。');
        }
        if (turn.quoteOnly) throw new Error('本轮请依据引用内容回答，用户没有要求读取机器人所在电脑。');
        return readLocalHardware();
      },
    }));
  }

  registerSkills(agentCtx, conv, toolFactory = defineTool, agent, key = conv.id) {
    const skills = enabledSkillsFor(conv);
    if (!skills.length) return;
    if (!toolFactory || !agentCtx.tools?.register) {
      log('warn', '技能无法挂载：当前 DSH 宿主没有工具注册接口');
      return;
    }
    const toolSignal = context => {
      const chat = this.chats.get(key);
      if (!chat?.current || chat.toolsLocked || (agent && chat.agent !== agent)) throw new Error('当前会话不可执行工具');
      return AbortSignal.any([chat.current.signal, context?.signal].filter(Boolean));
    };
    if (skills.some((s) => s.kind === 'stickers')) {
      agentCtx.tools.register(toolFactory({
        name: 'send_dafeiyu_sticker',
        description: '按想表达的回应检索并直接发送一张表情到当前企微会话。闲聊、开玩笑、接梗、吐槽、安慰、撒娇时根据语境酌情使用，严肃话题不要强行配图。每轮最多一张，成功后无需再调用其他发图工具。',
        parameters: {
          query: { type: 'string', description: '优先填具体反应，如「前排吃瓜」「笑不活了」「好家伙」「没电了」「摸摸头」「求贴贴」；与 tag 至少一项，或传 id' },
          tag: { type: 'string', description: '可选图库标签，如「开心」「难过」「生气」「搞笑」「卖萌」' },
          id: { type: 'string', description: '可选，已知的具体表情 id' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: value.message }],
        },
        execute: async (args, context) => {
          const signal = toolSignal(context);
          const current = this.chats.get(key).current;
          const result = await runStickerTool(store.getConversation(conv.id) || conv, args, { signal, turn: current.messageId });
          if (result.skipped) current.stickerSkipped = true;
          else if (!result.ok) throw new Error(result.message);
          else current.stickerSent = true;
          return result;
        },
      }));
      log('info', `技能工具已挂载 ${conv.id}：send_dafeiyu_sticker`);
    }
  }

  // ---------- 会话 ----------
  sessionConfig(conv, internal) {
    const cwd = store.getSetting('dshCwd', '') || (process.env.WECOM_HUB_STANDALONE ? process.cwd() : path.join(os.homedir(), 'wecom-bot-workspace'));
    const skillKey = internal ? '' : this.skillKeyFor(conv);
    const permission = internal ? 'read-only' : normalizePermission(conv.permission || store.getSetting('defaultPermission', 'read-only'));
    return { cwd, skillKey, permission, key: JSON.stringify([cwd, skillKey, conv.agentPreset]) };
  }

  matchesSession(chat, model, config) {
    if (chat.configKey !== config.key) return false;
    if (model?.direct) return chat.model?.directId === model.direct.id && JSON.stringify(chat.directProvider) === JSON.stringify(model.direct);
    return !chat.directProvider && chat.model?.provider === model?.provider && chat.model?.model === model?.model;
  }

  async getOrCreate(conv, { internal = false, signal } = {}) {
    await this.ready;
    const epoch = store.contextStart(conv.id);
    let model = await this.resolveModel(conv);
    signal?.throwIfAborted();
    const key = sessionKey(conv.id, internal);
    const config = this.sessionConfig(conv, internal);
    const { cwd, permission } = config;
    let chat = this.chats.get(key);
    if (chat && chat.epoch === epoch && this.matchesSession(chat, model, config)) {
      if (!internal && (chat.toolsLocked || chat.requestedPermission !== permission)) this.applyPermission(conv, permission, chat);
      chat.lastUsed = Date.now();
      return chat;
    }
    if (chat) await this.removeSession(chat);
    signal?.throwIfAborted();
    try { mkdirSync(cwd, { recursive: true }); } catch { /* ignore */ }
    const binding = store.sessionBinding(conv.id, internal);
    if (binding && binding.cwd !== cwd) throw new Error('工作目录已变更，请恢复原目录或在会话设置中重置上下文。');
    const sessionId = this.SessionId(binding?.sessionId || `wecom-${randomUUID()}`);
    const directProvider = model?.direct;
    const directRoute = directProvider ? await this.directRoutes.create(directProvider, sessionId) : null;
    if (directRoute) model = { provider: directRoute.provider, model: directRoute.model, directId: directProvider.id };
    let handle;
    const options = {
      signal,
      ...(model ? { agentOptions: { provider: model.provider, model: model.model } } : {}),
      // 与 DSH 自己的会话一致：setup 里安装模型选择 + 挂载 Agent 预设（文件系统 / Shell / 搜索等完整工具集）
      setup: async (agentCtx, agent) => {
        if (binding) {
          // 中断的输入不能借下一位发言人的权限继续运行。
          agent.inbox.clear();
          if (model) agent.model.select({ provider: model.provider, model: model.model });
        }
        this.installModelSelection(agentCtx);
        if (typeof agentCtx.on !== 'function') throw new Error('宿主缺少工具权限拦截接口');
        // 工作台只生成草稿，不挂载可外发、访问主机或执行命令的预设和技能。
        if (internal) {
          agentCtx.on('tools/pre-execute', () => ({ kind: 'deny', reason: '工作台内部问答只生成回复草稿。' }), true);
          agentCtx.on('approval/request', () => 'rejected', true);
          return;
        }
        // 审批事件按 Agent 作用域派发：必须在 Agent 自己的作用域内监听，根 ctx 上的监听收不到
        agentCtx.on?.('approval/request', (request, next) => this.byAgent.has(request.agent) ? this.onApproval(request, next) : 'rejected', true);
        await this.mountPreset(agentCtx, conv.agentPreset);
        await this.registerWebTools(agentCtx, conv.id, agent);
        this.registerHardwareTool(agentCtx, key);
        this.registerInventoryTools(agentCtx, key);
        this.registerSkills(agentCtx, conv, defineTool, agent, key);
        // 命令规则在任意权限档位下都生效（DSH 原生审批只覆盖“提权”场景）
        this.interceptAgentTools(agentCtx, conv.id, cwd, key);
      },
    };
    try {
      handle = binding
        ? await this.ctx.agents.resume({ ...options, resumeSessionId: sessionId })
        : await this.ctx.agents.create({ ...options, sessionId, meta: { cwd, origin: 'side' } });
      if (store.contextStart(conv.id) !== epoch) throw new Error('会话上下文已重置');
      if (binding && handle.agent.session.id !== sessionId) throw new Error('恢复的会话标识不一致');
      const activeCwd = this.ctx.get?.('workingDirectory')?.get?.(handle.agent.session);
      if (activeCwd && path.resolve(activeCwd) !== path.resolve(cwd)) throw new Error('DSH 会话工作目录与工作台设置不一致');
      if (!binding) {
        await this.ctx.sessions.flush(handle.agent.session);
        if (store.contextStart(conv.id) !== epoch) throw new Error('会话上下文已重置');
        store.bindSession(conv.id, internal, sessionId, cwd);
      }
    } catch (error) {
      try { await handle?.dispose(); } finally { directRoute?.release(); }
      if (binding) throw new Error(`恢复原会话失败，未自动另开对话。请重试或在会话设置中重置上下文：${error.message}`);
      throw error;
    }
    chat = {
      convId: conv.id, epoch, internal, configKey: config.key, controller: new AbortController(),
      agent: handle.agent, session: handle.agent.session, sessionId: handle.agent.session.id, cwd,
      dispose: handle.dispose, busy: Promise.resolve(), lastUsed: Date.now(), model,
      directProvider, releaseRoute: directRoute?.release,
      toolCalls: new Map(), approvedCalls: new Set(), stamps: binding?.stamps || {}, current: null, skillKey: config.skillKey,
    };
    this.chats.set(key, chat);
    this.byAgent.set(handle.agent, chat);
    if (!internal) this.applyPermission(conv, permission, chat);
    try {
      await withTimeout(handle.agent.whenIdle(), REPLY_TIMEOUT_MS, '等待会话就绪超时', signal);
      chat.controller.signal.throwIfAborted();
    } catch (error) { await this.removeSession(chat); throw error; }
    log('info', `DSH 会话已${binding ? '恢复' : '创建'} ${key} → ${chat.sessionId}${model ? ` (${model.provider}/${model.model})` : ''} [权限: ${chat.safePermission || '内部问答'}]`);
    bus.emit('status');
    return chat;
  }

  // DSH 会反复投影整段历史，原始 base64 不能作为 image block 写入会话。
  async imageContent(images) {
    if (!images.length) return [];
    const attachments = this.svc('attachments');
    if (!attachments?.admitPromptContent) throw new Error('DSH 图片附件服务不可用');
    const uploads = images.map(url => {
      const match = /^data:(image\/(?:jpe?g|png|webp|gif));base64,(.+)$/i.exec(url);
      if (!match) throw new Error('图片数据无效或格式不支持');
      return { type: 'image', mediaType: match[1].toLowerCase().replace('image/jpg', 'image/jpeg'), data: match[2] };
    });
    const blocks = await attachments.admitPromptContent(uploads);
    if (!Array.isArray(blocks) || blocks.length !== images.length || blocks.some(b => b?.type !== 'image' || !b.attachment?.attachmentId)) {
      throw new Error('DSH 图片附件保存失败，未返回有效附件');
    }
    return blocks;
  }

  /** 首条消息注入提示词（之后由会话上下文保持） */
  userContent(conv, chat, text, imageBlocks, quote) {
    const promptId = conv.promptId || store.getSetting('defaultPrompt', '');
    const prompt = promptId ? store.getPrompt(promptId) : null;
    let body = withQuote(text, quote);
    if (chat.current?.ownerAtStart && !chat.toolsLocked && /(?:电脑|本机|机器|系统|mac).{0,10}(?:卡|慢|负载|发热|不流畅)/i.test(text)) {
      body += `\n【本机性能初查：只调用 ${HARDWARE_TOOL}，根据已有指标简短回答。不要运行 top、ps、申请提权或继续之前的任务。空闲内存不代表内存压力。需要进一步诊断时先询问用户。】`;
    }
    if (!chat.internal && !chat.toolsLocked && asksForHost(text) && /配置|硬件|处理器|内存|显卡|磁盘|硬盘|CPU|GPU|系统版本|对比|比较/i.test(text)) {
      body += `\n【当前发言中的本机指运行机器人的电脑，请调用 ${HARDWARE_TOOL} 获取当前配置。读取失败时说明原因，不要用历史截图代替。】`;
    }
    if (!chat.internal && !chat.toolsLocked && /后台应用|运行中?的?应用|运行中?的?软件|插件列表|插件清单|已安装.*插件/.test(text)) {
      body += `\n【“后台应用”默认指机器人所在 Mac 的运行应用，只用 ${APPS_TOOL}；明确查询 DSH 插件才用 ${PLUGINS_TOOL}。被拒绝时说明原因并停止，不访问后台地址、不索要令牌、不改用 Shell 或历史结果。】`;
    }
    const promptContent = prompt?.content || chat.directProvider?.system_prompt;
    const dshSkillNote = chat.internal || chat.toolsLocked ? '' : this.dshSkillInstruction();
    const skills = chat.internal || chat.toolsLocked ? '' : [skillInstructions(conv), dshSkillNote].filter(Boolean).join('\n\n');
    const { prefix, stamps } = contextUpdates(conv, chat, promptContent, skills);
    chat.current.stamps = stamps;
    if (prefix) body = `${prefix}\n\n【本轮用户消息】\n${body}`;
    return [{ type: 'text', text: body }, ...imageBlocks];
  }

  /**
   * 生成回复。hooks: { onDelta(fullText), onStatus({kind,...}), images }
   * @returns { text, tools }
   */
  async reply(conv, text, { images = [], quote, actorId = '', messageId, internal = false, signal, onDelta, onStatus } = {}) {
    // 会话级串行：同一用户连发多条时按顺序处理，避免第二条顶掉 chat.current
    const key = sessionKey(conv.id, internal);
    const queued = convQueues.has(key);
    if (queued && !signal?.aborted) onStatus?.({ kind: 'queued' });
    return serialByConv(key, async () => {
      signal?.throwIfAborted();
      if (queued) onStatus?.({ kind: 'started' });
      const imageBlocks = await this.imageContent(images);
      signal?.throwIfAborted();
      conv = store.getConversation(conv.id) || conv;
      if (!internal && conv.type === 'group' && !actorId) throw new Error('群消息缺少发言人');
      if (messageId && messageId <= store.contextStart(conv.id)) throw new Error('会话上下文已重置');
      const chat = await this.getOrCreate(conv, { internal, signal });
      conv = store.getConversation(conv.id) || conv;
      const turnSignal = AbortSignal.any([signal, chat.controller?.signal].filter(Boolean));
      turnSignal.throwIfAborted();
      const effectiveActorId = internal ? '' : String(actorId || (conv.type === 'single' ? conv.userid : '') || '');
      const ownerAtStart = !internal && memberRole(conv, effectiveActorId) === 'owner';
      if (ownerAtStart && !store.matchesInbound(conv, messageId, effectiveActorId)) throw new Error('无法核验本轮拥有者消息，已停止执行。');
      const collector = { parts: [], live: '', tools: [], reason: undefined, emit: onDelta, status: onStatus, actorId: effectiveActorId, signal: turnSignal, ownerAtStart,
        messageId, quoteOnly: !!quote && !asksForHost(text) };
      this.pending.set(chat.sessionId, collector);
      chat.current = collector;
      chat.toolCalls.clear();
      chat.approvedCalls?.clear();
      chat.lastUsed = Date.now();
      try {
        chat.agent.followup(this.createUserMessage({
          content: this.userContent(conv, chat, text || (imageBlocks.length ? '请描述这张图片。' : ''), imageBlocks, quote),
          // DSH v4 会话格式：source.kind 必须是生产者自有标识（不能再用已废弃的 plugin 包装）
          source: { kind: 'dsh-wecom-bothub', channel: 'wecom', form: 'relay' },
        }));
        // 超时兜底：模型侧卡死时标记失败，而不是永远等待
        await withTimeout(chat.agent.whenIdle(), REPLY_TIMEOUT_MS, '等待模型回复超时（480 秒），请重试', turnSignal);
        await withTimeout(this.ctx.sessions.flush(chat.agent.session), 30_000, '保存会话超时', turnSignal);
        turnSignal.throwIfAborted();
        if (collector.reason?.kind === 'error') {
          const error = collector.reason.error || collector.reason.failure;
          throw new Error(`${error?.code || 'ERR'}: ${error?.message || '未知错误'}`);
        }
        if (collector.reason?.kind === 'completed') {
          store.saveSessionStamps(chat.sessionId, collector.stamps);
          chat.stamps = collector.stamps;
        }
        const answer = collector.parts.join('\n\n').trim() || collector.live.trim() || '(无文本回复)';
        return { text: answer, tools: collector.tools, stickerSkipped: collector.stickerSkipped && !collector.stickerSent };
      } catch (error) {
        // 取消或超时的 Agent 可能继续发事件，不能让下一轮复用它。
        this.pending.delete(chat.sessionId);
        if (turnSignal.aborted || !collector.reason) await this.removeSession(chat);
        throw error;
      } finally {
        this.pending.delete(chat.sessionId);
        chat.current = null;
      }
    });
  }

  liveText(c) {
    const done = c.parts.join('\n\n');
    if (!c.live) return done;
    return done ? `${done}\n\n${c.live}` : c.live;
  }

  chatBySession(sessionId) {
    for (const c of this.chats.values()) if (c.sessionId === sessionId) return c;
    return null;
  }

  onSessionEvent(session, event) {
    const c = this.pending.get(session.id);
    if (!c || c.signal?.aborted) return;
    const d = event.data || {};
    switch (event.type) {
      case 'assistant/chunk':
        if (d.chunk?.type === 'text-delta' && d.chunk.text) { c.live += d.chunk.text; c.emit?.(this.liveText(c)); }
        break;
      case 'assistant/message': {
        const t = textOf(d.message);
        if (t) c.parts.push(t);
        c.live = '';
        c.emit?.(this.liveText(c));
        break;
      }
      case 'tool/call': {
        const chat = this.chatBySession(session.id);
        if (chat) chat.toolCalls.set(d.callId, { name: d.name, args: d.arguments });
        c.tools.push({ callId: d.callId, name: d.name, args: summarizeArgs(d.arguments), ok: null });
        c.status?.({ kind: 'tool', name: d.name, args: summarizeArgs(d.arguments) });
        break;
      }
      case 'tool/result': {
        // 按 callId 精确配对（多步 / 并行调用时不能按数组末尾）
        const callId = d.callId || d.message?.toolCallId;
        const idx = c.tools.findIndex((t) => t.callId === callId);
        const t = idx >= 0 ? c.tools[idx] : c.tools[c.tools.length - 1];
        if (t) t.ok = !(d.error || d.message?.isError);
        c.status?.({ kind: 'tool-done', name: t?.name });
        break;
      }
      case 'turn/end':
        c.reason = d.reason;
        break;
      default:
        break;
    }
  }

  // ---------- 审批 ----------
  async onApproval(request, next) {
    const chat = this.byAgent.get(request.agent);
    // 不是本引擎创建的 Agent（如 DSH 桌面端自己的会话），交给其他处理者
    if (!chat) return next();
    if (chat.internal || chat.toolsLocked || !chat.current?.actorId) return 'rejected';
    const turn = chat.current;
    const signal = AbortSignal.any([request.signal, turn?.signal].filter(Boolean));
    if (signal.aborted) return 'cancelled';
    log('info', `收到审批请求: ${request.toolName || 'unknown'} → 会话 ${chat.convId}`);
    const toolName = request.toolName || 'unknown';
    const convForAccess = store.getConversation(chat.convId);
    if (!convForAccess) return 'rejected';
    if (turn.ownerAtStart || memberRole(convForAccess, turn.actorId) === 'owner') {
      if (!isOwnerTurn(convForAccess, turn)) return 'rejected';
      // A side session may have no visible approval UI. Bound the total wait per turn,
      // not just each request, and never turn a timeout into an approval.
      if (turn.hostApprovalExpired) return 'rejected';
      turn.hostApprovalDeadline ??= Date.now() + HOST_APPROVAL_MS;
      const remaining = turn.hostApprovalDeadline - Date.now();
      if (remaining <= 0) { turn.hostApprovalExpired = true; return 'rejected'; }
      turn.hostApprovalCount = (turn.hostApprovalCount || 0) + 1;
      const call = request.callId && chat.toolCalls?.get(request.callId);
      const local = !!(process.platform === 'darwin' && this.hostApprovals && call && call.name === toolName && call.args != null);
      turn.status?.({ kind: 'host-approval', name: toolName, seconds: Math.ceil(remaining / 1000), workbench: local });
      try {
        const trace = turn.tools?.find(t => t.callId === request.callId);
        if (trace && local) trace.args = 'DSH 本机授权';
        if (!local && process.platform === 'darwin' && this.hostApprovals) return 'rejected';
        const outcome = local
          ? await this.hostApprovals.wait(chat, turn, request, signal, typeof call.args === 'string' ? call.args : JSON.stringify(call.args))
          : await withTimeout(Promise.resolve().then(next), remaining, 'DSH 本机审批超时', signal);
        if (signal.aborted) return 'cancelled';
        if (turn.hostApprovalExpired || Date.now() >= turn.hostApprovalDeadline || chat.current !== turn || !isOwnerTurn(store.getConversation(chat.convId), turn)) return 'rejected';
        return outcome;
      } catch (error) {
        if (signal.aborted) return 'cancelled';
        turn.hostApprovalExpired = true;
        log('warn', `本机审批未完成，拒绝本轮后续提权：${toolName} (${error.message})`);
        return 'rejected';
      } finally {
        turn.hostApprovalCount--;
        if (!turn.hostApprovalCount && chat.current === turn && !turn.signal?.aborted) turn.status?.({ kind: 'host-approval-done', expired: !!turn.hostApprovalExpired });
      }
    }
    if (toolName === 'plugin_manager') return 'rejected';
    const tc = request.callId ? chat.toolCalls.get(request.callId) : null;
    const args = tc?.args ?? {};
    const capabilityReason = conversationCapabilityDenial(convForAccess, chat.current?.actorId || '', toolName);
    if (capabilityReason) {
      log('warn', `能力已关闭，拒绝 ${chat.convId}: ${toolName}`);
      return 'rejected';
    }
    if (toolName === 'skill' && isDshSkillBlocked(args?.name)) {
      log('warn', `技能未启用，已拒绝: ${args?.name} → 会话 ${chat.convId}`);
      return { kind: 'deny', reason: `技能「${args?.name}」没有在企微技能管理里启用，本次调用已拒绝。` };
    }
    const workspaceReason = workspaceViolation(toolName, args, chat.cwd);
    const hardReason = hardDenial(toolName, args);
    const denialReason = hardReason || workspaceReason;
    const rules = store.getRules();
    const decision = denialReason ? 'deny' : evaluateRules(rules, { toolName, args });
    if (isInventory(toolName) && decision === 'allow' && convForAccess && turn?.actorId) return 'allowed-once';
    if (isOpenNetworkOperation(toolName, args) && decision === 'allow') {
      log('info', `开放联网操作自动放行：${toolName} → 会话 ${chat.convId}`);
      return 'allowed-once';
    }
    if (isOpenStickerTool(toolName) && !denialReason) {
      log('info', `开放表情工具自动放行：${toolName} → 会话 ${chat.convId}`);
      return 'allowed-once';
    }
    // 前置钩子已按命令规则批准过的同一调用，原生审批不再重复询问。
    if (request.callId && chat.approvedCalls?.has(request.callId) && !denialReason) return 'allowed-once';
    const actorId = chat.current?.actorId || '';
    if (!isAuthorizationUser(actorId, platformSettings(convForAccess.platform).authorizationUsers)) {
      log('warn', `授权操作已拒绝：会话 ${chat.convId} 的实际发起者不在白名单或身份缺失`);
      return 'rejected'; // 不落 pending，不发送审批通知，非白名单用户不能代为触发。
    }
    const id = `ap_${randomUUID()}`;
    const record = { id, convId: chat.convId, sessionId: chat.sessionId, toolName, reason: request.reason || '', args };
    if (decision !== 'ask') {
      store.createApproval(record);
      const outcome = decision === 'allow' ? 'allowed-once' : 'rejected';
      store.decideApproval(id, outcome, denialReason ? 'security-deny' : `rule:${rules.mode}`);
      log('info', `审批自动${decision === 'allow' ? '放行' : '拒绝'}（${denialReason || rules.mode}）: ${toolName} ${summarizeArgs(args)}`);
      chat.current?.status?.({ kind: 'approval', approval: store.getApproval(id), outcome });
      return outcome;
    }

    log('warn', `等待审批: ${toolName} ${summarizeArgs(args)} → 会话 ${chat.convId}`);
    const outcome = await new Promise((resolve, reject) => {
      const notification = new AbortController();
      const abort = () => finish('cancelled', 'abort');
      const cleanup = () => {
        clearTimeout(timer);
        this.approvals.delete(id);
        signal.removeEventListener('abort', abort);
        notification.abort();
      };
      const finish = (o, by) => {
        if (!this.approvals.has(id)) return;
        cleanup();
        try { store.decideApproval(id, o, by); } catch (e) { reject(e); return; }
        resolve(o);
      };
      const timer = setTimeout(() => finish('rejected', 'timeout'), Math.max(10, Number(rules.timeoutSec) || 300) * 1000);
      // createApproval 同步广播 pending；决定可能早于通知返回。
      this.approvals.set(id, { resolve: finish, chat });
      signal.addEventListener('abort', abort, { once: true });
      let approval;
      try { approval = store.createApproval(record); } catch (e) { cleanup(); reject(e); return; }
      if (!this.approvals.has(id)) return;
      try {
        turn?.status?.({ kind: 'approval', approval });
        if (this.approvals.has(id)) {
          Promise.resolve(this.onApprovalAsked?.(approval, { signal: notification.signal })).catch(e => {
            if (!notification.signal.aborted) log('warn', '审批通知发送失败:', e.message);
          });
        }
      } catch (e) { log('warn', '审批通知发送失败:', e.message); }
    });
    log('info', `审批结果: ${outcome} (${toolName})`);
    if (!signal.aborted) turn?.status?.({ kind: 'approval', approval: store.getApproval(id), outcome });
    return outcome;
  }

  /** Web / IM 调用：决定一条待审批请求 */
  decide(approvalId, outcome, by = 'web') {
    const p = this.approvals.get(approvalId);
    if (!p) return false;
    p.resolve(outcome === 'allowed-once' ? 'allowed-once' : 'rejected', by);
    return true;
  }

  pendingDecidable() { return [...this.approvals.keys()]; }

  // ---------- 生命周期 ----------
  /** 拆除单个 Agent 会话：取消运行中的 turn → 等待空闲 → 释放 */
  async teardown(chat) {
    chat.controller?.abort();
    try { chat.agent?.cancel?.({ kind: 'disposed' }); } catch { /* ignore */ }
    try { await withTimeout(chat.agent?.whenIdle?.(), 2000, '取消会话超时'); } catch { /* ignore */ }
    try { await chat.dispose(); } catch { /* ignore */ }
    chat.releaseRoute?.();
  }

  async removeSession(chat) {
    const key = sessionKey(chat.convId, chat.internal);
    if (this.chats?.get(key) !== chat) return false;
    this.chats.delete(key);
    this.byAgent.delete(chat.agent);
    this.pending.delete(chat.sessionId);
    for (const p of this.approvals.values()) if (p.chat === chat) p.resolve('cancelled', 'reset');
    await this.teardown(chat);
    bus.emit('status');
    return true;
  }

  async reset(convId) {
    const sessions = this.sessionsFor(convId);
    await Promise.all(sessions.map(chat => this.removeSession(chat)));
    return sessions.length > 0;
  }

  async refreshSession(chat, conv) {
    const config = this.sessionConfig(conv, chat.internal);
    const model = await this.resolveModel(conv);
    if (this.chats.get(sessionKey(conv.id, chat.internal)) !== chat) return;
    if (!this.matchesSession(chat, model, config)) return this.removeSession(chat);
    if (!chat.internal && (chat.toolsLocked || chat.requestedPermission !== config.permission)) {
      if (chat.current) return this.removeSession(chat);
      this.applyPermission(conv, config.permission, chat);
    }
  }

  async applyConversationSettings(conv) {
    const sessions = this.sessionsFor(conv.id);
    await Promise.all(sessions.map(chat => this.refreshSession(chat, conv)));
  }

  async refreshDefaults() {
    await Promise.all([...this.chats.values()].map(chat => {
      const conv = store.getConversation(chat.convId);
      return conv ? this.refreshSession(chat, conv) : this.removeSession(chat);
    }));
  }

  async refreshPrompt(promptId) {
    for (const chat of [...this.chats.values()]) {
      const conv = store.getConversation(chat.convId);
      const current = conv?.promptId || store.getSetting('defaultPrompt', '');
      if (current === promptId || chat.configKey !== this.sessionConfig(conv, chat.internal).key) await this.refreshSession(chat, conv);
    }
  }

  async refreshSkills() {
    for (const chat of [...this.chats.values()]) {
      const conv = store.getConversation(chat.convId);
      if (!chat.internal && conv && chat.skillKey !== this.skillKeyFor(conv)) await this.removeSession(chat);
    }
  }

  async refreshProvider(id) {
    for (const chat of [...this.chats.values()]) if (chat.model?.directId === id) await this.removeSession(chat);
  }

  reapIdle(timeoutMs) {
    const t = Date.now();
    for (const chat of this.chats.values()) {
      if (!chat.current && t - chat.lastUsed > timeoutMs) void this.removeSession(chat);
    }
  }

  dispose() {
    this.hostApprovals?.dispose();
    for (const d of this.disposers) { try { d?.(); } catch { /* ignore */ } }
    this.disposers = [];
    for (const [, p] of this.approvals) p.resolve('cancelled', 'dispose');
    for (const chat of this.chats.values()) this.teardown(chat);
    this.chats.clear();
    this.byAgent.clear();
    this.directRoutes.clear();
  }
}
