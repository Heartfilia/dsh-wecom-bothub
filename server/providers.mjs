/**
 * 模型 Provider 层
 * protocol = openai     → OpenAI 兼容 /chat/completions（方舟豆包、DeepSeek、Kimi、GLM、Ollama、vLLM…）
 * protocol = openai-responses → OpenAI /responses
 * protocol = anthropic  → Anthropic 兼容 /v1/messages（Claude 系）
 */
import { store } from './store.mjs';

// 常用预设，方便在 UI 一键填充
export const PRESETS = [
  { id: 'openai', name: 'OpenAI 官方 · GPT-6.2 Sol', protocol: 'openai-responses', baseURL: 'https://api.openai.com/v1', model: 'gpt-6.2-sol', temperature: null },
  { id: 'openai-astra', name: 'OpenAI 官方 · GPT-6.2 Astra', protocol: 'openai-responses', baseURL: 'https://api.openai.com/v1', model: 'gpt-6.2-astra', temperature: null },
  { id: 'openai-terra', name: 'OpenAI 官方 · GPT-6.1 Terra', protocol: 'openai-responses', baseURL: 'https://api.openai.com/v1', model: 'gpt-6.1-terra', temperature: null },
  { id: 'openai-luna', name: 'OpenAI 官方 · GPT-6 Luna', protocol: 'openai-responses', baseURL: 'https://api.openai.com/v1', model: 'gpt-6-luna', temperature: null },
  { id: 'openai-chat', name: 'OpenAI 官方 · Chat Completions', protocol: 'openai', baseURL: 'https://api.openai.com/v1', model: 'gpt-6.2-sol', temperature: null },
  { id: 'ark', name: '豆包 · 火山方舟', protocol: 'openai', baseURL: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seed-2-1-pro-260915' },
  { id: 'ark-plan', name: '豆包 · 方舟 Agent Plan', protocol: 'openai', baseURL: 'https://ark.cn-beijing.volces.com/api/plan/v3', model: 'doubao-seed-2-1-pro' },
  { id: 'deepseek', name: 'DeepSeek 官方', protocol: 'openai', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'kimi', name: 'Kimi · Moonshot', protocol: 'openai', baseURL: 'https://api.moonshot.cn/v1', model: 'kimi-k2-0905-preview' },
  { id: 'glm', name: '智谱 GLM', protocol: 'openai', baseURL: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.6' },
  { id: 'qwen', name: '通义千问', protocol: 'openai', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-max' },
  { id: 'ollama', name: 'Ollama 本地', protocol: 'openai', baseURL: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b' },
  { id: 'anthropic', name: 'Claude 官方', protocol: 'anthropic', baseURL: 'https://api.anthropic.com', model: 'claude-sonnet-4-5' },
];

const defaultSamplingOnly = (model) => /^(?:gpt-[56](?:[.-]|$)|o[134](?:-|$))/i.test(model || '');

export async function listProviderModels(provider) {
  const base = (provider.baseURL || provider.base_url || '').replace(/\/+$/, '').replace(/\/(?:responses|chat\/completions|messages)$/, '');
  const apiKey = provider.apiKey || provider.api_key || '';
  const anthropic = provider.protocol === 'anthropic';
  const url = `${base}${anthropic && !base.endsWith('/v1') ? '/v1' : ''}/models`;
  const res = await fetch(url, {
    headers: anthropic ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } : { authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = await res.json();
  const entries = json.data ?? json.models;
  if (!Array.isArray(entries)) throw new Error('接口未返回有效模型列表');
  const models = new Map();
  for (const entry of entries) {
    const id = typeof entry === 'string' ? entry : entry?.id;
    if (typeof id === 'string' && id.trim()) models.set(id, { id, name: entry.display_name || id });
  }
  return [...models.values()].sort((a, b) => a.id.localeCompare(b.id));
}

async function* streamEvents(res) {
  if (!res.body) throw new Error('模型未返回可显示的文本');
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let done = false;
  try {
    while (!done) {
      const chunk = await reader.read();
      done = chunk.done;
      buf += dec.decode(chunk.value, { stream: !done });
      buf = buf.replace(/\r\n/g, '\n');
      if (done && buf.trim()) buf += '\n\n';
      let end;
      while ((end = buf.indexOf('\n\n')) >= 0) {
        const event = buf.slice(0, end);
        buf = buf.slice(end + 2);
        const payload = event.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
        if (!payload) continue;
        if (payload === '[DONE]') return;
        let json;
        try { json = JSON.parse(payload); } catch { continue; }
        yield json;
      }
    }
  } finally {
    if (!done) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function responseText(response) {
  return (response.output || []).filter((item) => item.type === 'message')
    .flatMap((item) => item.content || []).map((part) => part.type === 'output_text' ? part.text : part.type === 'refusal' ? part.refusal : '').join('');
}

function checkResponse(response) {
  if (response.error || ['failed', 'incomplete', 'cancelled'].includes(response.status)) {
    throw new Error(response.error?.message || `OpenAI response ${response.status}: ${response.incomplete_details?.reason || '未完成'}`);
  }
}

function visibleText(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('模型未返回可显示的文本');
  return text;
}

async function responsesChat(P, sys, messages, onDelta, signal) {
  const input = messages.map((message) => ({
    role: message.role,
    content: Array.isArray(message.content) ? message.content.map((part) => {
      if (part.type === 'text') return { type: 'input_text', text: part.text };
      if (part.type === 'image_url') return { type: 'input_image', image_url: part.image_url.url, ...(part.image_url.detail ? { detail: part.image_url.detail } : {}) };
      throw new Error(`Responses 不支持该消息内容：${part.type}`);
    }) : message.content,
  }));
  if (sys) input.unshift({ role: 'developer', content: sys });
  const base = P.baseURL.replace(/\/+$/, '');
  const res = await fetch(base.endsWith('/responses') ? base : `${base}/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${P.apiKey}` },
    body: JSON.stringify({ model: P.model, input, temperature: P.temperature, stream: !!onDelta, store: false }),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  if (!onDelta) {
    const response = await res.json();
    checkResponse(response);
    const text = visibleText(responseText(response));
    return { text, usage: response.usage };
  }
  let text = '';
  for await (const event of streamEvents(res)) {
    if (event.type === 'error') throw new Error(event.message || event.error?.message || 'OpenAI 流式请求失败');
    if (event.type === 'response.failed' || event.type === 'response.incomplete') {
      checkResponse(event.response || { status: event.type.slice('response.'.length) });
    }
    if (event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') {
      text += event.delta || '';
      onDelta(text);
    }
    if (event.type === 'response.completed') {
      const response = event.response || {};
      checkResponse(response);
      const finalText = visibleText(responseText(response) || text);
      if (text !== finalText) onDelta(finalText);
      return { text: finalText, usage: response.usage };
    }
  }
  throw new Error('OpenAI 流式连接中断，未收到完成事件');
}

function anthropicImage(url) {
  const match = /^data:(image\/(?:jpe?g|png|webp|gif));base64,(.+)$/i.exec(url);
  if (!match) throw new Error('图片数据无效或格式不支持');
  return { type: 'image', source: { type: 'base64', media_type: match[1].toLowerCase().replace('image/jpg', 'image/jpeg'), data: match[2] } };
}

/**
 * 调用模型，返回 { text, usage }。
 * msgs: [{role:'system'|'user'|'assistant', content}]；content 可为 string 或 多模态数组(仅 openai)
 */
export async function chat(provider, msgs, { images = [], onDelta, signal: parentSignal } = {}) {
  parentSignal?.throwIfAborted();
  const timeout = AbortSignal.timeout(180_000);
  const signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout;
  // 兼容 snake_case（数据库行）与 camelCase（API 传入）
  const P = {
    ...provider,
    baseURL: provider.baseURL || provider.base_url,
    apiKey: provider.apiKey || provider.api_key,
    temperature: provider.temperature === null || (provider.protocol !== 'anthropic' && defaultSamplingOnly(provider.model)) ? undefined : provider.temperature ?? 0.7,
  };
  const sys = msgs.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const rest = msgs.filter((m) => m.role !== 'system');
  if (images.length) {
    const last = rest.at(-1);
    if (last?.role !== 'user' || typeof last.content !== 'string') throw new Error('图片必须与当前用户消息一起提交');
    const content = [{ type: 'text', text: last.content || '请理解这张图片并回应。' }];
    for (const url of images) content.push(P.protocol === 'anthropic' ? anthropicImage(url) : { type: 'image_url', image_url: { url } });
    rest[rest.length - 1] = { ...last, content };
  }

  if (P.protocol === 'anthropic') {
    const body = {
      model: P.model,
      max_tokens: 4096,
      temperature: P.temperature,
      system: sys || undefined,
      messages: rest,
      stream: !!onDelta,
    };
    const base = P.baseURL.replace(/\/+$/, '').replace(/\/(?:v1\/)?messages$/, '').replace(/\/v1$/, '');
    const res = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': P.apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    if (!onDelta) {
      const j = await res.json();
      if (j.error) throw new Error(j.error.message || 'Anthropic 请求失败');
      return { text: visibleText(j.content?.map((c) => c.text || '').join('')), usage: j.usage };
    }
    let text = '';
    for await (const j of streamEvents(res)) {
      if (j.type === 'error') throw new Error(j.error?.message || 'Anthropic 流式请求失败');
      if (j.type === 'message_stop') break;
      const delta = j.delta?.text;
      if (delta) { text += delta; onDelta(text); }
    }
    return { text: visibleText(text), usage: null };
  }

  // ---- OpenAI 兼容 ----
  if (P.protocol === 'openai-responses') return responsesChat(P, sys, rest, onDelta, signal);
  const body = {
    model: P.model,
    messages: [...(sys ? [{ role: 'system', content: sys }] : []), ...rest],
    temperature: P.temperature,
    stream: !!onDelta,
  };
  const base = P.baseURL.replace(/\/+$/, '');
  const res = await fetch(base.endsWith('/chat/completions') ? base : `${base}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${P.apiKey}` },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  if (!onDelta) {
    const j = await res.json();
    if (j.error) throw new Error(j.error.message || '模型请求失败');
    return { text: visibleText(j.choices?.[0]?.message?.content), usage: j.usage };
  }
  let text = '';
  for await (const j of streamEvents(res)) {
    if (j.error) throw new Error(j.error.message || '模型流式请求失败');
    const delta = j.choices?.[0]?.delta?.content;
    if (delta) { text += delta; onDelta(text); }
  }
  return { text: visibleText(text), usage: null };
}

export async function testProvider(provider) {
  const t0 = Date.now();
  const { text } = await chat(provider, [
    { role: 'user', content: '请只回复两个字：成功' },
  ]);
  return { ok: true, ms: Date.now() - t0, text: text.slice(0, 50) };
}

/**
 * 直接调用模型生成回复（单轮 + 历史）。
 * @param opts.providerId 指定 Provider；缺省用会话绑定的 p:<id> 或全局 autoReplyProvider
 * @param opts.onDelta   流式回调（累计文本）
 */
export async function autoReply(conv, userText, images = [], { providerId, messageId, internal = false, actorId, signal, onDelta, imageNote } = {}) {
  const providers = store.listProviders().filter((p) => p.enabled);
  if (!providers.length) throw new Error('未配置可用模型');
  const spec = conv?.model || store.getSetting('defaultModel', 'dsh');
  const bound = spec?.startsWith('p:') ? spec.slice(2) : null;
  const pid = providerId || bound || store.getSetting('autoReplyProvider', null);
  if (pid && !providers.some((x) => x.id === pid)) throw new Error('所选直连模型不存在或已停用，请重新选择模型');
  const p = providers.find((x) => x.id === pid) || providers[0];
  const raw = store.getProviderRaw(p.id);
  signal?.throwIfAborted();
  if (!internal && conv.type === 'group' && !store.markDirectInput(conv.id, messageId, actorId)) {
    throw new Error('当前消息已失效，请重试');
  }
  const history = store.history(conv.id, Math.max(1, raw.max_history ?? 20), { messageId, internal });
  if (history.at(-1)?.role !== 'user') {
    if (messageId != null) throw new Error('当前消息已失效，请重试');
    history.push({ role: 'user', content: userText || '请描述这张图片。' });
  }
  if (imageNote && history.at(-1)?.role === 'user') history.at(-1).content += `\n【${imageNote}】`;
  // 提示词库：会话绑定 > 全局默认 > Provider 自带 system_prompt
  const promptId = conv?.promptId || store.getSetting('defaultPrompt', '');
  const prompt = promptId ? store.getPrompt(promptId) : null;
  const sys = prompt?.content || raw.system_prompt || '';
  const msgs = [
    ...(sys ? [{ role: 'system', content: sys }] : []),
    ...history,
  ];
  const { text } = await chat(raw, msgs, { images, onDelta, signal });
  return { text, provider: p, promptId: prompt?.id || '' };
}
