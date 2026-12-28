/**
 * DSH 兼容性自检。
 *
 * 插件不声明 `engines.dsh`（升级不会被版本号拦下），所以启动时主动探测一次：
 *  - 宿主版本是否在已验证列表里
 *  - 依赖的宿主 API / 服务是否都还在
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

/**
 * @param {object} input
 * @param {string} [input.version]
 * @param {Record<string, boolean>} [input.apis]
 * @param {Record<string, boolean>} [input.services]
 */
export function buildCompatReport({ version = '', apis = {}, services = {} } = {}) {
  const missingApis = Object.entries(apis).filter(([, ok]) => !ok).map(([key]) => key);
  const missingServices = Object.entries(services).filter(([, ok]) => !ok).map(([key]) => key);
  const tested = TESTED_DSH_VERSIONS.includes(version);
  return {
    version: version || '',
    tested,
    missingApis,
    missingServices,
    warning: !tested || missingApis.length > 0 || missingServices.length > 0,
    at: Date.now(),
  };
}

/** 启动时执行一次，失败也不能影响插件加载。 */
export function runCompatCheck(ctx, engine) {
  try {
    const version = detectDshVersion(ctx);
    const apis = engine?.hostApiProbe?.() || {};
    const services = {};
    for (const name of ['agents', 'sessions', 'llm', 'agentDefaultModel', 'approval', 'permissionPresets', 'webServer', 'skills']) {
      try { services[name] = !!ctx?.get?.(name); } catch { services[name] = false; }
    }
    const report = buildCompatReport({ version, apis, services });
    store.setSetting(SETTING, report);
    if (report.warning) {
      const bits = [];
      if (!report.tested) bits.push(`宿主 ${version || '版本未知'} 未在已验证列表（${TESTED_DSH_VERSIONS.join(' / ')}）`);
      if (report.missingApis.length) bits.push(`缺少 API：${report.missingApis.join(', ')}`);
      if (report.missingServices.length) bits.push(`缺少服务：${report.missingServices.join(', ')}`);
      log('warn', `DSH 兼容性提示：${bits.join('；')}。插件仍会继续运行。`);
    } else {
      log('info', `DSH ${version} 兼容性检查通过`);
    }
    return report;
  } catch (error) {
    log('warn', '兼容性自检失败:', error.message);
    return null;
  }
}

export function readCompat() {
  const value = store.getSetting(SETTING, null);
  return value && typeof value === 'object' ? value : null;
}
