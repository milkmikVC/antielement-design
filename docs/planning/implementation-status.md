# 实现状态（Implementation Status）

> Status: Current
> Last reviewed: 2026-12-11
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
| **Local Daemon & Artifact 存储引擎** | 管理 Artifact 目录、WebSocket 热更新与 `/*EDITMODE-BEGIN*/` 回写 | 已重构为 `Project → Artifact` 模型，支持 `kind: 'design' | 'design-system'`、`designSystemVersion: 1 | 2`、`pinned` / `locked` 与项目级 `designSystemLocked` 元数据更新（`PATCH`）、每 Artifact 四层 Lock 存储（`locks.json` + `GET|PUT .../locks` + `locks.updated` 广播）、基于规范化 DOM 与覆写样式表校验的 `423 Locked` 硬拦截（`lockGuard.ts`）、按 Frame 局部更新/追加（`PATCH .../frames/:frameId`）、Claude Design `.html`/`.zip`/目录 导入引擎（`POST /api/projects/:id/import`，自动识别 Claude Design v3 `design-system.json` + `tokens.json` + `@dsCard` + `/_blob/` 资产并合成 `tokens.css` + 分组组件画板，同时保留普通画板导入并内联 CSS/图片 `data:` URI）、结构化 `design-system/` 包读写接口（`GET|PUT /design-system/package`、`GET /design-system/file`、`GET /artifacts/:aid/design-system`）、项目级与画稿级工作区字体注入与二进制字体服务（`GET|POST /fonts`、`DELETE /fonts/:fontId`、`/fonts/files/:fileName` + `fonts.updated` 广播，并透出 `builtinFonts` 预置中英精选目录）、`X-Antielement-Mutation-Id` 写回事件去重透传、每 Artifact 批注 CRUD（锁定目标禁止新建批注）、原子写盘、`/*EDITMODE-BEGIN*/` 回写与 WS 广播，并通过 `lockGuard.test.ts` 与 `server.test.ts` 集成测试 | Matches | 随桌面与插件迭代保持同步 |
| **Electron 独立桌面应用** | 单层全视口 Artifact 画布、隔离 `iframe` 沙箱、Tweaks 调参、打点内联批注与 AGY 回传 | 已落地定稿 Google Sans 亮色工作台 v2：默认展示无侧栏 Home（`Grid` / 无框线 `List`、`Search` 与筛选排序浮层、`Design System` 微标签、Artifact 菜单 `Lock/Unlock` 与锁定图标徽章、`.html`/`.zip` 导入弹窗与拖放、主进程磁盘缓存静态缩略图 `~/.antielement-design/cache/thumbnails/` + LRU）、画布页（`< Artifacts` 返回、Claude Design 风格中置工具胶囊 + `Browse / Hand / Comment` + 缩放菜单、右上锁状态切换与评论开关、Frame 顶栏锁按钮、元素悬浮工具栏/属性面板/右键菜单 Lock-Unlock、锁定元素禁选子孙保留自身可选、锁定目标禁止新建批注提示、rAF 合帧平移缩放、防抖样式覆盖写回与 `mutationId` 自身保存去重无闪烁保选中、`FontPicker` 实时可搜索字体选择器：聚合工作区/MCP 注入字体 + 页面已加载字体 + 12 款中英精选预置字体（7 款离线内置英文 WOFF2：`Google Sans`、`Inter`、`Plus Jakarta Sans`、`Space Grotesk`、`Playfair Display`、`Instrument Serif`、`JetBrains Mono`；5 款在线分片按需中文：`MiSans`、`Noto Sans SC`、`Noto Serif SC`、`LXGW WenKai`、`Smiley Sans Oblique`，全画布/全窗/缩略图/导出自动加载，Agent 可直接使用无需 `inject_fonts`）+ 主进程枚举本机已安装字体，支持中英别名检索、真实字形预览与悬停即时试看）、`Design System` 专属左侧导航栏与独立 Markdown/代码/SVG 规范阅读器（锁定状态下 `DESIGN.md` 只读且禁止 Token 调参）与独立全窗 `Fill / Fit` 播放视图；已落地兼容 ad-hoc 签名的 macOS 与 Windows 应用内更新器（GitHub Releases 检查、`.zip` / `.exe` + SHA-256 校验、脱离父进程更新脚本与重启、`Check for Updates…` 原生菜单与 `ChangelogDialog` 统一更新卡片、不可自替换环境平滑降级 GitHub 下载、以及应用启动后自动同步过期 AGY 插件版本）与极简重设计的两步式 `AntigravitySetupDialog`；已接入 `electron-builder` macOS `arm64` `.dmg` + `.zip` 与 Windows `x64` NSIS `.exe` 打包（含 `.github/workflows/ci.yml` 双端 PR 检查、`.github/workflows/release.yml` Tag 触发双端自动打包发布、Windows 标题栏/快捷键/插件 `start-mcp.cmd` 适配及目录重命名防锁保护）、`scripts/generate-checksums.mjs` 校验清单生成与单测 | Matches | 基于真实项目使用持续微调交互与细节 |
| **AGY Plugin（MCP + 核心 Skills + `aux_pane`）** | `plugin.json`、MCP Server、5 个核心 Skills 与轻量 `aux_pane` MCP App | 已升级至单层 Artifact + 结构化 Design System v2 + 四层 Lock 治理 + 按 Frame 局部更新 + 工作区字体注入模型：`upsert_artifact` 支持 `kind`/`pinned`/`designSystemId`，新增 `patch_artifact_frame`、`get_design_system_package` / `get_design_system_file` / `upsert_design_system_package`、`import_claude_bundle` 与 `list_fonts` / `inject_fonts` / `remove_font`，`get_design_system` / `get_artifact` / `get_project_state` 显式透出 `locked` 与 `locks` 状态（MCP 不暴露解锁能力），共 23 个模型工具 + 2 个 App 专用工具、5 个核心 Skills（含升级后的 v2 `design-system-extract`）与插件规则（含四层 Lock 遵循规范、未锁定 Design System 演进同步提示及工作区字体对比规范）与单文件 `ui://antielement/studio-pane.html`，并通过 `plugin/mcp-server/src/server.test.ts` 端到端集成测试 | Matches | 实机联调验证 |

## 维护规则

仅在完成实质性里程碑检查点时更新本表，严格基于当前仓库中真实存在且验证过的文件与测试结果填写。
