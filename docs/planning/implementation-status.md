# 实现状态（Implementation Status）

> Status: Current
> Last reviewed: 2026-12-14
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
| **Monorepo 工程骨架** | 包含 Electron 桌面端、Local Daemon、共享协议包与 AGY 插件目录 | `pnpm-workspace.yaml`、`tsconfig.base.json`、`packages/shared`、`packages/daemon`、`apps/desktop` 与 `plugin/` 均已建立；由根 `package.json` + `CHANGELOG.md` + `scripts/version-manager.mjs` 统一管理版本号（当前 `0.1.6`）与发布日志，同步至各包清单、`@antielement/shared/version` 及桌面端 `What's New` 更新日志弹窗，并通过 `pnpm version:check`、`pnpm build`、`pnpm typecheck`、`pnpm test` | Matches | 随 Phase 1.2–1.4 扩展功能模块 |
| **Local Daemon & Artifact 存储引擎** | 管理 Artifact 目录、WebSocket 热更新与 `/*EDITMODE-BEGIN*/` 回写 | 已重构为 `Project → Artifact` 模型，支持 `kind: 'design' | 'design-system'`、`designSystemVersion: 1 | 2`、`pinned` / `locked` 与项目级 `designSystemLocked` 元数据更新（`PATCH`）、每 Artifact 四层 Lock 存储（`locks.json` + `GET|PUT .../locks` + `locks.updated` 广播）、基于规范化 DOM 与覆写样式表校验的 `423 Locked` 硬拦截（`lockGuard.ts`）、按 Frame 局部更新/追加（`PATCH .../frames/:frameId`）、Claude Design `.html`/`.zip`/目录 导入引擎（`POST /api/projects/:id/import`，自动识别 Claude Design v3 `design-system.json` + `tokens.json` + `@dsCard` + `/_blob/` 资产并合成 `tokens.css` + 分组组件画板，同时保留普通画板导入并内联 CSS/图片 `data:` URI）、结构化 `design-system/` 包读写接口（`GET|PUT /design-system/package`、`GET /design-system/file`、`GET /artifacts/:aid/design-system`）、项目级与画稿级工作区字体注入与二进制字体服务（`GET|POST /fonts`、`DELETE /fonts/:fontId`、`/fonts/files/:fileName` + `fonts.updated` 广播，并透出 `builtinFonts` 预置中英精选目录）、`X-Antielement-Mutation-Id` 写回事件去重透传、完整进程与多宿主连接治理（排他启动锁 `daemon.lock` + 陈旧锁恢复、`daemon.json` `0600` 权限持久化 `instanceId`/`protocolVersion`/`mode`/`controlToken`、`POST /api/daemon/shutdown` 令牌鉴权优雅退让与 `daemon.replacing` 广播、历史无 token 旧 Daemon 身份核验温和 `SIGTERM` 接管、`instanceId` 级多会话 MCP 客户端追踪 + 35s 心跳 TTL 与 PID 存活双重清理、跨宿主 `agent.activity` 隔离与双宿主锁写保护 `403` 拦截）、每 Artifact 批注 CRUD（锁定目标禁止新建批注）、原子写盘、`/*EDITMODE-BEGIN*/` 回写与 WS 广播，并通过 `lockGuard.test.ts` 与 `server.test.ts` 集成测试 | Matches | 随桌面与插件迭代保持同步 |
| **Electron 独立桌面应用** | 单层全视口 Artifact 画布、隔离 `iframe` 沙箱、Tweaks 调参、打点内联批注与多 AI 宿主接入 | 已落地定稿 Google Sans 亮色工作台 v2：默认展示无侧栏 Home（`Grid` / 无框线 `List`、`Search` 与筛选排序浮层、`Design System` 微标签、Artifact 菜单 `Lock/Unlock` 与锁定图标徽章、`.html`/`.zip` 导入弹窗与拖放、主进程磁盘缓存静态缩略图 `~/.antielement-design/cache/thumbnails/` + LRU）、画布页（`< Artifacts` 返回、Claude Design 风格中置工具胶囊 + `Browse / Hand / Comment` + 缩放菜单、右上锁状态切换与评论开关、Frame 顶栏锁按钮、元素悬浮工具栏/属性面板/右键菜单 Lock-Unlock、锁定元素禁选子孙保留自身可选、锁定目标禁止新建批注提示、批注抽屉 `NotesDrawer` 一键复制结构化批注 Prompt 给 Codex / Antigravity、实时活动胶囊按宿主显示 `Antigravity` / `Codex` 徽标、rAF 合帧平移缩放、防抖样式覆盖写回与 `mutationId` 自身保存去重无闪烁保选中、`FontPicker` 实时可搜索字体选择器与 12 款中英精选预置字体）、`Design System` 专属左侧导航栏与独立 Markdown/代码/SVG 规范阅读器与独立全窗 `Fill / Fit` 播放视图；已落地单实例锁（`app.requestSingleInstanceLock()` + `second-instance` 聚焦）、版本/协议自动平滑接管、主进程 `daemon.json` 监听与渲染进程 WebSocket 自动故障转移；已升级双宿主平级接入中心 `AiHostsSetupDialog`（**Antigravity** 与 **ChatGPT (Codex)** 双 Tab 平级切换、独立状态检测与自动版本同步、共享运行时 `~/.antielement-design/runtime/`、本地 Codex Plugin Marketplace `~/.antielement-design/codex-marketplace/`、优先探测 ChatGPT/Codex 桌面端内置 `codex` CLI 一键安装/更新/卸载、可折叠「本地服务与连接诊断」与一键「重启本地服务」自愈按钮，以及仅在双宿主均未安装时首启自动引导）；已接入 macOS/Windows 更新器与 `electron-builder` 双端打包与单测 | Matches | 基于真实项目使用持续微调交互与细节 |
| **AI Host Plugins（Antigravity + Codex，共享 MCP + 核心 Skills）** | 同一份插件源码产出 AGY Plugin（含 `aux_pane`）与 Codex Plugin（`.codex-plugin/plugin.json` + `.mcp.json` + `skills/`） | 已升级至宿主中立的 5 个核心 Skills（兼容 `/design-comments`、`$design-comments` 与 `@Antielement Design`）、支持 `--client <antigravity\|codex>` 与 `ANTIELEMENT_CLIENT` 身份上报的共享 `studio` MCP Server（23 个模型工具 + 2 个 App 专用工具 + `ui://antielement/studio-pane.html`），并由桌面端同步生成标准 Codex Plugin 包与本地 Marketplace（内置多行路由描述、`interface` 品牌元数据与 `.mcp.json` `env_vars` 白名单），通过 `plugin/mcp-server/src/server.test.ts`、`apps/desktop/src/main/codexPlugin.test.ts` 与实机 `codex-cli 0.177.4` 安装/MCP 握手/卸载验证 | Matches | 实机对话联调体验打磨 |

## 维护规则

仅在完成实质性里程碑检查点时更新本表，严格基于当前仓库中真实存在且验证过的文件与测试结果填写。
