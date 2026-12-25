# 参与贡献

## 开发环境

- Node.js ≥ 22.13（`node:sqlite`）
- macOS（`start.sh` / `stop.sh` 使用 `lsof`、`open`；其他平台需自行调整）
- DSH Desktop 仅在做插件联调时需要

```bash
npm ci
npm run mock     # 模拟模式，http://127.0.0.1:3210/
npm run check    # 语法检查
npm test         # node:test 单元测试
```

代码没有构建步骤，改完直接跑。测试会把 `DATA_DIR` 指到临时目录，不会碰到你的 `data/`。

## 提交约定

- 一个 PR 只做一件事；行为变化请同时更新 `CHANGELOG.md` 与 README 的相关小节。
- 涉及安全边界（`server/safety.mjs`、`server/network-permissions.mjs`、审批与权限）的改动，请补充对应测试。
- 不要提交 `data/`、`optional/`、`node_modules/` 或任何真实 Bot Secret / API Key；日志贴进 issue 前先脱敏。
- 新增依赖请说明用途，并确认许可证与 MIT 兼容。

## 代码风格

仓库使用纯 ESM、2 空格缩进、单引号，无分号省略习惯（跟随现有文件）。目前没有格式化工具强制约束，提交前保持与相邻代码一致即可。
