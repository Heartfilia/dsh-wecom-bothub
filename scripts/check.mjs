/**
 * 语法检查：对仓库内的 JS / ESM 逐个执行 `node --check`。
 * 不加载模块，因此不会建库、不会读取 data/。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const files = [];

for (const dir of ['lib', 'server', 'public', 'scripts', 'test']) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) continue;
  for (const name of fs.readdirSync(abs).sort()) {
    if (/\.(?:mjs|js)$/.test(name)) files.push(path.join(dir, name));
  }
}
files.push('install-dsh.mjs');

for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', path.join(root, file)], { stdio: 'pipe' });
  } catch (error) {
    process.stderr.write(`语法检查失败：${file}\n${error.stderr?.toString() || error.message}\n`);
    process.exit(1);
  }
}

console.log(`语法检查通过：${files.length} 个文件`);
