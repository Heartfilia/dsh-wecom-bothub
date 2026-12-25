import { randomUUID } from 'node:crypto';

const protocolAPIs = {
  openai: ['openai-completions', 'openAICompletionsApi'],
  'openai-responses': ['openai-responses', 'openAIResponsesApi'],
  anthropic: ['anthropic-messages', 'anthropicMessagesApi'],
};

/** Private routes use the host's protocol implementation without publishing models to its catalog. */
export class DirectAgentRoutes {
  constructor({ load = (id) => import(id), attachments = () => undefined } = {}) {
    this.load = load;
    this.attachments = attachments;
    this.routes = new Map();
  }

  async create(raw, sessionId) {
    const protocol = protocolAPIs[raw.protocol];
    if (!protocol) throw new Error(`不支持该直连协议：${raw.protocol}`);
    const [{ PiAiAdapter }, apiModule, llm] = await Promise.all([
      this.load('@deepseek-ai/dsh-llm-pi-ai'),
      this.load(`@earendil-works/pi-ai/api/${protocol[0]}.lazy`),
      this.load('@deepseek-ai/dsh-llm'),
    ]);
    const provider = `wecom-direct-${randomUUID()}`;
    let baseUrl = (raw.baseURL || raw.base_url || '').replace(/\/+$/, '').replace(/\/(?:responses|chat\/completions|messages)$/, '');
    if (raw.protocol === 'anthropic') baseUrl = baseUrl.replace(/\/v1$/, '');
    const api = apiModule[protocol[1]]();
    const model = {
      id: raw.model, name: raw.model, provider, api: protocol[0], baseUrl,
      input: ['text', 'image'], reasoning: false,
      contextWindow: 128_000, maxTokens: 16_384,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
    // 直连路由直接构造运行时 profile，必须补齐宿主通常在解析配置时设置的默认值。
    const perImageBytes = 1024 * 1024;
    const profile = {
      provider, displayName: raw.name, streamIdleTimeoutMs: 180_000,
      maxRequestImageBytes: 20 * 1024 * 1024, requestImageBudgetCount: 20,
      maxRequestImages: 50, imageOffloadCountQuantum: 10,
      requestImagePixelBudget: 2048 * 2048,
      maxImageBytes: perImageBytes, requestImageMaxBytes: perImageBytes, // 新旧版适配器分别读取这两个字段
      configuredMaxTokens: new Map(), modelErrors: new Map(),
      piProvider: {
        id: provider, name: raw.name, baseUrl,
        auth: { apiKey: { name: raw.name, resolve: async ({ credential }) => ({ auth: { apiKey: credential?.key }, source: raw.name }) } },
        getModels: () => [model],
        stream: (m, context, options) => api.stream(m, context, options),
        streamSimple: (m, context, options) => api.streamSimple(m, context, options),
      },
    };
    const profiles = new Map([[provider, profile]]);
    const adapter = new PiAiAdapter({ profiles: () => profiles, resolveApiKey: async () => raw.apiKey || raw.api_key || '', resolveAttachments: this.attachments });
    const temperature = raw.temperature === null || /^(?:gpt-[56](?:[.-]|$)|o[134](?:-|$))/i.test(raw.model) ? undefined : raw.temperature ?? 0.7;
    const route = { provider, model: raw.model, sessionId, adapter, temperature, llm };
    this.routes.set(provider, route);
    return { provider, model: raw.model, release: () => this.routes.delete(provider) };
  }

  stream(options, next) {
    const route = this.routes.get(options.provider);
    if (!route || options.sessionId !== route.sessionId || options.model !== route.model) return next();
    const projected = route.llm.projectToolUpdates(options.messages, options.tools, undefined, options.toolHistory);
    return route.adapter.stream({ ...options, ...projected, temperature: route.temperature });
  }

  clear() { this.routes.clear(); }
}
