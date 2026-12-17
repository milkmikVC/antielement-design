# 实现状态（Implementation Status）

> Status: Current
> Last reviewed: 2026-12-17
> Applies to: Factual comparison between documented architecture/plans and the actual repository codebase.

## 目的

对照项目文档中的既定设计与阶段规划，如实记录仓库当前代码实现状态，避免将规划或草案误认为已落地功能。

## 状态定义

- `Matches`：仓库实现与文档描述一致并已验证。
- `Partial`：已落地部分实现，仍有缺口或待验证项。
- `Gap`：存在代码但与当前文档契约冲突或明显落后。
- `Not started`：仓库中尚无对应的代码实现。

## 当前实现对照表

| 领域 | 文档期望 | 当前仓库实际状态 | Match | 下一步 |
| --- | --- | --- | --- | --- |
| **文档治理与架构基线** | 引入 `repo-docs-skills`、区分设计/草案/真值、完成愿景与 ADR-0001~0004 | `.agents/skills/`、`AGENTS.md`、`docs/` 全部目录已建立并通过 `inventory_docs.py` 检查 | Matches | 随 Phase 1 实现持续按规则同步 |
| **Monorepo 工程骨架** | 包含 Electron 桌面端、Local Daemon、共享协议包、字体工坊引擎、最小权限浏览器捕获扩展与多 AI 宿主插件目录 | `pnpm-workspace.yaml`、`tsconfig.base.json`、`packages/shared`、`packages/font-forge`、`packages/icon-forge`、`packages/daemon`、`packages/browser-extension`、`apps/desktop` 与 `plugin/` 均已建立；由根 `package.json` + `CHANGELOG.md` + `scripts/version-manager.mjs` 统一管理版本号（当前 `0.2.0`）与发布日志，同步至各包清单、`@antielement/shared/version` 及桌面端 `What's New` 更新日志弹窗，并通过 `pnpm version:check`、`pnpm build`、`pnpm typecheck`、`pnpm test` | Matches | 随 Phase 1.2–1.4 扩展功能模块 |
| **Local Daemon & Artifact 存储引擎** | 管理 Artifact 目录、WebSocket 热更新、现有页面 1:1 捕获与工作区 Tailwind 静态编译、字体工坊编译、`/*EDITMODE-BEGIN*/` 回写与多宿主进程治理 | 采用 Protocol v4 与 `Project → Artifact` 模型，支持 `kind: 'design' | 'design-system'`、`designSystemVersion: 1 | 2`、`pinned` / `locked` 与项目级 `designSystemLocked` / `workspacePath` / `workspaces`（含自动解析共享 `gitCommonDir` / `gitRepoRoot` 跨 Git worktree 匹配、`GET /api/projects?workspacePath=` 与 worktree 删除后主仓回退）/ `tailwindCssPath` 元数据更新（`PATCH`）、每 Artifact 四层 Lock 存储（`locks.json` + `GET|PUT .../locks` + `locks.updated` 广播）、基于规范化 DOM 与覆写样式表校验的 `423 Locked` 硬拦截（`lockGuard.ts`）、按 Frame 局部更新/追加（`PATCH .../frames/:frameId`）、现有运行页面 1:1 捕获引擎（`capture.ts`：零 Playwright 依赖原生 CDP 捕获、`mockRoutes` + `localStorage` + `cookies` 网络拦截与登录墙检测/未拦截 API 诊断、`cdpUrl` 按浏览器实例串行捕获与精确 Cookie/localStorage 还原、`/capture-client.js` 与 `/capture-picker.js` 回环推送、`/capture-snapshot` 默认 `onConflict: "unique"` + `openInStudio` 广播、命名 `@container ae-artboard` 隔离）、工作区 Tailwind v4/v3 隔离编译与去重引擎（`tailwindCompiler.ts`：桌面显式授权 `trustedWorkspaces`/`deniedWorkspaces` 门禁、子进程路径边界约束、HTML 实体类名解码、严格等价去重防基线样式漂移）、低 Token 大纲检索（`GET .../outline`）与手术式元素局部补丁（`PATCH .../frames/:frameId/elements/:dcId`）、Claude Design `.html`/`.zip`/目录 导入引擎、结构化 `design-system/` 包读写接口、工作区字体注入与二进制字体服务、字体工坊引擎 `@antielement/font-forge`（`POST /fonts/forge/prepare`、`POST /fonts/forge/compile`、`GET /fonts/:fontId/export` ZIP 字体包下载，支持 SIL OFL 开源骨架网格渲染、商业字体 `name` 表版权拦截、青粉线亚像素定位与无辅助线投影回退、3× 超分 Marching Squares + Schneider 贝塞尔矢量化与 `.ttf`/`.woff2` + `LICENSE-OFL-DERIVED.txt` 编译热注入）、`X-Antielement-Mutation-Id` 写回事件去重透传、完整进程与多宿主连接治理（排他启动锁 `daemon.lock`、`daemon-control.json` `0o600` 控制令牌、`POST /api/daemon/shutdown` 优雅排空与 `daemon.replacing` 广播、多宿主 MCP 客户端追踪与双宿主锁写保护 `403` 拦截）、每 Artifact 批注 CRUD、原子写盘、`/*EDITMODE-BEGIN*/` 回写与 WS 广播，并通过 `fontForge.test.ts`、`gitWorkspace.test.ts`、`lockGuard.test.ts`、`tailwindCompiler.test.ts`、`capture.test.ts` 与 `server.test.ts` 集成测试 | Matches | 随桌面与插件迭代保持同步 |
| **项目图标** | 双宿主对话生成、局部迭代、定稿复用、画稿应用与导出 | `packages/icon-forge`、Daemon、6 个 MCP 工具与 `custom-icons` 已接入。历史样本覆盖两套七组、22 枚图标和锁定拒绝。Codex 与 Antigravity 命令行加载本地插件后，各自用内置生图生成三个候选。均验证预览不写入画稿、指定方案只更新两处同名日历、单枚 ZIP 及恢复后 HTML 逐字节一致。另验证 Codex 续改并选用试加粗版、Antigravity 改选已有方案、macOS 本地打包版画布热更新。仅自动更新标有 `data-ae-icon` 的位置。隔离环境模拟升版后，两个插件均自动更新。Antigravity 界面显示新增的 6 个工具和 `/custom-icons`。Codex app-server 用本地模拟模型请求验证了拒绝与单次允许生成模板。 | Matches | 发布前复核 Codex 桌面审批弹窗及 Antigravity 逐次审批模式。 |
| **Electron 独立桌面应用** | 单层全视口 Artifact 画布、隔离 `iframe` 沙箱、Tweaks 调参、打点内联批注、浏览器一键捕获入口、定制字体预览与导出、多 AI 宿主接入 | 已落地定稿 Google Sans 亮色工作台 v2：默认展示无侧栏 Home（`Grid` / 无框线 `List`、`Search` 与筛选排序浮层、极简「关联代码库」子菜单（支持多代码库关联、自动识别同仓 Git worktree 与显式二次确认的 Tailwind 编译授权/撤销）、`Design System` 微标签、Artifact 菜单 `Lock/Unlock` 与锁定图标徽章、`.html`/`.zip` 导入弹窗与拖放、`BrowserCaptureDialog` 浏览器捕获弹窗——提供可拖拽一键书签、DevTools Console 命令与随安装包内置的开源 MV3 扩展一键打开目录、主进程磁盘缓存静态缩略图 `~/.antielement-design/cache/thumbnails/` + LRU）、画布页（`< Artifacts` 返回、中置工具胶囊 + `Browse / Hand / Comment` + 缩放菜单、右上锁状态切换与评论开关、Frame 顶栏锁按钮、元素悬浮工具栏/属性面板/右键菜单 Lock-Unlock、锁定元素禁选子孙保留自身可选、批注抽屉 `NotesDrawer` 一键复制结构化批注 Prompt 给 Codex / Antigravity、实时活动胶囊按宿主显示 `Antigravity` / `Codex` 徽标、rAF 合帧平移缩放、防抖样式覆盖写回与 `mutationId` 自身保存去重、`FontPicker` 实时可搜索字体选择器与 12 款中英精选预置字体，可查看定制字体覆盖的字符、预览真实字形，并通过原生保存对话框导出包含 TTF、WOFF2 与许可文件的 ZIP）、`Design System` 专属左侧导航栏与独立全窗 `Fill / Fit` 播放视图；已落地单实例锁、版本/协议自动平滑接管、主进程 `daemon.json` 监听与 WebSocket 自动故障转移；已升级双宿主平级接入中心 `AiHostsSetupDialog`（**Antigravity** 与 **ChatGPT (Codex)** 双 Tab 平级切换与诊断自愈）；已接入 macOS/Windows 更新器与 `electron-builder` 双端打包（含浏览器扩展、`font-forge/resvg.wasm` 和 SIL OFL 字体资源）与单测 | Matches | 基于真实项目使用持续微调交互与细节 |
| **AI Host Plugins（Antigravity + Codex，共享 MCP + 核心 Skills）** | 同一份插件源码产出 AGY Plugin（含 `aux_pane`）与 Codex Plugin（`.codex-plugin/plugin.json` + `.mcp.json` + `skills/`） | 已升级至宿主中立的单层 Artifact + 结构化 Design System v2 + 四层 Lock 治理 + 现有 UI 1:1 实时捕获与手术式局部改造模型：支持 `--client <antigravity\|codex>` 与 `ANTIELEMENT_CLIENT` 身份上报的共享 `studio` MCP Server（36 个模型工具，含 `update_project`、`capture_live_page`、`inspect_artifact_outline`、`patch_artifact_element`、`prepare_font_grid`、`compile_font_from_grid` + 2 个 App 专用工具 + `ui://antielement/studio-pane.html`）、配套 `plugin/bin/studio-cli.mjs` CLI 降级工具、7 个核心 Skills（兼容 `/design-comments`、`$design-comments` 与 `@Antielement Design`，含 4 种捕获模式、Tailwind 局部改造和 `custom-font` 定制字体与 `custom-icons` 图标工作流），并由桌面端同步生成标准 Codex Plugin 包与本地 Marketplace。启动时若已知安装目录，进程探测只匹配这些目录，避免把其他安装误报为已连接。通过 `plugin/mcp-server/src/server.test.ts`、`apps/desktop/src/main/codexPlugin.test.ts` 与实机验证 | Matches | 实机对话联调体验打磨 |

## 维护规则

仅在完成实质性里程碑检查点时更新本表，严格基于当前仓库中真实存在且验证过的文件与测试结果填写。
