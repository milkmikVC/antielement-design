# 实现状态（Implementation Status）

> Status: Current
> Last reviewed: 2026-12-30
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
| **Local Daemon、7 类多态存储与 Motion 视频服务** | 管理 7 类多态 Artifact 存储（含 Tier 4 `kind: "motion"`）、短效签名预览鉴权与默认拒绝白名单、强制 Agent `expectedRevision`、二进制流式大素材上传、自动上屏字幕、时空双锚定批注、流式 ZIP 归档、CoW 渲染快照与 `ffprobe` 成片尺寸真值门禁 | 已升级至 **Protocol v6**（`DAEMON_PROTOCOL_VERSION = 6`）：在完整保留 6 类多态资产的基础上，`packages/daemon/src/videoMotion/*` 完整实现并经实包验证：① **预览最小权限（P0-1）**：HMAC-SHA256 短效签名能力 URL `/preview-s/:token/` + `kind === "motion"` 门禁 + 默认拒绝白名单（严格拒绝 `comments.json`、`locks.json`、`motion.vibit.json`、`releases/**`、`*.md`、普通 `design` 作品及未授权跨源请求，拒绝响应零 CORS 头，授权请求保留 `Origin: null` `206 Range`）；② **强制 Agent 版本核对（P0-2）**：MCP 请求强制 `author='agent'`，既有作品 `PUT` / `PATCH` / 变更型 `POST .../media` 漏传整数 `expectedRevision` 一律返回 `409 REVISION_REQUIRED` 且磁盘零改动；③ **大素材二进制流式上传（P1-4）**：`POST .../video-motion/media/upload` 64 KiB 恒定缓冲流式落盘 + SHA-256 原子晋升（实包验证 `52 MiB` WAV 与 `110 MiB` MP4 零 `413` 导入导出）；④ **字幕即导即显（P1-Captions）**：`import_captions` 自动生成挂载 `compositions/vibit-captions.html`（`0` lint 错误、自动防重叠分轨、保护自定义字幕合成）并经导出 MP4 RGBA 抽帧像素验证；⑤ **CoW 渲染队列与 `ffprobe` 真值门禁（P1-5）**：奇数/失配宽高比请求 `400` 拦截，成片完成前强制 `ffprobe` 核验真实宽高；通过 `securityAndRevision.test.ts`、`mediaStreamUpload.test.ts`、`renderResolution.test.ts`、`captionsE2e.test.ts` 与 `stage2E2eAcceptance.test.ts` | Matches | 随桌面与插件迭代保持同步 |
| **外部化 Motion 渲染引擎（`@antielement/motion-engine`）** | 受管 `~/.vibit/toolchains/motion` 真实上游三组件按需下载与 SHA-256 强校验、外部化 `Resources/motion-engine` 不拍扁打包、Lanczos 缩放导出与像素级 Alpha 校验 | `packages/motion-engine`、`scripts/materialize-motion-engine.mjs` 与 `apps/desktop/scripts/after-pack.mjs` 已完整落地（**区分本机实包验证与跨平台自动化校验边界**）：① **macOS `darwin-arm64` 正式打包 `vibit.app` 真机全链路已实测通过**：`after-pack.mjs` 在签名前暂存并校验全部 6 个 `@hyperframes/producer` 伴生文件（裁剪掉 pnpm 自引用环路软链避免 `@electron/osx-sign` `ENAMETOOLONG`）；在 `PATH=/usr/bin:/bin`、`allowSystemFallback: false` 洁净目录实测首次在线 HTTPS 下载全部 3 个上游归档（`@ffmpeg-installer/darwin-arm64@4.1.5`、`@ffprobe-installer/darwin-arm64@5.0.1`、Google CfT `159.0.8154.112` `chrome-headless-shell-mac-arm64.zip`，共 `129.98 MB`）、SHA-256 强校验、`LICENSES/` 持久化、二次调用 `0` 网络缓存命中，以及 `640×360 @ 10fps` Lanczos 缩放 MP4（`ffprobe` 实测 `640×360, 10/1, 60f`）与 `320×180` `webm-alpha` Alpha 通道无损导出；② **跨平台（`darwin-x64`、`win32-x64`、`linux-x64`）**：全部 9 个固定上游归档 URL 与 64 位 SHA-256 摘要已通过在线 HTTP `HEAD` `200 OK`、清单完整性测试及 Windows `after-pack.mjs` 软链解引用逻辑覆盖，Windows / Linux 实机安装包首次下载与导出待对应平台 Release CI 真机回归 | Matches | 在 GitHub Actions `windows-latest` Release 试装产物上执行 Windows 真机冒烟验证 |
| **四类非网页基础资产引擎（色板 / 字体 / 图标 / 标志）** | 一等 `palette`、`font`、`icon`、`logo` 领域引擎、跨资产动态/快照关联解析、原子 `423` 画布同步与自包含离线导出 | `packages/daemon/src/artifacts/*` 与 `store/domainOpsRouter.ts` 已完整落地并接入 Daemon HTTP 路由（`POST .../{icon-ops,font-ops,palette-ops,logo-ops}`、`GET .../linked-assets`、`GET .../files/:fileName`）：① **Palette Engine**（纯 TS `OKLCH <-> OKLab <-> Linear sRGB <-> Hex` 色阶生成、明/暗 9 项语义 Token 推导、WCAG AA/AAA 与 APCA `Lc` 对比度计算、CSS/`:root`/`@theme`/`tokens.json` 导入与 ZIP 导出）；② **Font Artifact Service**（基于 `@antielement/font-forge` 多批次字形合并编译、掩码保护 `locks.items` 锁定字符、fontkit 版权审计本地导入、沙箱 `Origin: null` CORS 字体二进制服务与 Font Pack ZIP 导出）；③ **Icon Artifact Service**（五风格网格准备与编译、线宽偏差 `+addedWidth` 候选比选、`expectedRevision` 乐观锁选版/回退、多 `.svg` 导入、无损迁移旧项目图标库与 `<span data-ae-icon="@alias/name">` 全或无 `423` 原子同步）；④ **Logo Engine & Brand Kit**（`1024×1024` / `2×2` 无 24px 钳制多色三次贝塞尔矢量化、`5 Lockups × 3 Colorways`、`@alias/lockup` 原子 `423` 同步及含标准多尺寸二进制 `favicon.ico` + `180/512px` PNG 的 Brand Kit ZIP）；⑤ **Linked Assets Resolver**（合成实时 `#ae-linked-palettes` + `@font-face`、离线 Base64 Data-URI 样式包与 `outdatedRefs` 过期快照提示），通过 `palette.test.ts`、`fontArtifactService.test.ts`、`iconArtifactService.test.ts`、`logoAndLinkedAssets.test.ts` 与 `domainOpsRoutes.test.ts` 验证 | Matches | 发布前持续丰富预置模板与实机样本 |
| **Electron 独立桌面应用（多标签外壳 + 项目分组首页 + 5 类原生工作台）** | 双栏多标签 Studio 外壳、按项目分组的 7 类产物首页与外部 HyperFrames 目录导入，以及 `Icon` / `Font` / `Palette` / `Logo` / `Motion` 五套原生 React 工作台 | 已完整集成第 5 套原生工作台 **`MotionWorkbench`**（`workbenches/motion/*`）并通过正式打包 `vibit.app` 真机验证：① `<hyperframes-player sandbox-origin="opaque">` + `SealedIframePreviewAdapter` 隔离舞台（支持在 `Root Composition` 总画面直接通过 `resolveStageTargetAcrossOutline` 解析嵌套子合成目标，双击 `s1-title` 预填原文并持久化写回 `compositions/scene-01-intro.html`，同步覆盖拖拽位移、属性面板、元素锁、撤销/重做与时空批注）；② 基于 `@hyperframes/studio/timeline-model` & `captions-model` 的多轨时间轴与自动上屏字幕轨；③ 零拷贝 `URL.createObjectURL` + `32 MiB` WebAudio 内存门禁 + `POST .../media/upload` 流式大素材导入（`nativeMediaProbe.ts`，自动轮换缓存 `previewToken` / `previewBaseUrl`）；④ 属性与多层 `423` 锁、时空批注、三版本并发渲染队列与 `releases/` 交付封存抽屉及 Tier B 按需安装弹窗；100% 通过 `floating-layer.test.ts`、`nativeMediaProbe.test.ts` 与 `motionWorkbench.test.ts` | Matches | 基于真实多项目创作持续打磨交互细节 |
| **AI Host Plugins（Antigravity + Codex，共享 MCP + 11 核心 Skills）** | 同一份插件源码产出 AGY Plugin（含 `aux_pane`）与 Codex Plugin，执行显式按需设计系统策略并驱动全部 7 类多态产物 | 已升级至 Protocol v6：① **共享 `studio` MCP Server** 提供 **52 个模型可见工具**（新增 `get_motion_artifact`、`upsert_motion_artifact`、`patch_motion_composition`、`inspect_motion_artifact`、`manage_motion_media`、`render_motion_artifact`、`motion_doctor` 7 个正交 Motion 工具，并同步挂入 `plugin/bin/studio-cli.mjs` `motion-*` 子命令）+ **2 个 App 专用工具** + 支持 `[MM:SS.f]` 时空漂移与三态锚点展示的 `ui://antielement/studio-pane.html`；② **11 个核心 Skills**（新增含离线 Apache-2.0 HyperFrames `0.10.81` / `0.1.2` 方法论与可编辑独立 Tween 硬规则的 `plugin/skills/motion-video/`，并在 `design-orchestrator`、`design-comments` 与 `plugin/rules/AGENTS.md` 增量接入 Tier 4 `kind: "motion"` 路由）。通过 `videoMotionTools.test.ts`、`server.test.ts`、`ui/i18n.test.ts` 与 `stage2E2eAcceptance.test.ts` 验证 | Matches | 实机双宿主对话联调体验打磨 |

## 维护规则

仅在完成实质性里程碑检查点时更新本表，严格基于当前仓库中真实存在且验证过的文件与测试结果填写。
