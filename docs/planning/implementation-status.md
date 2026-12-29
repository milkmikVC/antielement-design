# 实现状态（Implementation Status）

> Status: Current
> Last reviewed: 2026-12-29
> Applies to: Factual comparison between documented architecture/plans and the actual repository codebase.

## 目的

对照项目文档中的既定设计与阶段规划，如实记录仓库当前代码实现状态，避免将规划或草案误认为已落地功能。

## 多态产物回归

- 桌面端与 Daemon 已共用素材默认值、摘要、色阶、对比度和引用规则。整份保存、单项操作和标签切换的验证入口见[跨端规则与回归验证](../architecture/artifact-and-protocol.md#13-跨端规则与回归验证)。
- `packages/daemon/src/store/artifactConsistency.test.ts` 覆盖文件冲突、移动清理失败、类型与引用校验、锁定项和独立画布同步。`plugin/mcp-server/src/server.test.ts` 覆盖字体在同一产物内准备、编译与重新读取，以及图标历史读取。

## 状态定义

- `Matches`：仓库实现与文档描述一致并已验证。
- `Partial`：已落地部分实现，仍有缺口或待验证项。
- `Gap`：存在代码但与当前文档契约冲突或明显落后。
- `Not started`：仓库中尚无对应的代码实现。

## 当前实现对照表

| 领域 | 文档期望 | 当前仓库实际状态 | Match | 下一步 |
| --- | --- | --- | --- | --- |
| **文档治理与架构基线** | 引入 `repo-docs-skills`、区分设计/草案/真值、完成愿景与 ADR-0001~0008 | `.agents/skills/`、`AGENTS.md`（含新增非测试业务模块 `<= 600` 行反巨石规则与桌面浮层硬规则）、`THIRD_PARTY_NOTICES.md`、`docs/`（含 ADR-0007 多态资产架构、ADR-0008 原生 HyperFrames 动画视频工作台与 `~/.vibit` 主目录迁移、`motion-artifact-and-hyperframes.md` 契约文档）全部建立并通过 `inventory_docs.py` 检查 | Matches | 随后续阶段实现持续按规则同步 |
| **Monorepo 工程骨架与 `~/.vibit` 全局主目录** | 包含 Electron 桌面端、Local Daemon、共享协议包、字体/图标工坊引擎、独立视频渲染引擎包、浏览器捕获扩展、多 AI 宿主插件与崩溃自愈的 `~/.vibit` 主目录 | `pnpm-workspace.yaml`、`packages/shared`（含 `ensureVibitHomeMigrated()` `~/.vibit.migration.lock` 跨进程互斥与 5 场景自愈迁移 + 旧 `~/.antielement-design` 兼容软链）、`packages/font-forge`、`packages/icon-forge`、`packages/motion-engine`、`packages/daemon`、`packages/browser-extension`、`apps/desktop`、`plugin/` 与外部化打包脚本 `scripts/materialize-motion-engine.mjs` 均已建立；由 `packages/daemon/src/repo-file-size.test.ts` 守护全仓新增业务模块 `<= 600` 行，通过 `pnpm version:check`、`pnpm build`、`pnpm typecheck`、`pnpm test` | Matches | 随 Phase 2 交付能力持续扩展 |
| **Local Daemon、7 类多态存储与 Motion 视频服务** | 管理 7 类多态 Artifact 存储（含 Tier 4 `kind: "motion"`）、O(1) Tiered `refs[]`、时空双锚定批注、流式大工程 ZIP 归档、CoW 渲染快照与 `releases/` 交付封存 | 已升级至 **Protocol v6**（`DAEMON_PROTOCOL_VERSION = 6`）：在完整保留 6 类多态资产、按需隔离 Design System、五维锁、CDP 页面捕获与工作区 Tailwind 编译的基础上，新增 `packages/daemon/src/videoMotion/*`（`VideoMotionService` `data-hf-id` 自动打标、Level A/B/C 可编辑性预检与 Acorn AST 多选择器 Tween 拆分、不可变 `<slug>-<sha256_8>.<ext>` 媒体写入、品牌资产快照物化与 `outdatedBrandRefs` 差异对比、外部 HyperFrames 目录/ZIP 自动识别导入；`MotionStreamArchiveService` 恒定低内存 `fflate.Zip` 大于 256 MiB 流式归档/恢复；`RenderQueueManager` `COPYFILE_FICLONE` CoW `.render-snapshots/` 隔离快照、`releases/` 交付版本封存与恢复、渲染期 `409 RENDER_IN_PROGRESS` 互斥及 `delete_artifact` 子进程树协同清理；时空批注 `resolved-live` / `element-missing` / `scene-orphaned` 三态实时解析与 `206 Partial Content` 流式预览），通过 `stage2E2eAcceptance.test.ts` 等全部测试 | Matches | 随桌面与插件迭代保持同步 |
| **外部化 Motion 渲染引擎（`@antielement/motion-engine`）** | 受管 `~/.vibit/toolchains/motion` 按需工具链、外部化 `Resources/motion-engine` 不拍扁打包、独立 Producer 渲染子进程与像素级 Alpha 校验 | `packages/motion-engine` 与 `scripts/materialize-motion-engine.mjs` 已完整落地：① `ManagedToolchainManager`（三级解析优先级、流式下载、SHA-256 摘要强校验、macOS `.app` Seatbelt 包结构校验与 `LICENSES/` 持久化）；② `renderProject` + `motionWorkerEntry.ts`（预检 `@hyperframes/producer/dist/` 全部 6 个伴生文件、`ELECTRON_RUN_AS_NODE=1` + `enableBrowserPool: false`、整片与独立 `<template>` 子合成透明解包导出 `mp4 / webm-alpha / mov-prores4444 / gif / png-sequence`、可选 `pcm_s24le` 无损音轨重封装及 `AbortSignal` 零残留进程树清理）；③ `inspectProject`（`fs.realpath` 软链安全 `@hyperframes/lint`、外链资源扫描与无头 `visualSweep` 溢出检测）、FFmpeg 媒体探测/确定性波形提取/裁剪转码及 `ffmpeg -c:v libvpx-vp9` 原始 `rgba` 像素级 Alpha 验证，通过洁净 `PATH=/usr/bin:/bin` 实测导出验证 | Matches | 随跨平台 Release CI 持续验证 |
| **四类非网页基础资产引擎（色板 / 字体 / 图标 / 标志）** | 一等 `palette`、`font`、`icon`、`logo` 领域引擎、跨资产动态/快照关联解析、原子 `423` 画布同步与自包含离线导出 | `packages/daemon/src/artifacts/*` 与 `store/domainOpsRouter.ts` 已完整落地并接入 Daemon HTTP 路由（`POST .../{icon-ops,font-ops,palette-ops,logo-ops}`、`GET .../linked-assets`、`GET .../files/:fileName`）：① **Palette Engine**（纯 TS `OKLCH <-> OKLab <-> Linear sRGB <-> Hex` 色阶生成、明/暗 9 项语义 Token 推导、WCAG AA/AAA 与 APCA `Lc` 对比度计算、CSS/`:root`/`@theme`/`tokens.json` 导入与 ZIP 导出）；② **Font Artifact Service**（基于 `@antielement/font-forge` 多批次字形合并编译、掩码保护 `locks.items` 锁定字符、fontkit 版权审计本地导入、沙箱 `Origin: null` CORS 字体二进制服务与 Font Pack ZIP 导出）；③ **Icon Artifact Service**（五风格网格准备与编译、线宽偏差 `+addedWidth` 候选比选、`expectedRevision` 乐观锁选版/回退、多 `.svg` 导入、无损迁移旧项目图标库与 `<span data-ae-icon="@alias/name">` 全或无 `423` 原子同步）；④ **Logo Engine & Brand Kit**（`1024×1024` / `2×2` 无 24px 钳制多色三次贝塞尔矢量化、`5 Lockups × 3 Colorways`、`@alias/lockup` 原子 `423` 同步及含标准多尺寸二进制 `favicon.ico` + `180/512px` PNG 的 Brand Kit ZIP）；⑤ **Linked Assets Resolver**（合成实时 `#ae-linked-palettes` + `@font-face`、离线 Base64 Data-URI 样式包与 `outdatedRefs` 过期快照提示），通过 `palette.test.ts`、`fontArtifactService.test.ts`、`iconArtifactService.test.ts`、`logoAndLinkedAssets.test.ts` 与 `domainOpsRoutes.test.ts` 验证 | Matches | 发布前持续丰富预置模板与实机样本 |
| **Electron 独立桌面应用（多标签外壳 + 项目分组首页 + 5 类原生工作台）** | 双栏多标签 Studio 外壳、按项目分组的 7 类产物首页与外部 HyperFrames 目录导入，以及 `Icon` / `Font` / `Palette` / `Logo` / `Motion` 五套原生 React 工作台 | 已完整集成第 5 套原生工作台 **`MotionWorkbench`**（`workbenches/motion/*`）：① `<hyperframes-player sandbox-origin="opaque">` + `SealedIframePreviewAdapter` 隔离舞台（暂停点选、内联改字、拖拽位移、透明棋盘格、9:16 安全区与保帧热更新）；② 基于 `@hyperframes/studio/timeline-model` & `captions-model` 的多轨时间轴与字幕轨（含三态时空批注标尺针、Level B 共享 Tween 拆分弹窗与 Level C 脚本徽章）；③ 零 FFmpeg Chromium 原生音视频时长与波形峰值探测（`nativeMediaProbe.ts`）；④ 属性与多层 `423` 锁、时空批注、三版本并发渲染队列与 `releases/` 交付封存抽屉及 Tier B 按需安装弹窗；⑤ 首页支持一键新建 `kind: "motion"`、`ImportDialog` 支持选择外部 HyperFrames 工程目录导入，`NotesDrawer` 支持 `[MM:SS.f]` 时空漂移标签与三态孤儿徽章展示，100% 通过 `floating-layer.test.ts`（含 `workbenches/**/*.tsx`）与 `motionWorkbench.test.ts` | Matches | 基于真实多项目创作持续打磨交互细节 |
| **AI Host Plugins（Antigravity + Codex，共享 MCP + 11 核心 Skills）** | 同一份插件源码产出 AGY Plugin（含 `aux_pane`）与 Codex Plugin，执行显式按需设计系统策略并驱动全部 7 类多态产物 | 已升级至 Protocol v6：① **共享 `studio` MCP Server** 提供 **52 个模型可见工具**（新增 `get_motion_artifact`、`upsert_motion_artifact`、`patch_motion_composition`、`inspect_motion_artifact`、`manage_motion_media`、`render_motion_artifact`、`motion_doctor` 7 个正交 Motion 工具，并同步挂入 `plugin/bin/studio-cli.mjs` `motion-*` 子命令）+ **2 个 App 专用工具** + 支持 `[MM:SS.f]` 时空漂移与三态锚点展示的 `ui://antielement/studio-pane.html`；② **11 个核心 Skills**（新增含离线 Apache-2.0 HyperFrames `0.10.81` / `0.1.2` 方法论与可编辑独立 Tween 硬规则的 `plugin/skills/motion-video/`，并在 `design-orchestrator`、`design-comments` 与 `plugin/rules/AGENTS.md` 增量接入 Tier 4 `kind: "motion"` 路由）。通过 `videoMotionTools.test.ts`、`server.test.ts`、`ui/i18n.test.ts` 与 `stage2E2eAcceptance.test.ts` 验证 | Matches | 实机双宿主对话联调体验打磨 |

## 维护规则

仅在完成实质性里程碑检查点时更新本表，严格基于当前仓库中真实存在且验证过的文件与测试结果填写。
