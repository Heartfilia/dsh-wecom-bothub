/**
 * Mock DSH 引擎：不依赖 DSH，模拟「工具调用进度 + 流式输出 + 审批询问」的完整行为，
 * 用于独立模式（--mock）下验证 Web 界面、聊天命令与远程审批流程。
 */
import { randomUUID } from 'node:crypto';
import { store, log, bus } from './store.mjs';
import { evaluateRules } from './dsh-engine.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODELS = [
  { provider: 'mock', providerName: 'Mock Provider', model: 'mock-agent', name: 'Mock Agent（模拟）', description: '带工具调用与审批的模拟 Agent' },
  { provider: 'mock', providerName: 'Mock Provider', model: 'mock-fast', name: 'Mock Fast（模拟）', description: '仅文本回复的模拟模型' },
];
const PRESETS = [
  { value: 'readonly', name: '只读', description: '仅允许读取；写入与命令执行一律拒绝' },
  { value: 'default', name: '默认（询问）', description: '危险操作需要审批，其余放行' },
  { value: 'full', name: '完全访问', description: '不再询问，所有操作直接执行' },
];

export class MockDshEngine {
  constructor() {
    this.sessions = new Map();
    this.approvals = new Map();
    this.onApprovalAsked = null;
    log('info', 'Mock DSH 引擎已就绪（模拟工具调用 / 流式 / 审批）');
  }
  get available() { return true; }
  status() { return { available: true, sessions: this.sessions.size, pendingApprovals: this.approvals.size, mock: true }; }
  defaultSelection() { return { provider: 'mock', model: 'mock-agent' }; }
  async listModels() { return MODELS; }
  modelLabel(spec) { return !spec || spec === 'dsh' ? 'Mock Agent（模拟）' : spec.replace(/^dsh:/, '').replace('/', ' · '); }
  permissionCatalog() { return { options: PRESETS, defaultPreset: 'default' }; }
  currentPermission(convId) { return this.sessions.get(convId)?.permission || null; }
  applyPermission(conv, preset) { if (this.sessions.has(conv.id)) this.sessions.get(conv.id).permission = preset; }

  async reply(conv, text, { images = [], onDelta, onStatus } = {}) {
    let s = this.sessions.get(conv.id);
    if (!s) { s = { permission: conv.permission || store.getSetting('defaultPermission', 'default'), turns: 0 }; this.sessions.set(conv.id, s); bus.emit('status'); }
    s.turns += 1;
    const fast = (conv.model || '').includes('mock-fast');
    const notice = images.length ? `（收到 ${images.length} 张图片）` : '';
    if (!fast) {
      onStatus?.({ kind: 'tool', name: 'web_search', args: `搜索: ${text.slice(0, 30)}` });
      await sleep(500);
      onStatus?.({ kind: 'tool-done', name: 'web_search' });
    }
    if (/审批|approval|deploy|删除/i.test(text)) {
      const outcome = await this.askApproval(conv, { toolName: 'bash', args: `deploy --prod ${text.slice(0, 20)}`, reason: '该操作会影响生产环境' }, onStatus);
      if (outcome !== 'allowed-once') {
        const rejected = `⛔ 操作未被批准（${outcome}），我已停止执行。需要我换一种方式吗？`;
        onDelta?.(rejected);
        return { text: rejected, tools: [{ name: 'bash', args: 'deploy', ok: false }] };
      }
    }
    const answer = `这是 Mock Agent 的第 ${s.turns} 轮回复${notice}。\n\n你说的是：「${text}」。\n\n我已为你查阅资料，结论如下：\n1. 流式输出正常工作 ✅\n2. 工具调用进度已展示 ✅\n3. 当前会话模型：${this.modelLabel(conv.model)}`;
    let acc = '';
    for (const piece of answer.match(/[\s\S]{1,4}/g) || []) { acc += piece; onDelta?.(acc); await sleep(25); }
    return { text: answer, tools: fast ? [] : [{ name: 'web_search', args: text.slice(0, 30), ok: true }] };
  }

  async askApproval(conv, { toolName, args, reason }, onStatus) {
    const rules = store.getRules();
    const decision = evaluateRules(rules, { toolName, args });
    const id = `ap_${randomUUID()}`;
    const approval = store.createApproval({ id, convId: conv.id, sessionId: `mock-${conv.id}`, toolName, reason, args });
    onStatus?.({ kind: 'approval', approval });
    if (decision !== 'ask') {
      const outcome = decision === 'allow' ? 'allowed-once' : 'rejected';
      store.decideApproval(id, outcome, `rule:${rules.mode}`);
      onStatus?.({ kind: 'approval', approval: store.getApproval(id), outcome });
      return outcome;
    }
    try { await this.onApprovalAsked?.(approval); } catch { /* ignore */ }
    const outcome = await new Promise((resolve) => {
      const finish = (o, by) => { clearTimeout(timer); this.approvals.delete(id); store.decideApproval(id, o, by); resolve(o); };
      const timer = setTimeout(() => finish('rejected', 'timeout'), Math.max(10, Number(rules.timeoutSec) || 300) * 1000);
      this.approvals.set(id, { resolve: finish });
    });
    onStatus?.({ kind: 'approval', approval: store.getApproval(id), outcome });
    return outcome;
  }

  decide(approvalId, outcome, by = 'web') {
    const p = this.approvals.get(approvalId);
    if (!p) return false;
    p.resolve(outcome === 'allowed-once' ? 'allowed-once' : 'rejected', by);
    return true;
  }

  async reset(convId) {
    const s = this.sessions.get(convId);
    if (!s) return false;
    this.sessions.delete(convId);
    for (const [id, p] of this.approvals) p.resolve('cancelled', 'reset');
    bus.emit('status');
    return true;
  }
  async applyConversationSettings(conv) { await this.reset(conv.id); }
  dispose() { this.sessions.clear(); }
}
