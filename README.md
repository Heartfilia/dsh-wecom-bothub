# WeBotHub

把企业微信智能机器人接到 [DSH](https://deepseek.com) 上：企微里发消息，本机 DSH Agent 带着工具、流式输出、远程审批和独立权限档位来回复；同时提供一个 Web 工作台，用来查看会话、处理审批、管理模型与提示词，或直接人工回复。

既是 DSH 插件，也能独立运行（直连 OpenAI / Anthropic 兼容接口），不依赖云端中转。

> 这是一个偏个人自用的项目，主要在 macOS + DSH Desktop 上验证。Issue / PR 欢迎，但不承诺响应时间。

## 能力

- **多平台接入**：企业微信（扫码或手动）、飞书、钉钉（自建应用凭据）；微信先占位，见下方平台说明。
- **统一收件箱**：不同平台的会话都落在同一个窗口，用平台色点区分来源，可按平台一眼认出。
- **跟随 DSH 主题**：DSH 切换浅色/夜间模式时，工作台配色实时跟随；独立打开时跟随系统。
- **扫码接入（企业微信）**：在工作台点「扫码接入」，用企业微信 App 扫码确认即可创建机器人，Bot ID / Secret 自动下发并连接。
- **企微长连接收发**：单聊 / 群聊，文本、图片、混合消息；断线重连与消息去重。
- **Agent 自动回复**：同群成员共用一条 DSH 后台会话，按轮串行、按真实发言人校验工具权限。不同群、私聊及内部问答仍分开。新群首次对话和权限变化后发送匿名权限表，平时只标记本轮发言代号；上下文压缩后会补发。昵称和个人备注不发给模型，只使用群共享记忆。群内历史和工具结果可能被后续回答引用，请勿在群中处理敏感信息。
- **会话恢复**：空闲回收或重启后恢复原 DSH 会话，不自动合并旧版个人上下文。恢复失败、工作目录不一致时不会静默另开。只有「会话设置 → 重置上下文」会解除绑定并保留聊天记录；企微 `/reset`、`/clear`、`/new` 仅提示操作入口。独立直连模式按模型历史条数限制共享已准入的对话，不具备 DSH 工具能力。
- **远程审批**：敏感工具调用会推送到企微，由白名单使用者在聊天里回复「批准 / 拒绝」完成。
- **权限档位**：默认只读；可在会话或全局切换 `read-only` / `workspace-write`，更宽的权限不在可选范围内。
- **角色**：在「角色」页建多个角色（就是命名好的预设提示词），对话顶部下拉即可切换，每个会话独立绑定；选「默认」则不套用角色。
- **每会话独立配置**：模型、角色/提示词、权限、配图频率、技能绑定都可以按会话设置。
- **命令规则**：`allow` / `ask` / `deny` 三档规则，外加不可覆盖的硬拒绝清单（结束进程、截图、录屏、GUI 自动化、关机）。
- **技能开关**：技能管理里能读取当前 DSH 已安装的技能并逐个启用/停用；停用的技能在企微会话里调用会被拒绝。
- **Web 工作台**：会话与消息、审批记录、提示词库、模型管理、技能、人工回复（文本 + 图片 + 表情）。
- **可选表情技能**：接入本地表情图库后，Agent 可按语境配图（图库不随仓库分发）。

## 运行方式

| 方式 | 入口 | 适合场景 |
| --- | --- | --- |
| DSH 插件 | DSH 左侧「WeBotHub」 | 日常使用，Agent 能力完整 |
| 独立运行 | `npm start` → `http://127.0.0.1:3210/` | 只想直连模型、不装 DSH |
| 模拟模式 | `npm run mock` | 无企微凭据时体验完整交互 |

## 环境要求

- **Node.js ≥ 22.13**：数据层使用 `node:sqlite`，低版本会在启动时报错。仓库带 `.nvmrc`，`nvm use` 即可。
- **DSH Desktop**：插件模式必需。插件不锁定 DSH 版本，升级不会被版本号拒绝；已验证的版本与自检机制见 [DSH 兼容性](#dsh-兼容性)。
- **macOS**：`start.sh` / `stop.sh` 依赖 `lsof`、`open`、`nvm`；其他平台可以只用 `npm start`，但未做验证。
- 依赖只有两个运行时包：`@wecom/aibot-node-sdk`、`shell-quote`（均为 npm 公开包，MIT）。

## DSH 兼容性

插件的 `package.json` **不声明 `engines.dsh`**，`@deepseek-ai/dsh-*` 的 peer 范围也只保留下限（`>=0.1.7`）。所以 DSH 升级时不会被版本闸拒绝，不会出现「此插件与当前 DSH 版本不兼容」。

代价是兼容性不再由版本号保证，改由**启动自检 + 实际验证**兜底。

### 已验证版本

| DSH 版本 | 验证内容 |
| --- | --- |
| `0.3.0-rc.5` | 加载、企微长连接收发、Agent 回复、审批、Web 工作台 |
| `0.4.0-rc.1` | 加载、多平台收发、统一收件箱、角色、主题跟随、兼容性自检 |

新版本验证通过后，把它加进 [`server/compat.mjs`](server/compat.mjs) 的 `TESTED_DSH_VERSIONS` 数组即可，自检会据此判断。

### 启动自检

插件加载时（失败也不影响启动）会：

1. 读取宿主版本（运行时服务 `getVersion()`，拿不到则读安装目录里的 `dsh/package.json`）
2. 核对依赖的宿主 API：`defineTool`、`sandboxPolicy`、`userApproval`、`webTools`
3. 核对依赖的服务：`agents`、`sessions`、`llm`、`agentDefaultModel`、`approval`、`permissionPresets`、`webServer`、`skills`

结果写入设置 `diag:compat`，并随 `/api/state` 暴露。**版本不在已验证列表，或缺了 API / 服务时，设置页顶部会出现黄色提示条，列出缺失项，但插件照常运行。**

```json
{ "version": "0.4.0-rc.1", "tested": true, "missingApis": [], "missingServices": [], "warning": false }
```

### 升级 DSH 后建议做一次快速验证

1. 插件管理器里该插件是否 `applied`（没被标记失败）
2. 左侧「WeBotHub」入口是否还在
3. 发一条消息，确认能正常回复
4. 若异常：看设置页的提示条、`data/hub.db` 里的 `diag:lastError`，或「运行日志」

### 自检的边界

自检只能发现「东西不见了」（服务缺失、API 导出消失），发现不了「东西还在但语义变了」——比如某个事件名没变、回调参数含义却改了。这类问题只能靠上面的实际验证暴露。

## 快速开始（作为 DSH 插件）

1. 先正常启动一次 DSH Desktop 完成初始化，然后 **Command + Q 完全退出**。
2. 取得代码并安装依赖：

   ```bash
   git clone https://github.com/Heartfilia/dsh-wecom-bothub.git dsh-wecom-bothub
   cd dsh-wecom-bothub
   npm ci
   ```

3. 注册到 DSH profile：

   ```bash
   node install-dsh.mjs
   # 非默认 profile：node install-dsh.mjs "/path/to/profile"
   # 或用环境变量：DSH_PROFILE="/path/to/profile" node install-dsh.mjs
   ```

   默认 profile 是 `~/Library/Application Support/dsh-desktop/harness/profiles/web`。脚本会先备份 `package.json`，重复执行不会重复添加；遇到其他位置的同名插件会停下来，不覆盖。

4. 重新打开 DSH Desktop，左侧应出现「WeBotHub」。
5. 在「连接与设置」里选平台授权：企业微信可直接点 **扫码接入**（也可手填 Bot ID / Secret），飞书填 App ID / App Secret，钉钉填 Client ID / Client Secret。填好后点「保存并连接」，状态会实时显示。建议先配好模型和权限，再连机器人。

> 安装脚本会把插件目录**链接**进 profile。装完不要移动或删除这个目录，否则链接会断。

### 先说明：为什么推荐上面的脚本

`install-dsh.mjs` 直接改 profile 的 `package.json` 并为当前目录建符号链接，适合「本地目录 + 源码」这种用法。DSH 的「插件」页面更适合按包名安装；等这个仓库发布到 npm（需要去掉 `private` 并补 `publishConfig`）之后，那条路才顺。两种方式**不要同时用**——同一个插件被两个入口加载会触发重复路由。

## 快速开始（独立运行）

```bash
npm run mock     # 模拟通道 + 模拟 Agent，无需企微凭据，打开 http://127.0.0.1:3210/
npm start        # 直连模型：先在「模型」里添加 OpenAI / Anthropic 兼容接口
```

`start.sh` 是 macOS 上的包装脚本：检查端口、必要时 `nvm use 22`、后台启动并写 pid 文件；`stop.sh` 负责停止。可用 `PORT`、`DATA_DIR` 覆盖默认值。

请勿让插件和独立实例同时使用同一个数据库。

## 配置

工作台「连接与设置」里可以调整：

- **平台授权**：三个平台各自一张卡片，支持扫码接入或手动填凭据，可单独连接与断开；企业微信可以添加多个机器人，扫码是「新增」而不是覆盖。
- **平台行为**：机器人名称、自动回复开关、审批授权使用者都按平台单独设置；「审批与权限」里的授权名单也按平台分开维护；没单独设的跟随「运行设置」里的默认值。
- **企业微信**：额外支持重连与「模拟模式」。
- **模型**：DSH 模型或自建直连模型（Base URL + API Key + 模型 ID），可测连通性。
- **审批与权限**：默认权限档位、审批超时、授权使用者（白名单）、命令规则。
- **提示词**：内置三套种子提示词，可新增；支持全局默认与会话覆盖。
- **技能**：启用后按会话绑定；无图库时不影响聊天与模型功能。

## 前端兼容范围

工作台的前端**只保证 DSH 内置的 Chromium**（Electron，Chromium 120+）。不再兼容 Safari、Firefox 与旧版浏览器：代码里不再保留旧引擎的兜底分支，可以使用现代 CSS 与 JS 特性。

独立运行时（`npm run mock`）建议同样用 Chrome / Edge 打开；用 Safari 打开可能出现光标、动效等细节差异，但数据与功能不受影响。

## 支持的平台

| 平台 | 接入方式 | 消息类型 | 备注 |
| --- | --- | --- | --- |
| 企业微信 | 扫码接入 / 手动填 Bot ID + Secret；**可接入多个机器人** | 文本、图片；流式回复；审批 | 官方长连接 |
| 飞书 | 扫码创建应用 / 自建应用 App ID + App Secret | 文本（暂不支持图片） | 官方 `registerApp` 扫码 + SDK 长连接 |
| 钉钉 | 扫码创建应用 / 自建应用 Client ID + Client Secret | 文本（暂不支持图片） | 官方设备注册 + 流式 SDK |
| 微信 | — | — | 个人微信需要 ilink 协议，暂未接入 |

**已知限制**：飞书 / 钉钉目前只处理文本消息，入站图片会提示忽略；审批提醒仍然只推到企业微信，其他平台触发审批时会按超时自动拒绝（不会放行）。三个平台都支持扫码创建，失败时也可以手动填凭据。

## 安全模型

这个机器人**能按权限档位调用文件与命令工具**，所以边界值得先看清楚：

- **入站默认拒绝**：外部 IM 消息（企业微信 / 飞书 / 钉钉，含单聊）必须先通过身份门控才会驱动 Agent。白名单为空时**默认拒绝所有外部发送者**，只有机主显式配置白名单、或把「对话准入」切到「所有人」才放行；拿不到发送者 ID 时一律拒绝。被拒绝的消息仍会记录，但不触发模型、不执行工具。
- **默认能力**：「审批与权限 → 默认能力」按类别设置新会话的默认权限（读取文件、写入文件、执行命令、联网、技能）。新群/新私聊默认使用它；在某个群或某个私聊里单独设置后，**以会话设置为准**，可以更严也可以单独放宽。「控制电脑」是内置硬限制，始终关闭。
- **每群角色与权限**：群成员可在「群成员与记忆」里标记为成员 / 管理员 / 拥有者（拥有者每群唯一）。群聊的「会话设置 → 本群权限」可以分别控制成员和管理员能用哪类工具；拥有者除主机清单外的可配置能力始终开启，审批决策权归拥有者与管理员（全局白名单仍可兜底）。
- **单聊权限**：每个私聊的「会话设置 → 本会话权限」默认跟随默认能力；自定义后可以单独开启或关闭能力。
- **只读清单**：「查看后台运行应用」（`hub_running_apps`，macOS 当前用户的运行应用名称）与「查看 DSH 插件列表」（`hub_installed_plugins`，已安装插件包名、版本、启用状态）默认关闭，群拥有者也需授权。两项独立授权，不需要开启执行命令，仍遵守显式拒绝和询问规则。群内结果全群可见。机器人不能直接调用 `plugin_manager`。
- **默认只读**：新会话落在 `read-only`；需要写入时走审批，而审批只认白名单账号。
- **硬拒绝不可覆盖**：结束进程、截图、录屏、GUI 自动化、关机等规则写死在代码里，旧配置覆盖不掉。
- **工作区边界**：文件工具与 shell 参数都会做路径检查，包含符号链接逃逸与下载落盘路径。
- **本地 API 令牌**：所有 `/api` 请求需要 `data/.api-token` 对应的令牌，页面通过同源 `/hub-auth.js` 注入；`EventSource` 无法自定义请求头，因此 SSE 与部分资源 URL 会带 `?token=`，会出现在浏览器历史里。默认只监听 `127.0.0.1`，不要暴露到公网。
- **凭据明文落盘**：企微 Secret 与模型 API Key 存在 `data/hub.db`，文件权限已收窄到 `600`，但**没有加密**。

更多细节和漏洞上报方式见 [SECURITY.md](SECURITY.md)。自己用之前请先评估：把审批权交给谁，等价于把多大的操作权交出去。

## 数据与隐私

- 首次运行会在插件目录下创建 `data/`：`hub.db`（会话、消息、审批、模型凭据、设置）和 `.api-token`。
- 用 `DATA_DIR` 可以把数据挪到别处，例如 `DATA_DIR=~/wecom-data npm start`。
- `data/` 已被 `.gitignore` 忽略。**不要提交、打包或分享它**；要给别人用就发干净的源码目录。
- 表情图库放在 `optional/dafeiyu-stickers/`（需要 `src/search.mjs`、`data/index.json`、`data/tags.json`、`data/images/`），不随仓库分发，图片授权由使用者自行确认。

## 开发

```bash
npm ci
npm run check    # 对全部 JS/ESM 做 node --check
npm test         # node:test 单元测试（DATA_DIR 指向临时目录）
npm run mock     # 起一个可点的本地实例
```

没有构建步骤：`public/` 直接由服务端托管，`lib/` 是 DSH 插件入口。调试插件时改完文件，在插件管理器里对 `dsh-wecom-bothub` 重新启用一次即可触发重载。

### 目录结构

```
dsh-wecom-bothub/
├─ lib/
│  ├─ index.js          DSH Host 入口：注册 /wecom 路由、启动引擎与企微通道
│  └─ client.js         DSH Client 入口：左侧导航 + 内嵌工作台
├─ server/
│  ├─ index.mjs         独立运行入口
│  ├─ routes.mjs        REST + SSE + 静态页面
│  ├─ channel.mjs       企微长连接、命令解析、消息投递
│  ├─ dsh-engine.mjs    每会话常驻 DSH Agent、审批桥接、工具与权限
│  ├─ engine.mjs        引擎调度（DSH / 直连模型）
│  ├─ providers.mjs     直连模型协议适配
│  ├─ store.mjs         SQLite 数据层与迁移
│  ├─ safety.mjs        权限、硬拒绝、工作区边界
│  └─ …                 技能、表情、剪贴板图片等
├─ public/              Web 工作台（原生 JS，无构建）
├─ locale/              插件显示文案（zh / en）
├─ test/                node:test 用例
├─ install-dsh.mjs      注册到 DSH profile
├─ cordis.patch.yml     bundle 补丁
└─ start.sh / stop.sh   macOS 包装脚本
```

## 常见问题

**左侧没有「WeBotHub」**
先确认 DSH 完全退出后重新打开；再检查目标 profile 的 `package.json` 里 `dsh.profile.bundles` 与 `dependencies` 是否都有 `dsh-wecom-bothub`，以及 `node_modules/dsh-wecom-bothub` 链接是否还在（移动过目录就会断）。

**连接失败 / 认证失败**
核对 Bot ID 与 Secret，确认企微后台已为机器人开启长连接模式。网络中断重连耗尽后，插件会等待 1 小时再试，也可以手动点「重连」。

**从 1.4.x 升级后插件不见了**
1.5.0 起包名与 bundle 名改为 `dsh-wecom-bothub`。旧 profile 里 `wecom-bot-hub` 的依赖和 bundle 条目需要删掉，再按新名字安装一遍；`data/` 是运行数据，迁移时保留。

**端口 3210 被占用**
`PORT=3211 npm start`；`start.sh` 会先检测端口并给出提示。

**启动时有 SQLite 实验特性警告**
`node:sqlite` 目前仍是实验特性，Node 会打印一条 `ExperimentalWarning`，不影响使用。

**飞书 / 钉钉连不上**
确认应用已开启机器人能力并发过消息；飞书用「自建应用」的 App ID / App Secret，钉钉用机器人应用的 Client ID / Client Secret。错误信息会显示在卡片的状态标签上。

**微信为什么没有**
个人微信没有官方机器人接口，`dsh-im` 走的是逆向的 ilink 协议。我们暂不接入，避免协议变更带来的维护与合规风险；需要微信侧能力可以先用企业微信或企业微信客服。

**表情发不出来**
`optional/` 里没有图库，或技能未在「技能」中启用。没有图库时聊天与模型功能不受影响。

**能商用吗**
代码是 MIT。但企微机器人、模型接口、表情图库各有各的条款，请自行确认。

## 参与贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)。安全相关问题请走私密渠道，见 [SECURITY.md](SECURITY.md)。

## 许可证

[MIT](LICENSE)

---

### English

WeCom bot hub bridges a WeCom (Enterprise WeChat) smart bot to DSH. The bot keeps a long connection, forwards messages to a persistent DSH agent per conversation, and streams replies back with tool calls, approvals and permission presets. A built-in web console handles conversations, approvals, models, prompts and manual replies. It runs either as a DSH bundle or standalone against any OpenAI/Anthropic-compatible endpoint. Requires Node.js 22.13+ and macOS for the shell wrappers. Licensed under MIT.
