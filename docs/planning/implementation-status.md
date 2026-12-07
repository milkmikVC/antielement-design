# 实现状态（Implementation Status）

> Status: Current
> Last reviewed: 2026-12-07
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
| **Monorepo 工程骨架** | 包含 Electron 桌面端、Local Daemon、共享协议包与 AGY 插件目录 | `pnpm-workspace.yaml`、`tsconfig.base.json`、`packages/shared`、`packages/daemon`、`apps/desktop` 与 `plugin/` 均已建立；由根 `package.json` + `CHANGELOG.md` + `scripts/version-manager.mjs` 统一管理版本号（当前固定 `0.1.0`）与发布日志，同步至各包清单、`@antielement/shared/version` 及桌面端 `What's New` 更新日志弹窗，并通过 `pnpm version:check`、`pnpm build`、`pnpm typecheck`、`pnpm test` | Matches | 随 Phase 1.2–1.4 扩展功能模块 |
| **Local Daemon & Artifact 存储引擎** | 管理 Artifact 目录、WebSocket 热更新与 `/*EDITMODE-BEGIN*/` 回写 | 已重构为 `Project → Artifact` 模型，支持 `kind: 'design' | 'design-system'`、`pinned` 元数据更新（`PATCH`）、Claude Design `.html`/`.zip`/目录 导入引擎（`POST /api/projects/:id/import`，自动内联 CSS/图片 `data:` URI 并可选同步 `README.md` 到 `DESIGN.md`）、每 Artifact 批注 CRUD、原子写盘、`/*EDITMODE-BEGIN*/` 回写与 WS 广播，并通过 `server.test.ts` 5 组集成测试 | Matches | 随桌面与插件迭代保持同步 |
| **Electron 独立桌面应用** | 单层全视口 Artifact 画布、隔离 `iframe` 沙箱、Tweaks 调参、打点内联批注与 AGY 回传 | 已落地定稿 Google Sans 亮色工作台 v2：默认展示无侧栏 Home（`Grid` / 无框线 `List`、`Search` 与筛选排序浮层、`Design System` 微标签、`.html`/`.zip` 导入弹窗与拖放、主进程磁盘缓存静态缩略图 `~/.antielement-design/cache/thumbnails/` + LRU）、重做后的画布页（`< Artifacts` 返回、Claude Design 风格中置工具胶囊 + `Browse / Hand / Comment` + 缩放菜单、右上单一 Inspector 图标开关、rAF 合帧平移缩放与防抖样式覆盖写回、并发离屏导出与异步 ZIP）与独立全窗 `Fill / Fit` 播放视图；已接入 `electron-builder` macOS `arm64` `ULFO` `.dmg` 打包（图标子集提取、esbuild 压缩、`node_modules` 剔除、`.lproj` 语言包裁剪与 macOS 本地 ad-hoc 签名 `identity: "-"`），并通过 `apps/desktop` 4 组共 18 项单测 | Matches | 基于真实项目使用持续微调交互与细节 |
| **AGY Plugin（MCP + 核心 Skills + `aux_pane`）** | `plugin.json`、MCP Server、4 个核心 Skills 与轻量 `aux_pane` MCP App | 已升级至单层 Artifact + Claude 导入模型：`upsert_artifact` 支持 `kind`/`pinned`/`designSystemId`，新增 `import_claude_bundle` 本地 `.html`/`.zip`/目录导入工具、14 个模型工具 + 3 个 App 专用工具、4 个核心 Skills 与单文件 `ui://antielement/studio-pane.html`，并通过 `plugin/mcp-server/src/server.test.ts` 端到端集成测试 | Matches | 实机联调验证 |

## 维护规则

仅在完成实质性里程碑检查点时更新本表，严格基于当前仓库中真实存在且验证过的文件与测试结果填写。
