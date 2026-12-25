/**
 * 企微多模型客服工作台 - 独立运行入口（HTTP 服务）
 *   node server/index.mjs            # 正常模式（企微长连接 + 直连模型；DSH 引擎需以插件形式运行在 DSH 内）
 *   node server/index.mjs --mock     # 模拟模式（Mock 通道 + Mock Agent，可完整演示流式 / 工具 / 审批）
 */
import http from 'node:http';
import path from 'node:path';
import { store, log } from './store.mjs';
import { channel } from './channel.mjs';
import { setDshEngine, getDshEngine } from './engine.mjs';
import { createRouter, readBody } from './routes.mjs';
import { bootPlatforms } from './platforms/index.mjs';
import { listAccounts } from './wecom-accounts.mjs';
import { connectAccounts } from './channel.mjs';

process.env.WECOM_HUB_STANDALONE = '1';
const PORT = Number(process.env.PORT || 3210);
const router = createRouter({ publicDir: path.join(import.meta.dirname, '..', 'public') });

const json = (res, code, data) => {
  if (res.writableEnded) return;
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
};

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  try {
    const body = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) ? await readBody(req) : {};
    const handled = await router.handle(req, res, url.pathname, body);
    if (!handled) json(res, 404, { error: 'not found' });
  } catch (e) {
    log('error', 'API 异常:', e.message);
    json(res, e.statusCode || 500, { error: e.message });
  }
});

export async function main() {
  if (process.argv.includes('--mock')) {
    const { MockDshEngine } = await import('./mock-dsh.mjs');
    setDshEngine(new MockDshEngine());
  }
  server.listen(PORT, process.env.WECOM_HUB_HOST || '127.0.0.1', () => {
    if (process.argv.includes('--mock')) channel.connectMock();
    else {
      const accounts = listAccounts();
      if (accounts.length) {
        store.assignLegacyAccount(accounts.find((a) => a.legacy)?.id || accounts[0].id);
        connectAccounts(accounts);
      } else log('info', '未配置企业微信，可在 Web 工作台「设置」中填写 Bot ID / Secret，或用 --mock 体验');
      bootPlatforms().catch((e) => log('error', '平台自动连接失败:', e.message));
    }
    log('info', `工作台已启动 http://127.0.0.1:${PORT}`);
  });
  setInterval(() => getDshEngine()?.reapIdle?.(30 * 60_000), 10 * 60_000).unref?.();
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  main().catch((e) => { log('error', '启动失败:', e.message); process.exit(1); });
}
