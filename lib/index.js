/**
 * dsh-wecom-bothub — DSH 插件入口（Host 半）
 *
 * 以 DSH 插件运行时：
 *  - 应答引擎 = DSH Agent：完整工具调用 / 联网搜索 / 流式输出 / 远程审批 / 权限档位 / 每会话模型与提示词
 *  - 工作台（Web UI + REST + SSE）挂在 DSH Web 服务器的 /wecom/ 前缀下
 *  - 企业微信长连接由插件进程自行维护，无需额外桥接
 *
 * 宿主包（@deepseek-ai/dsh-agent 等）声明为 peerDependencies，由 DSH 加载器解析；
 * 这里使用动态 import，以便同一份代码在独立模式（无 DSH）下也能启动。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { store, log } from '../server/store.mjs';
import { channel } from '../server/channel.mjs';
import { DshEngine } from '../server/dsh-engine.mjs';
import { setDshEngine, getDshEngine } from '../server/engine.mjs';
import { createRouter, readBody } from '../server/routes.mjs';
import { bootPlatforms } from '../server/platforms/index.mjs';
import { listAccounts } from '../server/wecom-accounts.mjs';
import { connectAccounts } from '../server/channel.mjs';
import { runCompatCheck } from '../server/compat.mjs';

export const name = 'dsh-wecom-bothub';
export const inject = ['agents', 'sessions', 'approval', 'permissionPresets', 'webServer'];

export function apply(ctx, _config = {}) {
  const here = path.dirname(fileURLToPath(import.meta.url));

  // 先注册路由，成功后才发布引擎：若注册失败（例如同一插件被两个加载入口重复加载，
  // 抛 duplicate prefix route），本作用域直接失败，绝不把全局引擎引用覆盖成
  // 绑定在 inactive 上下文上的实例（历史 bug：企微回复报 cannot get required service "agents"）。
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/wecom',
    handler: async (req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://dsh.local');
        let p = url.pathname.replace(/^\/wecom(?=\/|$)/, '');
        if (!p) p = '/';
        const body = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) ? await readBody(req) : {};
        const handled = await router.handle(req, res, p, body);
        if (!handled && !res.writableEnded) {
          res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'not found' }));
        }
      } catch (e) {
        log('error', '插件 API 异常:', e.message);
        if (!res.writableEnded) {
          res.writeHead(e.statusCode || 500, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: e.message }));
        }
      }
    },
  }));

  const engine = new DshEngine(ctx);
  setDshEngine(engine);
  const checkCompat = async () => {
    await engine.ready;
    if (getDshEngine() === engine) runCompatCheck(ctx, engine);
  };
  const router = createRouter({ publicDir: path.join(here, '..', 'public'), checkCompat });

  const accounts = listAccounts();
  if (accounts.length) {
    store.assignLegacyAccount(accounts.find((a) => a.legacy)?.id || accounts[0].id);
    connectAccounts(accounts);
    log('info', `企业微信机器人：${accounts.length} 个账号`);
  } else log('info', 'dsh-wecom-bothub：尚未配置企业微信，打开工作台 /wecom/ 在「设置」中完成配置');
  bootPlatforms().catch((e) => log('error', '平台自动连接失败:', e.message));

  const timer = setInterval(() => getDshEngine()?.reapIdle?.(30 * 60_000), 10 * 60_000);
  timer.unref?.();
  ctx.on('dispose', () => {
    clearInterval(timer);
    router.dispose();
    // 只拆除本作用域自己的引擎。热重载后若全局引用已被新实例接管，
    // 不清空全局、也不断开新实例正在使用的企微长连接。
    try { engine.dispose(); } catch { /* ignore */ }
    if (getDshEngine() === engine) {
      setDshEngine(null);
      channel.disconnect();
    }
  });

  void checkCompat();
  log('info', 'dsh-wecom-bothub 已加载：点击 DSH 左侧「WeBotHub」进入内嵌工作台');
}
