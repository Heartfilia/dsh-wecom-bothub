import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const plugin = 'dsh-wecom-bothub';
const root = fs.realpathSync(import.meta.dirname);

function install() {
  if (process.argv.length > 3) throw new Error('用法：node install-dsh.mjs [DSH profile 目录]');
  const target = process.argv[2] || process.env.DSH_PROFILE || '';
  if (!target && process.platform !== 'darwin') {
    throw new Error('非 macOS 环境请显式指定 profile 目录：node install-dsh.mjs "/path/to/profile"');
  }
  const profile = path.resolve(target
    || path.join(os.homedir(), 'Library/Application Support/dsh-desktop/harness/profiles/web'));
  const file = path.join(profile, 'package.json');
  if (!fs.existsSync(file)) throw new Error('未找到 DSH profile，请先启动一次 DSH Desktop，完全退出后再安装。也可指定 profile 目录。');
  const info = fs.lstatSync(file);
  if (!info.isFile()) throw new Error('profile 的 package.json 不是普通文件。');
  const original = fs.readFileSync(file, 'utf8');
  const manifest = JSON.parse(original);
  if (!manifest.dsh?.profile || typeof manifest.dsh.profile !== 'object' || Array.isArray(manifest.dsh.profile)) throw new Error('未识别到 DSH profile。');
  const bundles = manifest.dsh.profile.bundles ??= [];
  const deps = manifest.dependencies ??= {};
  if (!Array.isArray(bundles) || typeof deps !== 'object' || Array.isArray(deps)) throw new Error('不支持该 profile 的配置格式。');
  for (const item of ['lib/index.js','lib/client.js','cordis.patch.yml','public/index.html','node_modules/@wecom/aibot-node-sdk/package.json','node_modules/shell-quote/package.json']) {
    if (!fs.existsSync(path.join(root,item))) throw new Error(`缺少 ${item}，请检查是否已完整解压。`);
  }
  const modules = path.join(profile, 'node_modules');
  const link = path.join(modules, plugin);
  const existing = fs.lstatSync(link, {throwIfNoEntry:false});
  const dep = 'link:' + root;
  if ((existing && (!existing.isSymbolicLink() || path.resolve(modules,fs.readlinkSync(link)) !== root)) ||
      (Object.hasOwn(deps,plugin) && deps[plugin] !== dep)) throw new Error('已存在其他安装位置的同名插件，未覆盖。');
  const needsManifest = !bundles.includes(plugin) || deps[plugin] !== dep;
  if (!existing) fs.mkdirSync(modules, {recursive:true});
  if (needsManifest) {
    if (!bundles.includes(plugin)) bundles.push(plugin);
    deps[plugin] = dep;
    const backup = `${file}.${plugin}.${Date.now()}.bak`;
    const temp = `${backup}.tmp`;
    fs.writeFileSync(backup,original,{flag:'wx',mode:0o600});
    console.log('安装前的配置备份：',backup);
    let linked = false;
    try {
      fs.writeFileSync(temp,JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:info.mode & 0o777});
      if (!existing) { fs.symlinkSync(root,link,'dir'); linked = true; }
      if (fs.readFileSync(file,'utf8') !== original) throw new Error('DSH 配置已变动，请退出 DSH 后重试。');
      fs.renameSync(temp,file);
    } catch (error) {
      if (linked) fs.unlinkSync(link);
      fs.rmSync(temp,{force:true});
      throw error;
    }
  } else if (!existing) fs.symlinkSync(root,link,'dir');
  console.log('插件已就绪。请保留当前目录，重新打开 DSH Desktop，进入「WeBotHub」。');
}

try { install(); } catch (e) { console.error('安装未完成：'+e.message); process.exitCode = 1; }
