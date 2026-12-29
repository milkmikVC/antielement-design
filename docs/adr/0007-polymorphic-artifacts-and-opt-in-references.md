# ADR 0007: 多态 6 类 Artifact 载体、显式按需引用图（Tiered `refs[]`）与多标签原生工作台架构

> Status: Current
> Last reviewed: 2026-12-28
> Applies to: Polymorphic 6-kind Artifact envelope, per-artifact Design System isolation & Explicit Opt-In rule, O(1) tiered acyclic refs[], atomic lifecycle safety, and native Desktop workbenches + multi-tab shell.

## Status

Accepted（扩展并修订 [ADR-0004](./0004-file-based-artifact-and-editmode-protocol.md) 与 [ADR-0006](./0006-on-demand-ai-font-forge.md)）

## Context

在 Phase 1.1–1.4 与 ADR-0006 落地后，vibit 已跑通 HTML 界面画布、Design System v2、按需 AI 字体工坊与图标生成的闭环，但在真实多项目、多方向并发创作中暴露出六个架构层面的结构性瓶颈：

1. **单一 HTML 载体无法原生承载基础视觉资产**：色板（OKLCH 色阶与对比度矩阵）、展示字体（字形覆盖矩阵与多字重标本）、图标集（多尺寸候选比选与逐枚版本回退）和品牌标志（Lockups × Colorways 矩阵与 Brand Kit 导出）本质上是结构化设计资产而非网页；若全部硬塞入沙箱 `iframe` HTML，既造成高昂的隐藏 `iframe` 缩略图开销，也无法提供逐条目锁定（per-item lock）与精准条目批注。
2. **强制 Design System 门禁干扰自由探索，且同项目多 DS 互相污染**：[ADR-0004](./0004-file-based-artifact-and-editmode-protocol.md) 早期规定生成 Artifact 前默认读取或提取项目 `DESIGN.md`，并在项目已有规范时追问用户“是否参考现有设计系统”。在大量快速探索、独立专题页或新视觉试验场景下，这种默认绑定与打断式追问严重破坏创作流畅度；同时存储层曾按标题匹配同步根 `DESIGN.md` 并采用项目级全局 DS 锁判断，导致同一项目内多套 `design-system` Artifact 互相覆盖或锁死无关画布。
3. **跨资产复用缺乏无环引用契约与确定性覆盖优先级**：当色板、字体、图标、标志都升级为一等 Artifact 后，它们既可能直接服务某张 `design` 画布，也可能先组合成一套 `design-system` 再被画布继承；若允许任意双向引用将引入图环检测、级联失效与离线导出断裂。
4. **前端拼装的复制/移动与非对称归档配额存在数据丢失隐患**：旧版桌面端在前端仅读取 `detail.html` 实现复制与跨项目移动，会丢失 `design-system/`、`fonts/`、`versions/` 等子目录；归档接口在未校验解归档体积/文件数上限前就删除展开目录，且删除/归档时未扫描 `archived: true` 产物的入向引用，存在破坏引用完整性的风险。
5. **单活动视图外壳在切换设计稿与返回首页时打断上下文**：用户在对比界面画布与核对色板/字体/图标工作台时频繁切换，单视图结构难以同时保留多产物的撤销栈（Undo/Redo）、缩放视口与后台 AI 更新变基；平铺的首页列表也导致“新建”落入错误默认项目。

## Decision

### 1. 多态 6 类一等 Artifact 载体（Polymorphic 6-Kind Envelope）

将 `ArtifactKind` 正式扩展为 6 类一等公民：`'design' | 'design-system' | 'icon' | 'font' | 'palette' | 'logo'`（Daemon 协议升级至 **Protocol v5**，`DAEMON_PROTOCOL_VERSION = 5`）：

- **双物理载荷分支与写接口护栏**：
  - **HTML 画布类（`design`、`design-system`）**：继续以 `artifacts/<id>/index.html`（及 `design-system/` 结构化 v2 包）承载，仅允许这两类调用 `upsert_artifact`、`patch_artifact_frame`、`patch_artifact_element`、`patch_artifact_editmode`；对非 HTML 类调用上述接口一律返回 `400 UNSUPPORTED_ARTIFACT_KIND`。所有 HTML 与元数据更新均采用 `{ ...existing, ...patch }` 无损合并，严禁丢失已绑定的 `refs` 与 `summary`。
  - **类型化基础资产类（`palette`、`font`、`icon`、`logo`）**：以 `artifacts/<id>/<kind>-artifact.json` 配合专属资产目录（`files/`、`versions/`、`jobs/`）持久化，通过 `PUT .../payload`（MCP `upsert_typed_artifact`）与领域操作端点 `POST .../{icon-ops,font-ops,palette-ops,logo-ops}` 读写，返回 `ArtifactDetail.payload`（`html: ""`）并在 `ArtifactMeta.summary` 中持久化轻量类型化摘要（`previewSvgs`、字族/字数、主色阶/暗色标记、主标志 SVG/Lockups）。
- **条目级锁与多态批注锚点**：
  - `ArtifactLocks` 扩展 `items?: string[]`，用于锁定单个字形字符、图标名、色阶/语义色或标志变体（任何覆盖锁定条目的写操作返回 `423 Locked`）。
  - `CommentAnchor` 向后兼容扩展 `kind?: 'element' | 'glyph' | 'icon' | 'swatch' | 'logo-variant'`、`itemKey?`、`variantKey?`、`label?`（非画布锚点默认 `xRatio: 0.5, yRatio: 0.5`），使 `/design-comments`（Codex `$design-comments`）可统一对单元素、单字符、单枚图标、单条色阶或单个标志版式执行手术式局部重生成。

### 2. Design System 显式按需策略（Explicit Opt-In）与单 Artifact 级隔离

本决策正式**修订 [ADR-0004](./0004-file-based-artifact-and-editmode-protocol.md) 第 2 条**中的默认读取/提取门禁：

1. **默认自由创作、零追问打断**：常规创建、探索或捕获界面（`design-options`、`frontend-prototype`、`capture_live_page`）默认**不读取、不引用、不绑定、不提取**任何 Design System，且严禁主动追问用户“是否要引用现有 Design System？”。
2. **仅在三类显式 Opt-In 条件下读取并应用 `kind: "design-system"`**：
   - 用户在当前 Prompt 中**明确要求**使用、创建或提取设计系统；
   - 用户显式调用 **`/design-system`**（Codex 为 **`$design-system`**）技能（支持提取/创建独立 `design-system` 产物、通过 `update_artifact_refs` 为目标画布绑定/解绑 DS 引用，或显式按指定 DS 创作页面）；
   - 用户正在**继续迭代或处理批注（`/design-comments`）的目标画布，其 `meta.refs` 中已经包含 `kind: "design-system"` 引用**（兼容旧字段 `meta.designSystemId` 在加载时自动归一化进 `meta.refs`）。
3. **同项目多套 Design System 严格隔离**：
   - 锁定 Design System Artifact A **仅锁定产物 A 本身**（以及当 `manifest.primaryDesignSystemId === A` 时的项目根 `DESIGN.md`），绝不阻塞同项目内未锁定的 Design System Artifact B 或未绑定该 DS 的普通 `design` 画布。
   - 更新某个 `design-system` 产物时，绝不因标题相同而隐式覆盖项目根 `DESIGN.md` / `design-system/`；仅当 `manifest.primaryDesignSystemId === artifactId` 或显式传入 `syncToProject: true` 时才同步项目根契约。

### 3. O(1) 分层无环引用图（Tiered Acyclic `refs[]`）与三级优先级

引入 `ArtifactRef { artifactId, kind, alias, lastSyncedRevision? }` 与固定常量层级 `ARTIFACT_KIND_TIER`：

| Tier | `ArtifactKind` | 允许的出向引用（Outbound `refs[]`） | 消费方式与离线保障 |
| --- | --- | --- | --- |
| **Tier 0** | `palette` | 无（0 个出向引用） | **实时动态注入** `<style id="ae-linked-palettes">`；离线导出时静态内联 `:root` / `[data-theme="dark"]` 变量 |
| **Tier 1** | `font` | 无（0 个出向引用） | **实时动态注入** `@font-face`；离线导出时内联 Base64 Data-URI 字体规则 |
| **Tier 1** | `icon` | 最多 `1` 个 `palette` | **自包含内联 SVG 快照**（`<span data-ae-icon="@alias/name">`，记录 `lastSyncedRevision`）+ **全或无原子 `423` 锁保护同步** |
| **Tier 2** | `logo` | 最多 `1` 个 `palette` + `1` 个 `font` | **自包含内联 SVG 快照**（`<span data-ae-logo="@alias/lockup">`，记录 `lastSyncedRevision`）+ **全或无原子 `423` 锁保护同步** |
| **Tier 3** | `design-system` | 最多 `1` 个 `palette`、`N` 个 `font`、`N` 个 `icon`、`1` 个 `logo` | 作为可选组合包供 `design` 画布显式绑定继承 |
| **Tier 4** | `design` | 最多 `1` 个 `design-system` + `N` 个 `palette` / `font` / `icon` / `logo` | 顶层界面画布，汇总直连与传递资产 |

- **O(1) 无环保证**：`PATCH .../refs` 强制校验 `sourceTier > targetTier`、目标存在于同一项目、每类基数上限及同一产物内 `alias` 唯一（违规返回 `400 INVALID_ARTIFACT_REFERENCE`），无需运行时深度图遍历即可从拓扑上保证有向无环图（DAG）。
- **有效引用三级覆盖优先级（`resolveEffectiveArtifactRefs`）**：严格执行 **`Direct Ref（画布直连引用） > Transitive Design-System Ref（经绑定 DS 传递引用） > Built-in（内置预置字体与图标库）`**，允许单张画布在绑定 DS 的同时用直连色板或展示字体做局部覆盖试验。
- **零部分写入的原子同步**：当上游 `icon` 或 `logo` 的 `revision` 递增时，下游画布维持原有内联 SVG 自包含可用并提示可同步更新；执行 `sync-canvas` 时预先校验整张画布的 `locks.frames` 与 `locks.elements`——只要任一受管槽位位于锁定区域内，整次同步立即原子抛出 `423 Locked`，杜绝半新半旧的部分改写。

### 4. 原子级整目录 `duplicate` / `move`、对称 256 MiB 归档与全量反向引用保护

1. **Daemon 原子整目录 `duplicate` 与 `move`**：
   - `POST /api/projects/:projectId/artifacts/:artifactId/duplicate` 在服务端完整克隆 `artifacts/<id>/` 全部嵌套子目录（或 `archives/<id>.zip`）、重写克隆体 `comments.json` 的 `artifactId` 并保留出向 `refs`。
   - `POST /api/projects/:projectId/artifacts/:artifactId/move` 按 `[sourceProjectId, targetProjectId].sort()` 固定顺序获取双项目互斥锁避免死锁；若源产物存在任意出向 `refs` 或源项目（含已归档产物）存在入向反向引用，立即返回 `409 ARTIFACT_HAS_REFERENCES`；否则先完整拷贝并提交目标 `manifest.json`，再移除源目录与源清单项。
2. **对称归档配额前置校验与含归档产物的反向引用拦截**：
   - 将归档与解归档配额统一提升至 `MAX_ARCHIVE_BYTES = 256 MiB` 与 `MAX_ARCHIVE_FILES = 2000`，并在 `archiveArtifact` 执行 `fs.rm(artifactDir)` **之前**校验两项阈值，彻底防止超限产物归档删目录后无法恢复。
   - `deleteArtifact` 与 `archiveArtifact` 均全量扫描项目内**活跃态与 `archived: true` 已归档**产物的 `refs`，一旦存在入向引用即以 `409 ARTIFACT_REFERENCED_BY_OTHERS`（附引用方标题清单）硬拦截。

### 5. 原生 React 专属工作台、双行多标签外壳、按项目分组首页与多宿主协同

1. **四套原生 React 工作台（`WorkbenchRegistry`）**：`IconWorkbench`（候选比选、多尺寸与光学网格、SVG 拖拽导入、逐枚锁/批注）、`FontWorkbench`（实时可变参数瀑布流标本、字形覆盖矩阵、SIL OFL 溯源与单字锁/批注）、`PaletteWorkbench`（OKLCH `50–950` 色阶、明暗语义映射、WCAG AA/AAA & APCA `Lc` 对比度矩阵与迷你 UI 实时预览）和 `LogoWorkbench`（5 种 Lockups × 3 种 Colorways 矩阵、安全间距网格、浏览器标签/应用图标/导航栏实景预览与包含二进制多尺寸 `favicon.ico` 的 Brand Kit ZIP 导出）全部采用原生 React 渲染，严格遵守 `docs/contributing/desktop-overlays.md` 浮层规范。
2. **双行多标签 Studio 外壳（`StudioTabBar` + `WorkbenchHeader`）**：Row 1 固定左侧 Home Tab（`⌘⇧H` / `Ctrl+Shift+H` 切回首页不关闭已打开标签）并管理最多 8 个隔离 `TabSessionState` 标签页（独立缓存 `detail`、`history` 撤销栈、`pendingStyleOps`、缩放与焦点画板；后台 WS `artifact.updated` 自动安全变基非激活标签并同步 `PUT /api/studio/context`）；Row 2 在激活产物标签时提供面包屑切换与 `LinkedArtifactsPopover`。
3. **按项目分组首页与零 `iframe` 原生封面**：首页顶部提供一级 `TypeFilterBar`（全部 + 6 类产物实时计数）、默认**按项目分组（`ProjectSection`）**视图与每项目独立 `+ New` 6 类创建菜单；4 类非网页产物直接由 `ArtifactSummary` 渲染原生 React 封面卡片（`ArtifactCoverCard`），零隐藏 `iframe` 截图开销。
4. **多宿主 Skills（10 个）与 MCP App 侧栏同步**：新增 `design-system`（`/design-system` · `$design-system`）、`custom-palette`、`custom-logo` 并升级多态 `design-comments`、`custom-icons`、`custom-font`、`design-orchestrator`；MCP App 侧栏（`ui://antielement/studio-pane.html`）同步支持 6 类本地化类型徽章（`zh-CN` / `en`）与多态批注锚点展示。
5. **反巨石模块体积护栏**：确立仓库级工程硬规则并由 `repo-file-size.test.ts` 自动化守护——凡新增非测试、非自动生成 `.ts`/`.tsx` 业务文件必须 `<= 600` 行，强制按领域引擎、服务与子组件解耦演进。

## Consequences

- **正向收益**：彻底打通从底层色板、定制字体、图标集、品牌标志到按需设计系统与高保真界面原型的完整本地设计资产链路；默认探索零打断，显式绑定则享有 O(1) 无环依赖、三级覆盖优先级与锁安全同步；多标签页、按项目分组与原子目录生命周期消除了跨视图切换和文件操作中的数据丢失隐患。
- **额外成本**：Daemon 与 Desktop 需要共同维护 HTML 画布与 JSON 类型化载荷两条读写分支，并在离线 HTML/ZIP 导出时通过 `linkedAssetsResolver` 将动态注入的关联色板与字体静态内联。
- **约束**：严禁对非 HTML 类产物调用 HTML 写接口；跨项目移动带引用的产物前须先显式解除引用关系；所有新增业务模块必须严格遵守 `<= 600` 行反巨石边界与桌面端浮层收起规范。
