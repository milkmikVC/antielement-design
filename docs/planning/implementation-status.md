# 实现状态（Implementation Status）

> Status: Current
> Last reviewed: 2026-12-28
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
| **文档治理与架构基线** | 引入 `repo-docs-skills`、区分设计/草案/真值、完成愿景与 ADR-0001~0007 | `.agents/skills/`、`AGENTS.md`（含新增非测试业务模块 `<= 600` 行反巨石规则与桌面浮层硬规则）、`docs/`（含 ADR-0007 多态 6 类 Artifact 与显式按需分层引用架构、Protocol v5 契约）全部建立并通过 `inventory_docs.py` 检查 | Matches | 随后续阶段实现持续按规则同步 |
| **Monorepo 工程骨架** | 包含 Electron 桌面端、Local Daemon、共享协议包、字体工坊引擎、图标工坊引擎、最小权限浏览器捕获扩展与多 AI 宿主插件目录 | `pnpm-workspace.yaml`、`tsconfig.base.json`、`packages/shared`、`packages/font-forge`、`packages/icon-forge`、`packages/daemon`、`packages/browser-extension`、`apps/desktop` 与 `plugin/` 均已建立；由根 `package.json` + `CHANGELOG.md` + `scripts/version-manager.mjs` 统一管理版本号（当前 `0.3.0`）与发布日志，同步至各包清单、`@antielement/shared/version` 及桌面端 `What's New` 更新日志弹窗，并由 `packages/daemon/src/repo-file-size.test.ts` 守护全仓新增业务模块 `<= 600` 行，通过 `pnpm version:check`、`pnpm build`、`pnpm typecheck`、`pnpm test` | Matches | 随 Phase 2 交付能力持续扩展 |
| **Local Daemon、多态存储与生命周期治理** | 管理 6 类多态 Artifact 存储、O(1) Tiered `refs[]`、按需隔离 Design System、原子 `duplicate`/`move`、对称归档配额与反向引用保护、WebSocket 热更新、现有页面 1:1 捕获与多宿主进程治理 | 已升级至 **Protocol v5**（`DAEMON_PROTOCOL_VERSION = 5`）：支持 6 类一等 `ArtifactKind`（`palette` Tier 0、`font` & `icon` Tier 1、`logo` Tier 2、`design-system` Tier 3、`design` Tier 4）、`PUT .../payload` 类型化 `<kind>-artifact.json` + `ArtifactSummary` 读写（对非 HTML 产物调用 HTML 写接口返回 `400 UNSUPPORTED_ARTIFACT_KIND`，且所有 HTML 写路径无损保留 `meta.refs` / `meta.summary`）、`PATCH .../refs` O(1) 无环分层校验（`400 INVALID_ARTIFACT_REFERENCE`）与 `Direct Ref > Transitive DS Ref > Built-in` 引用解析、每 Artifact Design System 隔离（仅 `primaryDesignSystemId` 或显式 `syncToProject` 同步根 `DESIGN.md`，单 DS 锁定互不阻塞其他 DS 或未绑定画布）、整目录/归档包原子 `POST .../duplicate` 与排序双项目锁 `POST .../move`（带出向/入向引用时 `409 ARTIFACT_HAS_REFERENCES`）、删除目录前前置对称校验 `256 MiB` / `2000` 文件归档配额及活跃+归档全量入向引用 `409 ARTIFACT_REFERENCED_BY_OTHERS` 保护；完整保留五维 Lock（含 `locks.items` 条目锁）、原生 CDP 1:1 页面捕获、工作区 Tailwind v4/v3 授权隔离编译、元素级手术式局部修改、多宿主进程治理与优雅排空，并通过 `server.test.ts`、`domainOpsRoutes.test.ts`、`repo-file-size.test.ts` 等全部测试 | Matches | 随桌面与插件迭代保持同步 |
| **四类非网页基础资产引擎（色板 / 字体 / 图标 / 标志）** | 一等 `palette`、`font`、`icon`、`logo` 领域引擎、跨资产动态/快照关联解析、原子 `423` 画布同步与自包含离线导出 | `packages/daemon/src/artifacts/*` 与 `store/domainOpsRouter.ts` 已完整落地并接入 Daemon HTTP 路由（`POST .../{icon-ops,font-ops,palette-ops,logo-ops}`、`GET .../linked-assets`、`GET .../files/:fileName`）：① **Palette Engine**（纯 TS `OKLCH <-> OKLab <-> Linear sRGB <-> Hex` 色阶生成、明/暗 9 项语义 Token 推导、WCAG AA/AAA 与 APCA `Lc` 对比度计算、CSS/`:root`/`@theme`/`tokens.json` 导入与 ZIP 导出）；② **Font Artifact Service**（基于 `@antielement/font-forge` 多批次字形合并编译、掩码保护 `locks.items` 锁定字符、fontkit 版权审计本地导入、沙箱 `Origin: null` CORS 字体二进制服务与 Font Pack ZIP 导出）；③ **Icon Artifact Service**（五风格网格准备与编译、线宽偏差 `+addedWidth` 候选比选、`expectedRevision` 乐观锁选版/回退、多 `.svg` 导入、无损迁移旧项目图标库与 `<span data-ae-icon="@alias/name">` 全或无 `423` 原子同步）；④ **Logo Engine & Brand Kit**（`1024×1024` / `2×2` 无 24px 钳制多色三次贝塞尔矢量化、`5 Lockups × 3 Colorways`、`@alias/lockup` 原子 `423` 同步及含标准多尺寸二进制 `favicon.ico` + `180/512px` PNG 的 Brand Kit ZIP）；⑤ **Linked Assets Resolver**（合成实时 `#ae-linked-palettes` + `@font-face`、离线 Base64 Data-URI 样式包与 `outdatedRefs` 过期快照提示），通过 `palette.test.ts`、`fontArtifactService.test.ts`、`iconArtifactService.test.ts`、`logoAndLinkedAssets.test.ts` 与 `domainOpsRoutes.test.ts` 验证 | Matches | 发布前持续丰富预置模板与实机样本 |
| **Electron 独立桌面应用（多标签外壳 + 项目分组首页 + 4 类原生工作台）** | 双栏多标签 Studio 外壳、按项目分组的 6 类产物首页与零 `iframe` 原生封面、关联资产绑定/一键同步浮层，以及 `Icon` / `Font` / `Palette` / `Logo` 四套原生 React 工作台 | 已升级为多标签多态工作台架构：① **双栏多标签外壳**（Row 1 `StudioTabBar` 固定左侧 Home 标签 + `⌘⇧H` 无损回首页 + 最多 8 个带类型图标/跨项目徽章/AI 脉冲/未保存点与 `localStorage` 持久化的产物标签；Row 2 `WorkbenchHeader` 集成 `LinkedArtifactsPopover` 分层引用绑定、入向被引用列表与上游 `icon`/`logo` 更新一键原子同步；`useTabManager` 保障每标签独立 Undo/Redo 与视口状态、后台 WS 外部更新安全 rebase 及实时 `PUT /api/studio/context` 同步）；② **按项目分组的 `HomeView`**（7 胶囊 `TypeFilterBar`、`按项目分组` / `平铺` 切换、带关联 Git 路径与按当前 `project.id` 创建 6 类产物的可折叠 `ProjectSection`，以及基于 `ArtifactSummary` 零隐藏 `iframe` 秒级渲染的原生 `ArtifactCoverCard`）；③ **四套原生 React 工作台**（`IconWorkbench` 多尺寸候选对比选版/光学参考线/拖拽导入；`FontWorkbench` 动态 `@font-face` 瀑布流标本/字形覆盖矩阵/单字形锁与批注/OFL 溯源；`PaletteWorkbench` OKLCH 色阶与种子编辑/明暗语义对比度矩阵/实时 Mini UI 预览；`LogoWorkbench` `5×3` 版式配色矩阵/安全间距网格/浏览器标签+应用图标+导航栏实景样机/Brand Kit 导出）；④ 画布实时注入关联色板与字体并在导出 HTML/ZIP 时自动内联离线 Base64 样式，`NotesDrawer` 支持多态条目批注展示与一键复制 AI Prompt。通过 `useTabManager.test.ts`、`homeGrouping.test.ts`、`workbenches.test.ts`、`floating-layer.test.ts`、`messages.test.ts`、`icons.test.ts` 等全部测试 | Matches | 基于真实多项目创作持续打磨交互细节 |
| **AI Host Plugins（Antigravity + Codex，共享 MCP + 10 核心 Skills）** | 同一份插件源码产出 AGY Plugin（含 `aux_pane`）与 Codex Plugin，执行显式按需（Explicit Opt-In）设计系统策略并驱动全部 6 类多态产物 | 已升级至 Protocol v5 多态与显式按需 Design System 架构：① **共享 `studio` MCP Server** 提供 **45 个模型可见工具**（新增 `upsert_typed_artifact`、`update_artifact_refs`、`duplicate_artifact`、`move_artifact`、`icon_artifact_op`、`font_artifact_op`、`palette_artifact_op`、`logo_artifact_op`、`get_artifact_linked_assets`）+ **2 个 App 专用工具** + 支持 6 类本地化类型徽章与多态批注锚点的 `ui://antielement/studio-pane.html`；② **移除默认强制 Design System 门禁**，在 `plugin/rules/AGENTS.md`、`design-orchestrator` 与新增显式 `/design-system`（`$design-system`）Skill 中严格执行仅在用户显式指令、调用 `/design-system` 或当前画布已绑定 `design-system` `refs` 时才读取/应用设计系统；③ **10 个核心 Skills**（含新增 `design-system`、`custom-palette`、`custom-logo` 及支持 `element | glyph | icon | swatch | logo-variant` 多态锚点的 `design-comments`）。通过 `plugin/mcp-server/src/server.test.ts`、`plugin/mcp-server/src/ui/i18n.test.ts` 与 `apps/desktop/src/main/codexPlugin.test.ts` 验证 | Matches | 实机双宿主对话联调体验打磨 |

## 维护规则

仅在完成实质性里程碑检查点时更新本表，严格基于当前仓库中真实存在且验证过的文件与测试结果填写。
