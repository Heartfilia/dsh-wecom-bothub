/**
 * DSH 兼容性自检。
 *
 * 插件不声明 `engines.dsh`（升级不会被版本号拦下），所以启动时主动探测一次：
 *  - 版本名单仅作日志参考，告警由实际 API 和服务方法决定。
 * 结果写进 settings 的 `diag:compat`，并随 /api/state 暴露给界面做提示。
 * 只提示，不阻止插件运行。
 */
import fs from 'node:fs';
import path from 'node:path';
import { store, log } from './store.mjs';

/** 已实际验证过的 DSH 版本；新增验证后追加即可。 */
export const TESTED_DSH_VERSIONS = ['0.3.0-rc.5', '0.4.0-rc.1'];

const SETTING = 'diag:compat';

/** 依次尝试运行时服务、Electron 资源目录里的 manifest。 */
export function detectDshVersion(ctx) {
  try {
    const runtime = ctx?.get?.('runtime');
    const version = runtime?.getVersion?.();
    if (typeof version === 'string' && version.trim()) return version.trim();
    if (typeof version?.version === 'string' && version.version.trim()) return version.version.trim();
  } catch { /* 服务不存在或签名不同 */ }
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'app.asar', 'dsh', 'package.json'));
    candidates.push(path.join(process.resourcesPath, 'app', 'dsh', 'package.json'));
  }
  for (const file of candidates) {
    try {
      const version = JSON.parse(fs.readFileSync(file, 'utf8'))?.version;
      if (typeof version === 'string' && version.trim()) return version.trim();
    } catch { /* 读不到就继续尝试 */ }
  }
  return '';
}

// [severity, affected feature, required methods]. No tool calls or model requests.
const servicesToCheck = {
  agents: ['error', 'Agent 会话创建和恢复', ['create', 'resume']],
  sessions: ['error', '会话保存', ['flush']],
  approval: ['error', '工具审批', ['request']],
  permissionPresets: ['error', '工具权限档位', ['set', 'catalog']],
  webServer: ['error', '工作台页面', ['register']],
  llm: ['warning', '模型列表', ['listProviders', 'listModels']],
  agentDefaultModel: ['warning', '跟随 DSH 默认模型', ['currentSelection']],
  skills: ['warning', '技能列表', ['list']],
  attachments: ['warning', '图片消息', ['admitPromptContent']],
  agentPresets: ['warning', 'Agent 预设与工具挂载', ['resolve', 'mount']],
  pluginManager: ['warning', '已安装插件查询', ['listBundles']],
};
const apiChecks = {
  engine: ['error', 'DSH Agent 初始化'],
  SessionId: ['error', '会话标识'], installModelSelection: ['error', 'Agent 模型选择'],
  createUserMessage: ['error', '用户消息构建'],
  defineTool: ['warning', '工作台自定义工具'], sandboxPolicy: ['warning', '只读沙箱配置'],
  userApproval: ['warning', '只读审批策略'], webTools: ['warning', '网页搜索与读取'],
  probe: ['warning', '宿主 API 自检'],
};

export function buildCompatReport({ version = '', apis = {}, services = {} } = {}) {
  const missingApis = Object.entries(apis).filter(([, ok]) => !ok).map(([key]) => key);
  const missingServices = Object.entries(services).filter(([, ok]) => !ok).map(([key]) => key);
  const tested = TESTED_DSH_VERSIONS.includes(version);
  const issues = [...missingApis, ...missingServices].map(key => {
    const [level, feature] = apiChecks[key] || servicesToCheck[key.split('.')[0]] || ['warning', key];
    return { key, level, feature };
  });
  const level = issues.some(item => item.level === 'error') ? 'error' : issues.length ? 'warning' : 'ok';
  return {
    version: version || '',
    tested,
    missingApis,
    missingServices,
    level, issues, warning: level !== 'ok',
    at: Date.now(),
  };
}

/** 仅保存本次挂载的结果，独立运行不读取旧宿主的诊断。 */
let current = null;
export function runCompatCheck(ctx, engine) {
  try {
    const version = detectDshVersion(ctx);
    let apis;
    try { apis = engine?.hostApiProbe?.(); } catch { /* 下面标记检测失败 */ }
    if (!apis || !Object.keys(apis).length) apis = { probe: false };
    const services = {};
    for (const [name, [, , methods]] of Object.entries(servicesToCheck)) {
      try {
        const service = ctx.get(name);
        if (!service) services[name] = false;
        else for (const method of methods) services[`${name}.${method}`] = typeof service[method] === 'function';
      } catch { services[name] = false; }
    }
    const report = buildCompatReport({ version, apis, services });
    const signature = r => JSON.stringify([r.version, r.tested, r.level, r.issues]);
    if (current && signature(current) === signature(report)) return current;
    current = report;
    store.setSetting(SETTING, report);
    const label = `DSH ${version || '版本未知'}${report.tested ? '' : '（未列入实测版本）'}`;
    if (!report.warning) log('info', `${label}：接口自检通过`);
    else log(report.level === 'error' ? 'error' : 'warn', `${label}：${report.issues.map(i => `${i.feature}（${i.key}）`).join('、')} 异常`);
    return report;
  } catch (error) {
    log('warn', '兼容性自检失败:', error.message);
    return current = buildCompatReport({ apis: { probe: false } });
  }
}

export function readCompat() {
  return current;
}
