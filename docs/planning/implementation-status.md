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
| **Monorepo 工程骨架** | 包含 Electron 桌面端、Local Daemon、共享协议包、字体工坊引擎与多宿主插件目录 | `pnpm-workspace.yaml`、`tsconfig.base.json`、`packages/shared`、`packages/font-forge`、`packages/daemon`、`apps/desktop` 与 `plugin/` 均已建立；由根 `package.json` + `CHANGELOG.md` + `scripts/version-manager.mjs` 统一管理版本号（当前 `0.1.6`）与发布日志，同步至各包清单、`@antielement/shared/version` 及桌面端 `What's New` 更新日志弹窗，并通过 `pnpm version:check`、`pnpm build`、`pnpm typecheck`、`pnpm test` | Matches | 随 Phase 1.2–1.4 扩展功能模块 |
| **Local Daemon & Artifact 存储引擎** | 管理 Artifact 目录、WebSocket 热更新、字体工坊编译与 `/*EDITMODE-BEGIN*/` 回写 | 已升级至 Protocol v3：除完整的 `Project → Artifact` 四层 Lock、Claude Design 导入与结构化 Design System v2、多宿主连接与优雅退让治理外，已接入纯 TS/WASM 字体工坊引擎 `@antielement/font-forge`（`POST /fonts/forge/prepare`、`POST /fonts/forge/compile`、`GET /fonts/:fontId/export` ZIP 字体包下载，支持 SIL OFL 开源骨架网格渲染、商业字体 `name` 表版权拦截、青粉线亚像素定位与无辅助线投影回退、3× 超分 Marching Squares + Schneider 贝塞尔矢量化与 `.ttf`/`.woff2` + `LICENSE-OFL-DERIVED.txt` 编译热注入），并通过 `fontForge.test.ts`、`lockGuard.test.ts`、`server.test.ts` 集成测试 | Matches | 随桌面与插件迭代保持同步 |
| **Electron 独立桌面应用** | 单层全视口 Artifact 画布、隔离 `iframe` 沙箱、Tweaks 调参、打点内联批注与多 AI 宿主接入 | 已落地定稿 Google Sans 亮色工作台 v2、双宿主平级接入中心 `AiHostsSetupDialog`（Antigravity + ChatGPT Codex）、单实例与版本自动平滑接管、macOS/Windows 更新器与 `electron-builder` 双端打包（含 `font-forge/resvg.wasm` 与 SIL OFL 骨架资源打包）；`FontPicker` 已支持 AI 定制字体子集徽章（`AI · A–Z` / `AI · 16 CJK`）、按覆盖字符动态生成真实字形预览及一键导出字体包（`.ttf` + `.woff2` + `LICENSE-OFL-DERIVED.txt` ZIP 原生保存对话框） | Matches | 基于真实项目使用持续微调交互与细节 |
| **AI Host Plugins（Antigravity + Codex，共享 MCP + 核心 Skills）** | 同一份插件源码产出 AGY Plugin（含 `aux_pane`）与 Codex Plugin（`.codex-plugin/plugin.json` + `.mcp.json` + `skills/`） | 已升级至宿主中立的 6 个核心 Skills（新增 `custom-font` 三级宿主能力调度与防复刻风格抽象规范，兼容 `/design-comments`、`$design-comments` 与 `@Antielement Design`）、支持 `--client <antigravity\|codex>` 与 `ANTIELEMENT_CLIENT` 身份上报的共享 `studio` MCP Server（26 个模型工具含 `prepare_font_grid`/`compile_font_from_grid` + 2 个 App 专用工具 + `ui://antielement/studio-pane.html`），并由桌面端同步生成标准 Codex Plugin 包与本地 Marketplace，通过 `plugin/mcp-server/src/server.test.ts` 与 `apps/desktop/src/main/codexPlugin.test.ts` 端到端集成测试 | Matches | 实机对话联调体验打磨 |

## 维护规则

仅在完成实质性里程碑检查点时更新本表，严格基于当前仓库中真实存在且验证过的文件与测试结果填写。
