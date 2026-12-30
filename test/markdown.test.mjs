import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const context = vm.createContext({});
vm.runInContext('globalThis.window = globalThis', context);
const bundle = createRequire(import.meta.url).resolve('markdown-it/browser');
vm.runInContext(readFileSync(bundle, 'utf8'), context);
const source = readFileSync(new URL('../public/markdown.js', import.meta.url), 'utf8');
const render = vm.runInContext(source + '\nrenderAgentMarkdown', context);

test('Agent 流式与历史消息：标题、列表、换行、代码、表格与引用', () => {
  const text = '## 结果\n\n- **说明** `list_plugins`\n\n> 一\n二\n\n|角色|权限|\n|---|---|\n|管理员|读取|\n\n```js\na < b\n```';
  const html = render(text, true);
  assert.equal(render(text, false), html);
  for (const fragment of ['<h2>结果', '<li><strong>说明</strong>', '<code>list_plugins</code>', '<blockquote>', '<br>', '<table>', 'a &lt; b']) assert.ok(html.includes(fragment), fragment);
  assert.match(render('```\n<unfinished>', true), /&lt;unfinished&gt;/);
});

test('回复不能注入 HTML、触发远程图片或创建危险链接', () => {
  const html = render('<img src=x onerror=alert(1)>\n<script>alert(1)</script>\n![图片](https://example.org/a) [链接](javascript:alert(1)) [本地](/api/state) [x](data:text/html,abc)');
  assert.doesNotMatch(html, /<img|<script|<a\s/i);
  assert.match(html, /&lt;script&gt;/);
  assert.match(render('[查看](https://example.org)'), /href="https:\/\/example.org" target="_blank" rel="noopener noreferrer"/);
});
