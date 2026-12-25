/**
 * 应答引擎调度
 *  - 会话绑定模型 conv.model / 全局 defaultModel：
 *      'dsh'                 → DSH Agent（宿主默认模型）
 *      'dsh:<provider>/<model>' → DSH Agent 指定模型
 *      'p:<providerId>'      → 直接调用 OpenAI / Anthropic 兼容接口
 *  - DSH 不可用（独立运行）时回退到直接模型并告警一次
 */
import { store, log, bus } from './store.mjs';
import { autoReply } from './providers.mjs';
import { publicIdentityReply } from './public-identity.mjs';
import { prepareGifPreviews } from './gif-preview.mjs';

let dsh = null;
let warnedFallback = false;

export function setDshEngine(e) { dsh = e; warnedFallback = false; }
export function getDshEngine() { return dsh; }

export function engineStatus() {
  return {
    engine: store.getSetting('engine', 'dsh'),
    defaultModel: store.getSetting('defaultModel', 'dsh'),
    defaultPrompt: store.getSetting('defaultPrompt', ''),
    defaultPermission: store.getSetting('defaultPermission', ''),
    dsh: dsh ? dsh.status() : { available: false, sessions: 0, pendingApprovals: 0 },
  };
}

export function isDshModel(spec) {
  const s = spec || store.getSetting('defaultModel', 'dsh') || 'dsh';
  return s === 'dsh' || s.startsWith('dsh:') || (s.startsWith('p:') && !!dsh?.available);
}

/**
 * 统一自动回复入口。
 * @param hooks { messageId, internal, signal, onDelta(fullText), onStatus({kind,...}) }
 */
export async function dispatchAutoReply(conv, text, images = [], hooks = {}) {
  if (!hooks.internal) return runReply(conv, text, images, hooks);
  // 工作台请求没有经过企微通道；排队中、处理中和独立直连请求都需随上下文重置取消。
  const controller = new AbortController();
  const reset = id => { if (id === conv.id) controller.abort(new Error('会话上下文已重置')); };
  const signal = hooks.signal ? AbortSignal.any([controller.signal, hooks.signal]) : controller.signal;
  bus.on('context-reset', reset);
  try { return await runReply(conv, text, images, { ...hooks, signal }); }
  finally { bus.off('context-reset', reset); }
}

async function runReply(conv, text, images, hooks) {
  const { messageId, signal, internal = false } = hooks;
  signal?.throwIfAborted();
  const identity = !internal && publicIdentityReply(conv, text);
  if (identity) {
    hooks.onDelta?.(identity.reply);
    return { text: identity.reply, tools: [], promptId: identity.promptId, provider: { id: 'public-identity', name: '身份答复' } };
  }
  const spec = conv.model || store.getSetting('defaultModel', 'dsh') || 'dsh';
  const prepared = await prepareGifPreviews(images);
  signal?.throwIfAborted();
  if (isDshModel(spec)) {
    if (dsh?.available) {
      const prompt = prepared.note ? `${text || '请描述图片。'}\n【${prepared.note}】` : text;
      const { text: answer, tools, stickerSkipped } = await dsh.reply(conv, prompt, {
        images: prepared.images, quote: hooks.quote, actorId: internal ? '' : hooks.actorId || '',
        messageId, internal, signal, onDelta: hooks.onDelta, onStatus: hooks.onStatus,
      });
      return { text: answer, tools: tools || [], stickerSkipped, provider: { id: spec.startsWith('p:') ? spec.slice(2) : 'dsh', name: dsh.modelLabel?.(spec) || 'DSH Agent' } };
    }
    if (!warnedFallback) {
      warnedFallback = true;
      log('warn', 'DSH Agent 引擎不可用（当前未运行在 DSH 内），回退为直接调用模型');
    }
    // 指定了具体 DSH 模型但引擎未就绪时，不应静默换成别的模型，直接报错让用户知道
    if (spec.startsWith('dsh:')) {
      throw new Error(`DSH Agent 引擎未就绪，无法使用模型 ${spec}。请确认工作台运行在 DSH 内，或切换为直连模型。`);
    }
  }
  const r = await autoReply(conv, text, prepared.images, { messageId, internal, actorId: hooks.actorId, signal, onDelta: hooks.onDelta, imageNote: prepared.note });
  return { text: r.text, tools: [], provider: r.provider, promptId: r.promptId };
}

/** 全部可选模型（供 Web / IM 的 /model 列表） */
export async function listAllModels() {
  const out = [];
  if (dsh?.available) {
    const def = dsh.defaultSelection?.();
    out.push({ id: 'dsh', label: `DSH 默认模型${def ? ` · ${def.model}` : ''}`, kind: 'dsh', provider: def?.provider || '', model: def?.model || '' });
    for (const m of await dsh.listModels()) {
      if (def && m.provider === def.provider && m.model === def.model) continue;
      out.push({ id: `dsh:${m.provider}/${m.model}`, label: `${m.name}`, kind: 'dsh', provider: m.provider, model: m.model, providerName: m.providerName, description: m.description });
    }
  }
  for (const p of store.listProviders().filter((x) => x.enabled)) {
    out.push({ id: `p:${p.id}`, label: `${p.name} · ${p.model}`, kind: 'direct', provider: p.protocol, model: p.model, providerName: p.name });
  }
  return out;
}

export function modelLabelOf(spec, catalog = []) {
  if (!spec || spec === 'dsh') return catalog.find((m) => m.id === 'dsh')?.label || 'DSH 默认模型';
  if (spec.startsWith('p:')) return store.listProviders().find((p) => `p:${p.id}` === spec)?.name || spec;
  return catalog.find((m) => m.id === spec)?.label || spec;
}
