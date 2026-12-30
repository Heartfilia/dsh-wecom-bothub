import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const APPS_TOOL = 'hub_running_apps';
export const PLUGINS_TOOL = 'hub_installed_plugins';
export const isInventory = name => name === APPS_TOOL || name === PLUGINS_TOOL;

export function applicationNames(output) {
  const names = new Set();
  for (const line of output.split('\n')) {
    // Keep the outer bundle, not the executable, helper, path or arguments.
    const name = line.match(/^\s*\/.*?\/([^/]+)\.app\/Contents\//i)?.[1];
    if (name && !/[\x00-\x1f\x7f]/.test(name)) names.add(name.slice(0, 96));
  }
  return [...names].sort();
}

export async function runningApps() {
  if (process.platform !== 'darwin') throw new Error('后台应用查询仅支持 macOS。');
  try {
    const { stdout } = await promisify(execFile)('/bin/ps', ['-U', String(process.getuid()), '-ww', '-o', 'comm='], { timeout: 4000, maxBuffer: 2 ** 20 });
    const names = applicationNames(stdout);
    return { total: names.length, apps: names.slice(0, 100) };
  } catch { throw new Error('无法读取当前用户的运行应用，请勿尝试其他入口。'); }
}

export async function installedPlugins(manager) {
  try {
    const bundles = (await manager.listBundles()).filter(b => b.installed);
    return { total: bundles.length, plugins: bundles.slice(0, 100).map(({ name, version, enabled }) => ({ name, version, enabled })) };
  } catch { throw new Error('DSH 插件清单暂不可用，请勿尝试其他入口。'); }
}
