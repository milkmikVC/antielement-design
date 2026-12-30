# Artifact 载体与通信协议

> Status: Current
> Last reviewed: 2026-12-30
> Applies to: Polymorphic 7-kind Artifact file layout, Explicit Opt-In Design System & O(1) tiered acyclic refs[], 3-layer tweaks.json + EDITMODE/postMessage protocol, 4 motion contexts & decoupled _vendor/ae-canvas.js + two-tier offline motion vendor libraries, workspaceMotionProfile probe, polymorphic comment & lock schemas, symmetric 256 MiB archive & atomic lifecycle contracts, live page capture & surgical Tailwind patching, foundation forge engines, multi-host Daemon governance (Protocol v6), and 11 multi-host MCP/Skill contracts.

> [!NOTE]
> [ADR-0007](../adr/0007-polymorphic-artifacts-and-opt-in-references.md) 定义基础资产与设计画布。[ADR-0008](../adr/0008-native-hyperframes-motion-workbench.md) 在 Protocol v6 加入视频工作台，并将默认目录由 `~/.antielement-design` 迁至 `~/.vibit`。旧目录兼容、视频工程格式和预览权限详见[视频协议](motion-artifact-and-hyperframes.md)。实现与验证状态见[实现状态](../planning/implementation-status.md)。

---

## 1. Project → 多态 Artifact 目录契约与分层引用模型

每个设计项目集中存放在全局 `~/.vibit/projects/<project-id>/` 目录下（`manifest.json` 可选携带 `workspacePath` 关联本地业务代码仓，以及可选 `primaryDesignSystemId` 指定主设计系统）。全局 `~/.vibit/` 根目录同时承载以下运行时与多宿主插件状态：

- `daemon.json`：公开的 Daemon 服务发现文件（`host`、`port`、`pid`、`version`、`protocolVersion`、`instanceId`、`mode`、`startedAt`；**绝不包含任何控制密钥**）。
- `daemon-control.json`（POSIX `0o600` 权限）：本地私有控制密钥（`pid`、`instanceId`、`controlToken`），仅由同机 Daemon 启动方与桌面端主进程读取，永不暴露给 MCP Server 或 AI 宿主。
- `daemon.lock`：单实例启动互斥锁，避免多窗口或并发 CLI 启动导致双 Daemon 分裂。
- `runtime/`：宿主无关的共享 MCP Server 运行时与稳定 Node 启动器（由 Antigravity / Codex 插件共同引用，避免应用更新后硬编码路径失效）。
- `codex-marketplace/`：本地 Codex 插件市场源（供 `codex plugin marketplace add` / `codex plugin add` 安装与升级，零侵入 `~/.codex/AGENTS.md`）。
- `cache/vendor-libs/<id>@<version>/`：Tier 2 按需增量下载动效库（如 `three@0.160.0`）的全局离线缓存目录，经强制 `SHA-256` 校验后供所有项目离线复用。

项目内的每个 **Artifact** 属于 7 种一等多态类型（`ArtifactKind = 'design' | 'design-system' | 'icon' | 'font' | 'palette' | 'logo' | 'motion'`）之一：

```text
~/.vibit/projects/<project-id>/
├── DESIGN.md                    # 可选：项目主设计系统摘要（仅当更新 primaryDesignSystemId 或显式 syncToProject: true 时同步）
├── design-system/               # 可选：项目主结构化 Design System v2 包
├── fonts/                       # 可选：项目级工作区候选字体（fonts.json + .woff2/.woff/.ttf/.otf）
├── icons/                       # 兼容保留：旧版项目级图标目录（可无损导入为独立 kind: "icon" Artifact）
├── manifest.json                # 项目元数据、primaryDesignSystemId? 与多态 artifacts[] 列表（含 kind、refs[]、summary）
├── artifacts/
│   ├── <design-or-ds-id>/       # HTML 类产物（kind: "design" | "design-system"）
│   │   ├── index.html           # 自包含可运行单层画布源码（含 [data-ae-frame]、EDITMODE effectiveValues 与 data-dc-id）
│   │   ├── tweaks.json          # 可选：三层 Tweaks 参数真值（designDefaults + userOverrides -> index.html effectiveValues）
│   │   ├── _vendor/             # 可选（按需解耦生成）：独立 ae-canvas.js 适配桥、显式声明的 <lib>.js 与 THIRD_PARTY_NOTICES.txt
│   │   ├── comments.json        # 打点内联批注集合
│   │   ├── locks.json           # 画板（frames[]）与元素（elements[]）锁定集合
│   │   ├── fonts/               # 可选：单画稿级工作区字体
│   │   └── design-system/       # 可选（kind: "design-system"）：独立隔离的结构化 v2 包（同项目多套 DS 并存互不污染）
│   ├── <motion-id>/             # HyperFrames 工程与 motion.vibit.json，使用独立的视频读写接口
│   └── <typed-foundation-id>/   # 非网页基础资产产物（kind: "palette" | "font" | "icon" | "logo"）
│       ├── <kind>-artifact.json # 类型化主载荷（palette-artifact.json / font-artifact.json / icon-artifact.json / logo-artifact.json）
│       ├── comments.json        # 多态条目批注集合（glyph / icon / swatch / logo-variant）
│       ├── locks.json           # 条目级锁集合（items[]，保护单字形、单图标、单色阶或单标志版式）
│       ├── files/               # kind: "font" 专属二进制字体与许可文件（.woff2、.ttf、glyphs.json、LICENSE-OFL-DERIVED.txt）
│       ├── versions/            # kind: "icon" | "logo" 专属版本化 SVG/PNG 与元数据
│       └── jobs/                # kind: "font" | "icon" | "logo" 网格生图与矢量化编译任务记录
├── archives/
│   └── <artifact-id>.zip        # 已归档 Artifact 的整目录压缩包（按产物类型校验归档配额及反向引用）
├── versions/                    # 轻量快照目录（Phase 2 深化可视化 Diff）
└── assets/                      # 本地静态资源
```

### 1.1 Design System 显式按需（Explicit Opt-In）与单产物级隔离规则

- **默认不读取、不打断**：创建或探索普通设计（`design-options`、`frontend-prototype`、`capture_live_page`）默认**不读取、不引用、不绑定、不提取**任何 Design System，且严禁主动追问用户“是否引用现有 Design System”。
- **三类显式启用条件**：仅当 **(1)** 用户在 Prompt 中显式要求使用/创建/提取设计系统、**(2)** 显式触发 `/design-system`（Codex `$design-system`）、或 **(3)** 正在继续迭代/批注其 `meta.refs` **已包含** `kind: "design-system"` 引用的画布（历史 `meta.designSystemId` 在读取清单时自动归一化为 `meta.refs`）时，才读取并应用该被绑定的 Design System。
- **单产物锁与根文件隔离**：同项目可并存多套独立 `kind: "design-system"` Artifact；锁定 DS A 仅锁定 A（及 `primaryDesignSystemId === A` 时的项目根 `DESIGN.md`），绝不阻塞解锁态 DS B 或未绑定的 `design` 画布；保存非主 DS 绝不因同名覆盖项目根 `DESIGN.md`。
- **`DESIGN.md` 双层结构约定**：YAML Front-matter（机器可读 Tokens：色板、字族与字阶、间距、圆角、阴影）+ Markdown 正文（审美方向、信息密度、组件习惯与 Do's / Don'ts 禁忌）。

### 1.2 O(1) 分层无环引用图（`ARTIFACT_KIND_TIER`）与覆盖优先级

每个 Artifact 可在 `ArtifactMeta.refs` 中声明出向引用 `ArtifactRef { artifactId, kind, alias, lastSyncedRevision? }`，由 Daemon 按固定层级常量 `ARTIFACT_KIND_TIER` 在 O(1) 时间内强制保证无环（`sourceTier > targetTier` + 同项目存在性 + 每类基数上限 + 产物内 `alias` 唯一，违规返回 `400 INVALID_ARTIFACT_REFERENCE`）：

| Tier | `ArtifactKind` | 允许的出向 `refs[]` 上限 | 下游消费机制 |
| --- | --- | --- | --- |
| **Tier 0** | `palette` | 无 | **实时动态注入** `<style id="ae-linked-palettes">`（`:root` + `[data-theme="dark"]`）；离线导出静态内联 |
| **Tier 1** | `font` | 无 | **实时动态注入** `@font-face`；离线导出静态内联 Base64 Data-URI 字体规则 |
| **Tier 1** | `icon` | 最多 `1` 个 `palette` | **自包含内联 SVG 快照**（`<span data-ae-icon="@alias/name">`，记录 `lastSyncedRevision`）+ **全或无原子 `423` 锁校验同步** |
| **Tier 2** | `logo` | 最多 `1` 个 `palette` + `1` 个 `font` | **自包含内联 SVG 快照**（`<span data-ae-logo="@alias/lockup">`，记录 `lastSyncedRevision`）+ **全或无原子 `423` 锁校验同步** |
| **Tier 3** | `design-system` | 最多 `1` 个 `palette`、`N` 个 `font`、`N` 个 `icon`、`1` 个 `logo` | 供 `design` 画布按需显式绑定并传递继承底层资产 |
| **Tier 4** | `design` | 最多 `1` 个 `design-system` + `N` 个 `palette` / `font` / `icon` / `logo` | 顶层界面画布 |
| **Tier 4** | `motion` | 最多 `1` 个 `design-system` + `N` 个 `palette` / `font` / `icon` / `logo` | 视频工程显式同步品牌快照 |

- **有效引用解析优先级（`resolveEffectiveArtifactRefs`）**：**`Direct Ref（画布直连引用） > Transitive Design-System Ref（经绑定 DS 传递引用） > Built-in（12 款内置中英精选字体与内置 Lucide/Heroicons）`**。

### 1.3 跨端规则与回归验证

- `packages/shared/src/types.ts` 和 `artifactRules.ts` 定义类型、引用数量、旧版 `designSystemId` 映射及锁键。`artifactDefaults.ts`、`artifactSummaries.ts`、`paletteEngine.ts` 和 `paletteIo.ts` 供工作台与 Daemon 共用。色板摘要的 `rampCount` 取自实际色阶数，`primaryColors` 仅供预览。旧摘要未记录数量时省略显示。界面只适配显示格式，最终校验在 Daemon 执行。
- `store/payloadStore.ts` 的 `commitTypedPayload` 负责整份替换和领域操作的写入。持有项目锁时，对比保存前后的 `locks.items`，删除和间接改动同样返回 `423`。字体编译按 `styleId` 定位已有字款并沿用其名称和字重，再按该字款的锁保留字形轮廓。指定的字款不存在时返回 `404`，与传入的名称或字重不符时返回 `409`。整份编辑应传入加载时的 `expectedUpdatedAt`，版本冲突返回 `409`。类型变更不能把已有素材转换为另一种素材或画布。生成设计系统时，显式或自动生成的 ID 如已被普通画布占用，写入前返回 `409`。
- `store/refsValidator.ts` 的 `resolveEffectiveArtifactRefs` 同时供引用查询、画布注入、导出和同步使用。绑定或局部同步不会确认整个库。完整同步将 HTML 与 `syncedRefs` 在同一次画布写入中处理。直接引用记录 `refs[].lastSyncedRevision`，继承引用记录在消费画布的 `inheritedSync` 下，按类型、目标 ID 与别名匹配。切换设计系统时清除旧记录。持久化同步时，来源或别名与有效引用不符会返回 `409`。撤销与重做同时恢复 HTML 和相关库的同步版本。版本为 `0` 或缺少记录均表示尚未同步。
- 色板导出的 `tokens.json` 包含 `ramps`、`semantic.light`、`semantic.dark` 和可选的 `customTokens`。导入同时支持桌面下载文件中的色阶数组和服务导出文件中的色阶映射。重新导入保留原始色阶与主题颜色，`merge: false` 会替换原有色阶和自定义颜色。
- 移动和复制按忽略大小写的 ID 及磁盘实际占用检查冲突。显式冲突返回 `409`，自动命名使用后缀。跨项目移动先发布目标副本，随后更新来源清单。清理失败可能留下旧文件，不会删除已发布的副本。
- 标签内容按项目和产物 ID 存入 `TabSessionState`。切换标签时保留缩放、平移与焦点。异步结果写回发起操作的会话，已关闭的会话不再接收结果。
- 在仓库根目录运行 `pnpm exec vitest run artifactConsistency useTabManager workbenches.test plugin/mcp-server/src/server.test.ts`，对照验证整份写入、领域操作、MCP 工具和桌面端使用的规则。

---

## 2. 三层 Tweaks（`tweaks.json` + `/*EDITMODE-BEGIN*/`）、四情境 `aeCanvas` 与双层离线动效库协议（HTML 类产物）

> **严格类型边界**：本节机制（`tweaks.json`、`window.aeCanvas` 与 `_vendor/` 动效库分发）**仅适用于 HTML 类产物（`kind: 'design' | 'design-system'`）**；非网页基础资产工作台（`palette` / `font` / `icon` / `logo`）保持纯类型化 JSON 载荷，绝不注入画布动效运行时。

### 2.1 三层 Tweaks 参数真值（`designDefaults` + `userOverrides` → `effectiveValues`）与三路冲突裁决

1. **源码内嵌生效值与旁路分层文件协同**：
   - `artifacts/<id>/tweaks.json` 记录分层真值：`{ schemaVersion: 1, designDefaults, userOverrides, incompatibleOverrides?, updatedAt }`（无此文件的旧稿首次读取时将 HTML 内 `EDITMODE` 对象作为初始 `designDefaults`，`userOverrides = {}`）。
   - `artifacts/<id>/index.html` 中的可控参数块始终同步写入 **`effectiveValues = computeEffectiveTweaks(designDefaults, userOverrides)`**（仅在 `areTweakTypesCompatible(designDefaults[k], userOverrides[k])` 基本类型一致时应用覆盖值），确保脱离 vibit 直接双击打开 `index.html` 无需读取 `tweaks.json` 即可按最终生效值安全运行：

```html
<script>
  const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
    "accentColor": "#D97757",
    "menuDurationMs": 240,
    "radius": 12
  }/*EDITMODE-END*/;
</script>
```

2. **Agent 迭代与用户手调的完整状态转移（`reconcileAgentTweakUpdate`）**：
   - **用户在 Tweaks 面板调节（`PATCH .../editmode` `{ op: 'set', edits }`）**：仅更新 `userOverrides`（若调回与 `designDefaults[k]` 相等则自动移除 `userOverrides[k]`）并重算写回 HTML `effectiveValues`。
   - **Agent 更新设计（`upsert_artifact`，默认 `preserveEditModeTweaks: true`）**：
     - 新 `EDITMODE` 中已删除的键从 `designDefaults` 与 `userOverrides` 同步清理；
     - 无 `userOverrides` 的键直接跟随新稿更新 `designDefaults` 与 `effectiveValues`；
     - 存在 `userOverrides` 的键：若 Agent 仅原样带回此前读到的 `prevEffectiveInHtml[k]` 且未传 `explicitDesignDefaults`，保持原 `designDefaults[k]` 与 `userOverrides[k]` 不变；若 Agent 写入了不同于 `prevEffectiveInHtml[k]` 的新默认设计值（或通过 `explicitDesignDefaults` 显式传入），当新旧值基本类型兼容（`number` / `string` / `boolean` / `array` / `object`）时更新底层 `designDefaults[k]`（如 `160ms → 200ms`）并保留 `userOverrides[k]`（`240ms`），当同名参数基本类型改变（如 `460` → `"slow"`）时采用新默认设计值（使 `effectiveValues[k]` 与 HTML 保持类型安全）并将旧覆盖值暂存于 `incompatibleOverrides[k]` 供面板提示复核；仅当用户显式要求重置且传入 `preserveEditModeTweaks: false` 时清空 `userOverrides` 与 `incompatibleOverrides`。
   - **单键、全局恢复默认或关闭类型变更提示（`PATCH .../editmode` `{ op: 'reset' | 'dismiss-incompatible', keys?: string[] }`，MCP 亦支持 `op: 'reset-all'`）**：`reset` 从 `userOverrides`（及 `incompatibleOverrides`）移除指定键或全部键，HTML `effectiveValues` 精确回退至最新 `designDefaults`；`dismiss-incompatible` 单独清理已复核的 `incompatibleOverrides` 提示而不影响其余有效 `userOverrides`。
3. **字段级三路并发冲突保护与未冲突字段即时落盘（`409 TWEAK_CONFLICT`）**：
   - `PATCH .../editmode` 可携带 `{ baseUpdatedAt, baseDesignDefaults, baseUserOverrides }`。当磁盘状态自客户端基线后发生变化时执行 `evaluateTweakPatchConflict`：
     - 修改不同且存续的参数直接返回 `200` 自动合并；
     - 同批请求若同时包含未冲突存续参数与冲突/已删除参数，服务端先将**未冲突且仍存在于 `designDefaults` 的安全子集立即持久化**至 `tweaks.json`、`index.html` 与 `manifest`（绝不复活已删除字段，并广播携带 `mutationId` 的 `artifact.updated`），再仅针对冲突/已删除参数返回 HTTP `409` `{ code: 'TWEAK_CONFLICT', conflicts: [{ key, localValue, remoteEffectiveValue, remoteDesignDefault, deleted }], tweakState, updatedAt, appliedKeys? }`；客户端同步保留在途连续拖动编辑并仅由右侧 `TweaksPanel` 针对冲突字段提示「保留我的值 / 采用最新值」或清理已删除参数，确保任一选择下同批未冲突修改均完整保留。

### 2.2 宿主与画板 `iframe` 通信消息

画板运行在 `sandbox="allow-scripts"`（无 `allow-same-origin`）的隔离 `iframe` 中，按以下生命周期通过 `window.postMessage` 与自定义事件通信（外层运行时自动向 `childIframes` 同步转发 `__studio_apply_tweaks`）：

| 方向 | 消息 `type` / 事件 | 载荷（Payload）说明 |
| --- | --- | --- |
| Guest → Host | `__edit_mode_available` | `{ schema?: TweakSchemaMap }`，画板已注册好 `message` 监听且声明了可调参数（可选附带分组、滑块范围、单位 `ms`/`px`、下拉选项 Schema），通知宿主解锁 Tweaks 控件 |
| Host → Guest | `__activate_edit_mode` | 通知画板激活调参面板或辅助编辑态 |
| Host → Guest | `__deactivate_edit_mode` | 通知画板退出调参编辑态 |
| Host → Guest | `__studio_apply_tweaks` / `antielement:tweaks` | 实时推送增量或恢复后的参数键值至主画布及子 `iframe`，免刷帧即时更新 CSS 变量/材质参数 |
| Guest → Host | `__edit_mode_set_keys` | `{ edits: Record<string, unknown> }`，回传画板内控件触发的增量键值并写入三层 `tweaks.json` + `/*EDITMODE-BEGIN*/` |

### 2.3 四种运动情境（`AeMotionContext`）、独立 `window.aeCanvas` 与双层离线动效库

1. **四种运行情境契约（`AeMotionContext`）**：
   - `overview-edit`：画布总览与单页编辑默认态（`<html data-ae-context="overview-edit">` + `.ae-frame-body[data-ae-frame-context="overview-edit"][data-ae-in-viewport="1|0"]`），揭开遮罩后可预演首屏入场并回到稳定态，离屏或拖拽缩放期间暂停循环与后台 `rAF`。
   - `playing`：画布内 `▶ Play`（总览与单页统一建立 `[data-ae-scroll-host="1"]` 原生滚动宿主）及 `FullWindowView`，支持保留表单/筛选/Tweaks 状态的 `↻ Replay`。
   - `static-output`：首页缩略图、PNG、PDF 与剪贴板导出，在 `<head>` 最顶端（早于所有作品 `<script>`）注入 `data-ae-context="static-output"` 与 `window.__AE_STATIC_OUTPUT__ = true`。
   - `standalone`：直接从磁盘打开 `index.html` 或导出独立 HTML/ZIP，脱离 vibit 完整运行并尊重 `prefers-reduced-motion: reduce`。
2. **与第三方动效库完全解耦的 `_vendor/ae-canvas.js`（`window.aeCanvas`）**：
   - **独立按需判定**：只要 HTML 源码引用了 `aeCanvas`、`data-ae-canvas-bridge`、`data-ae-enter`、`data-ae-reveal` 或任意 `data-ae-lib`，Daemon 即独立写入 `artifacts/<id>/_vendor/ae-canvas.js` 并确保 `<head>` 含 `<script data-ae-canvas-bridge="1" src="./_vendor/ae-canvas.js"></script>`（单文件 HTML 导出时自动内联）；纯静态且未引用上述标识的画稿**不生成** `_vendor/` 目录。
   - **标准接口**：`getContext(el?)`、`isStaticOutput(el?)`、`prefersReducedMotion()`、`getScrollHost(el?)`、`observeScrollProgress(el, cb)`、`onEntranceReady(frameOrEl, cb)`、`onReplay(frameOrEl, cb)`（自动标记 `data-ae-replay-managed="1"`）、`replayCss(root, selector?)`、`registerPendingTask(label?)`、`readyAfter(promise, label?)`、`onActiveChange(frameOrEl, cb)` 以及供导出器有界等待的 `window.__aeWaitStaticReady`。
3. **双层离线动效与材质库目录（`VENDOR_LIB_CATALOG`）与零 MCP 上下文膨胀保护**：
   - **Tier 1（`bundled`，随包离线开箱即用）**：
     - `motion`（`<script data-ae-lib="motion"></script>` → `window.Motion`，`MIT` 协议）；
     - `gsap`（`<script data-ae-lib="gsap"></script>` → `window.gsap`，`GSAP Standard No-Charge License`，含公开发版前竞争性工具授权确认门禁，详见 [release.md](../contributing/release.md)）；
     - `paper-shaders`（`<script data-ae-lib="paper-shaders"></script>` → `window.PaperShaders`，**`Apache-2.0` 协议**，随包与导出 `_vendor/THIRD_PARTY_NOTICES.txt` 附完整 Apache-2.0 许可证与 NOTICE）。
   - **Tier 2（`downloadable`，点击确认后 `SHA-256` 校验缓存）**：
     - `three`（`<script data-ae-lib="three"></script>` → `window.THREE`，`three@0.160.0`，`MIT` 协议，约 `~660 KB`，锁定 `sha256: 170c6789f43217c96b3170f4b42fafe135de7f7cd48497a4218f9757ee1d49fa`）；首次引用绝不静默下载，由桌面画布 `MissingVendorLibBanner` 经用户点击下载校验后缓存至 `~/.vibit/cache/vendor-libs/three@0.160.0/` 并通过 WS `vendorLibs.updated` 热刷新。
   - **严格隔离脚本载荷**：`ArtifactDetail` 与 MCP `get_artifact` **严禁携带任何库脚本源码字符串**，仅返回轻量状态元数据 `vendorLibs?: VendorLibStatus[]`（`id`、`tier`、`version`、`installed`、`approxBytes`、`license`、`sha256?`），且 MCP 层设有显式白名单净化防护；桌面端（Canvas、FullWindow、Home 缩略图、导出器）统一通过独立端点 `GET /api/vendor-libs/:id/script` 按需拉取并内存缓存脚本。

---

## 3. 多态 Artifact 打点批注与锁定规范

- **HTML 单层画布页面标注（`[data-ae-frame]`）**：每个 `kind: "design"` Artifact 内的页面或方案使用 `<section data-ae-frame="<id>" data-title="..." data-note="..." data-width="1440" data-height="900">` 包裹（单页如未显式包裹，单层画布运行时自动包装为 `main` Frame），确保标准 `1440×900`（桌面）或 `390×844`（移动）名义视口比例、清晰文字标注与完整交互预览。
- **同主题同 Artifact 演进与历史画布保护**：针对当前对话内同一设计主题的后续修改、方案衍生变体（如 Option C → C1/C2/C3）、处理批注（`/design-comments`）或用户当前在桌面端打开的同主题产物标签页，直接复用同一 `artifactId`。HTML 画布先用 `inspect_artifact_outline` 定位，按需读取源码，其他产物走对应载荷工具。保留 `meta.refs`、`/*EDITMODE-BEGIN*/` 默认值与 `<style data-ae-overrides="1">` 手动样式覆盖；当开启新对话新页面、创建独立 `design-system` / `palette` / `font` / `icon` / `logo` 产物或面对历史大画布/外部导入画布时创建新 `artifactId`（归属不明确时仅做一次简洁确认，绝不静默篡改未打开的历史画布）。
- **响应式 HTML + 名义画板视口 + Full Window（`Fill` / `Fit`）架构**：
  - **产物源码层**：画板内部采用流式响应式网页布局（`width: 100%` / Flex / Grid），不写死外层固定像素盒子。
  - **画布模式（Canvas）**：外层画板容器按 `data-width` / `data-height` 锁定名义视口尺寸并注入 `container-type: inline-size`；点击 `▶ Play` 后解锁内部点击并为单页原生画板锁定视口高度与 `overflow-y: auto` 滚动宿主（`data-ae-scroll-host="1"`），详见 [画布滚动与播放模式规范](../contributing/canvas-scroll-and-play-mode.md)。
  - **全窗口演示模式（`Open full window`）**：支持 **`Fill` 模式**（`<iframe>` 100% 铺满窗口触发原生响应式排版）与 **`Fit` 模式**（按 `data-width × data-height` 名义视口等比缩放居中）。
- **多态批注锚点（`CommentAnchor`）与条目锁（`ArtifactLocks.items`）**：
  - `locks.json` 结构：`{ frames: string[], elements: LockedElementEntry[], items?: string[] }`——其中 `frames` / `elements` 保护 HTML 画布页面与元素，`items` 保护非网页工作台中的单个字形字符（如 `"Q"`、`"界"`）、单枚图标名（如 `"lucide:calendar"`）、单条色阶/语义色或单个标志版式。
  - `comments.json` 条目结构：
    - `id`：批注唯一标识
    - `artifactId`：所属 Artifact ID
    - `anchor`：`{ kind?: 'element' | 'glyph' | 'icon' | 'swatch' | 'logo-variant', frameId?: string, dcId?: string, selector?: string, itemKey?: string, variantKey?: string, label?: string, xRatio: number, yRatio: number }`（非画布工作台条目锚点默认 `xRatio: 0.5, yRatio: 0.5`）
    - `body`：用户修改意见文本
    - `status`：`open` | `resolved`
    - `createdAt` / `updatedAt`：时间戳
- **待处理队列与多宿主回传闭环**：桌面端（HTML 画布或 `Icon/Font/Palette/Logo/Motion` 原生工作台）提交的批注写入 `artifacts/<id>/comments.json`，桌面端多标签切换实时同步 `PUT /api/studio/context`；MCP App 侧栏按产物 `kind` 渲染 7 类本地化类型徽章与多态锚点摘要，支持一键回传对话或通过 `/design-comments`（Codex `$design-comments`）自动定位并执行多态局部更新。

---

## 4. MCP 工具与多宿主 Skills 契约（Antigravity / Codex）

同一套 **11 个宿主中立设计 Skills** 与共享 MCP Server 同时服务于 Antigravity 插件与 ChatGPT / Codex 原生插件（详见 [ADR-0005](../adr/0005-multi-ai-host-and-codex-plugin-architecture.md)、[ADR-0006](../adr/0006-on-demand-ai-font-forge.md) 与 [ADR-0007](../adr/0007-polymorphic-artifacts-and-opt-in-references.md)）。MCP App 侧栏资源 `ui://antielement/studio-pane.html` 与 `open_studio_pane` 工具同时声明了 Antigravity（`aux_pane` / `global`）与 OpenAI / Codex（`thread` / `global`）双宿主入口，内置 `zh-CN` / `en` 双语 7 类 `ArtifactKind` 类型徽章，并按宿主自动切换斜杠/美元命令前缀（`/design-comments` vs `$design-comments`、`/design-system` vs `$design-system`）。

### 4.1 核心 Skills（11 个）

| Skill 名称 | 核心职责 |
| --- | --- |
| `design-orchestrator` | 多态总控路由：检查 Daemon 状态、活动标签页与关联代码仓 `workspaceMotionProfile`，严格执行 **Explicit Opt-In Design System** 策略（默认不读/不问 DS）、维护 7 类产物归属与 O(1) 分层 `refs[]` 引用关系、分发各专项工作流并守护诚实代码落地契约 |
| `design-system` | 显式命令 `/design-system` · `$design-system`：按需创建/提取独立隔离的 `kind: "design-system"` 产物、组合 Tier 0–2 基础资产 `refs`、为目标画布绑定/解绑 DS 引用，或显式按指定 DS 生成界面 |
| `design-comments` | 显式命令 `/design-comments` · `$design-comments`：自动定位当前活动标签页，按多态 `CommentAnchor`（`element` / `glyph` / `icon` / `swatch` / `logo-variant`）执行手术式局部更新，严守 `frames` / `elements` / `items` 锁并同步保留 `styleOverrides` 与三层 `tweakState.userOverrides` |
| `design-system-extract` | 在用户显式要求或 `/design-system` 路由下扫描代码库（CSS 变量、Tailwind 配置、`DesignSystemTokens.motion` 动效时长/缓动与 `workspaceMotionProfile`、本地字体、组件与 SVG）或品牌说明，产出隔离的结构化 Design System v2 包 |
| `design-options` | 在同一张 `kind: "design"` 画布内并排组织 2–3 个信息架构或交互动效手感显著不同的 `1440px`/`390px` `[data-ae-frame]` 候选方案（接入 `window.aeCanvas` 与三层 Tweaks），供总览/单页 `Play` 实测对比 |
| `frontend-prototype` | 按 Anti-Slop 与起因-结果（Cause-and-Effect）交互动效纪律产出单文件自包含 HTML 画布，接入解耦 `window.aeCanvas` 四情境生命周期、按需 `<script data-ae-lib>` 离线库、三层 `TWEAK_DEFAULTS`（含可选 `schema`）、`data-dc-id` 锚点及诚实无额外依赖代码落地规则 |
| `motion-video` | 使用专用工具创建、编辑和导出 HyperFrames 视频工程，按时间与元素处理批注 |
| `custom-palette` | 创建与审计一等 `kind: "palette"`（Tier 0）色板产物：OKLCH `50–950` 感知均匀色阶、明/暗双主题语义 Token 映射、WCAG AA/AAA 与 APCA `Lc` 对比度校验及跨产物动态变量注入 |
| `custom-font` | 宿主中立的一等 `kind: "font"`（Tier 1）展示字体工坊：基于 SIL OFL 开源骨架通过 3 级多宿主网格重构编译 `.ttf`/`.woff2`，严守 `locks.items` 单字形锁并通过 `refs` 动态注入 `@font-face` |
| `custom-icons` | 创建与演进一等 `kind: "icon"`（Tier 1）图标集产物及兼容项目图标库：多风格网格生成、线宽诊断与候选比选、单图标锁保护，以及 `<span data-ae-icon="@alias/name">` 全或无原子 `423` 锁保护同步 |
| `custom-logo` | 创建与交付一等 `kind: "logo"`（Tier 2）品牌标志产物：高分辨率无 24px 线宽钳制的多色三次贝塞尔矢量化与几何 SVG 精修、5 种 Lockups × 3 种 Colorways 矩阵、`@alias/lockup` 原子同步与含二进制 `favicon.ico` 的 Brand Kit ZIP 导出 |

### 4.2 MCP 资源与多态工具组（Protocol v6）

- **UI 资源**：`ui://antielement/studio-pane.html`（MIME `text/html;profile=mcp-app`，支持 7 类 `ArtifactKind` 本地化类型徽章、关联引用计数、锁定徽章及多态批注回传）
- **模型可见工具**：
  - **健康与项目**：`get_daemon_status`、`list_projects`、`create_project`、`update_project`、`get_project_state`（含只读扫描关联仓 `package.json` 的 `workspaceMotionProfile` 动效依赖探针）、`get_active_artifact`
  - **多态 Artifact 读写、分层引用与原子生命周期**：`get_artifact`（返回 `meta.kind`、`meta.refs`、`meta.summary`、设计画布的 `html`/`editModeDefaults`/三层 `tweakState`/纯元数据 `vendorLibs`/`styleOverrides`、基础资产的结构化 `payload` 或视频工程的入口 HTML，以及对应的 `locks`；**严禁且主动拦截任何 vendor 库脚本正文泄露**）、`upsert_artifact`（仅限 `design` | `design-system`，支持 `preserveEditModeTweaks` 默认 `true` 与可选 `explicitDesignDefaults`）、`upsert_typed_artifact`（读写 `palette` | `font` | `icon` | `logo` 的 `<kind>-artifact.json`、`summary` 与 `refs`）、`update_artifact_refs`（O(1) Tier DAG 校验与绑定更新）、`duplicate_artifact`（整目录/压缩包原子克隆并保留出向 `refs`、`tweaks.json` 与 `_vendor/`）、`move_artifact`（双项目排序锁原子迁移，带引用时 `409` 拦截）、`patch_artifact_source`、`update_canvas_elements`、`patch_artifact_frame`、`patch_artifact_element`、`patch_artifact_editmode`（支持 `op: 'set' | 'reset' | 'reset-all'`、`edits` 与 `keys`，向后兼容仅传 `edits`）、`delete_artifact`（全量活跃+归档反向引用保护）、`open_artifact`（聚焦已打开标签或新开多态工作台标签，不重置当前活跃视口）、`set_canvas_activity`
  - **视频工程**先用 `get_motion_artifact` 读取时间轴和当前版本，更新已有作品时带上 `expectedRevision`。按[视频协议](motion-artifact-and-hyperframes.md)使用 `get_motion_artifact`、`upsert_motion_artifact`、`patch_motion_composition`、`inspect_motion_artifact`、`manage_motion_media`、`render_motion_artifact` 和 `motion_doctor`。
  - **按需设计系统（Opt-In）**：`get_design_system`、`upsert_design_system`、`get_design_system_package`、`get_design_system_file`、`upsert_design_system_package`
  - **基础资产工坊（色板 / 字体 / 图标 / 标志）与关联资产解析**：
    - 关联资产解析：`get_artifact_linked_assets`（解析 `Direct > Transitive DS > Built-in` 有效引用包、色板 CSS 变量、`@font-face` 与 `outdatedRefs`）
    - 字体系统与 `font` 工坊：`list_fonts`、`inject_fonts`、`remove_font`、`prepare_font_grid`、`compile_font_from_grid`、`font_artifact_op`（`prepare` / `compile` / `import-file` / `update-specimen` / `export` / `get`）
    - 图标集与 `icon` 工坊：`list_project_icons`、`prepare_icon_grid`、`compile_icon_grid`、`select_project_icons`、`apply_artifact_icons`、`export_project_icons`、`icon_artifact_op`（`prepare` / `compile` / `select` / `import-svgs` / `import-legacy` / `sync-canvas` / `export` / `list`）
    - 色板 `palette` 与标志 `logo` 工坊：`palette_artifact_op`（`generate-ramp` / `import-tokens` / `contrast` / `export` / `get`）、`logo_artifact_op`（`prepare` / `compile` / `select` / `import-svg` / `sync-canvas` / `export-brand-kit` / `get`）
  - **现有 UI 1:1 捕获与手术式局部改造**：`capture_live_page`、`inspect_artifact_outline`、`inspect_canvas_view`、`patch_artifact_element`
  - **导入、批注与侧栏联动**：`import_claude_bundle`、`list_comments`、`resolve_comment`、`open_studio_pane`
- **App 专用工具（2 个，`_meta.ui.visibility: ["app"]`）**：`app_get_studio_state`、`app_update_comment_status`

---

### 4.3 四类基础资产领域引擎与关联资产解析

字体和图标分别通过 `font_artifact_op` 和 `icon_artifact_op` 操作。`prepare` 和 `compile` 必须使用同一 `projectId`、`artifactId` 和返回的 `jobId`。编译会保存结果，图标候选经 `select` 才生效。`icon_artifact_op` 的 `history` 操作按 `name` 读取并核验版本文件，返回 `versions[]` 供预览和回退。字体 `update-specimen` 同时保存 `fontSize` 与 `waterfallSizes`。旧项目级工具保留兼容用途。

1. **色板引擎（`palette`，Tier 0）**：纯 TypeScript `OKLCH <-> OKLab <-> Linear sRGB <-> Hex` 感知色彩转换，生成 `50..950` 平滑明度/色度曲线色阶，同步计算 WCAG 2.1（`1..21` 比值与 AA/AAA 判定）和 APCA（`Lc` 感知可读性分值），管理 Light / Dark 9 项核心语义 Token（`background`、`surface`、`foreground`、`muted`、`accent`、`border`、`success`、`warning`、`danger`），支持解析与导出 CSS `:root` / `[data-theme="dark"]`、Tailwind v4 `@theme` 及 `tokens.json`。
2. **字体工坊服务（`font`，Tier 1）**：基于 `packages/font-forge` 管理 `font-artifact.json` 与 `files/`（`.woff2`、`.ttf`、`glyphs.json`、`LICENSE-OFL-DERIVED.txt`），支持多批次字形合并（`mergeMode: "auto" | "merge" | "replace"`）并严格保护 `locks.items` 中已锁定的字符（`replace` 触碰锁定字符返回 `423`，`auto`/`merge` 自动保留已锁定基础字形），支持本地字体审计导入与完整 Font Pack ZIP 导出。
3. **图标工坊服务（`icon`，Tier 1）**：管理 `icon-artifact.json`、`versions/` 与 `jobs/`（并提供 `importLegacyProjectIconsToArtifact` 无损迁移旧版 `projects/<id>/icons/`）；支持 `outline | solid | chunky | duotone | clay` 五种风格网格生成、线宽中位数偏差 >10% 告警与 `+addedWidth` 试加粗候选、`expectedRevision` 乐观锁选版/回退、桌面端多 `.svg` 拖拽导入，以及面向下游画布 `<span data-ae-icon="@alias/name">` 的全或无 `423` 锁校验同步。
4. **标志工坊引擎（`logo`，Tier 2）**：复用亚像素轮廓追踪与三次贝塞尔拟合（去除 24px 图标线宽钳制，支持 `1024×1024` 单图或 `2×2` 四候选网格与最多 4 层 k-means 色彩分层矢量化），管理 `mark | wordmark | horizontal | stacked | favicon` 5 类版式 × `full | mono-dark | mono-light` 3 类配色与安全间距比例 `clearspaceRatio`，支持 `<span data-ae-logo="@alias/lockup">` 全或无 `423` 原子同步，以及一键生成包含全套 SVG、`favicon.svg`、内嵌 16×16 & 32×32 PNG 的标准二进制 `favicon.ico`、`apple-touch-icon.png`（180×180）和 `icon-512.png`（512×512）的 Brand Kit ZIP。
5. **关联资产解析器（`linkedAssetsResolver`）**：按 `Direct Ref > Transitive DS Ref > Built-in` 顺序为目标画布实时合成 `<style id="ae-linked-palettes">` 与 `@font-face`（离线导出时转为内联 CSS 与 Base64 Data-URI 字体），并比对 `currentRevision` 与 `lastSyncedRevision` 输出 `outdatedRefs` 供桌面端顶栏提示一键同步上游图标/标志更新。

---

### 4.4 HTML 画布按需编辑与预览

[ADR 0009](../adr/0009-incremental-html-canvas.md)定义长期边界。以下是同版 MCP、Daemon 与桌面端的约定。普通 HTML 设计可按区域更新，设计系统预览仍整页加载。其他类型沿用各自入口。

- `inspect_artifact_outline` 默认传 `compact=true`，无结构搜索时默认一层。结构按 `frameId`、`dcId` 或 `query` 筛选。返回 `updatedAt`、锁、引用、未解决批注、手调和参数摘要。节点上限 80，元素只返回最多 4000 个字符的 `outerHtml`，省略 `innerHtml`。检查 `outlineTruncated`、`element.truncated` 和 `sourceTruncated`，不得将截断的值整段写回。原有 HTTP 大纲默认保持完整，MCP 可显式用 `compact=false`。完整设计仍可通过 `get_artifact` 取得。
- **搜索保存的源码**。`sourceQuery` 默认区分大小写、按字面量搜索 HTML、CSS、模板与脚本，不受结构查询的 `frameId` 限制。可用 `caseSensitive=false` 或 `regex=true`（不包含斜杠，独立线程限时 750 ms）。查询串最多 512 个字符。返回 `sourceMatches`，每条含匹配的行列号、偏移量和片段，默认前后各取最多 180 个字符，也可指定 `contextLines` 为 0 至 8。超长行受单条片段和总字符数限制。
- **按行或偏移读取**。`startLine`、`endLine` 包含首尾，支持与搜索和组件范围组合。行和列从 1 开始，CRLF 计一次换行，`offset` 从 0 开始，`endOffset` 不含末位，列、偏移和长度均按原文 UTF-16 单位计算。范围读取返回 `sourceSlice` 和总行数 `totalLines`。单纯按偏移读取默认 4000 个字符，按行、搜索或按组件默认 12000，`sourceLimit` 最多 12000。匹配和组件的 `maxResults` 默认 8，最多 32。若有 `nextOffset`，原样保留筛选条件并用该值作为下次的 `sourceOffset`。精简元素和源码片段中内嵌 base64 资源被省略，不能写回占位符。仅省略资源或裁短上下文也可能标记 `sourceTruncated`，此时未必有下一页。
- **组件源码**。用 `owner` 查找原生 `template[data-dc-id]` 和同名 `style[data-ae-owner]`、`script[data-ae-owner]`，可用 `include` 数组选择 `template`、`style`、`script`。默认返回 `sourceBlocks`，加 `sourceQuery` 则在相应块内搜索。需要保留交互时，可用一次大纲调用同时传 `frameId`、`dcId`、同名 `owner` 和 `include: ["script"]`。精简结果中的元素标记和相关脚本同时提供给只读取文本的宿主。老稿无标记时用文本搜索定位实际生成处。
- **查看当前画板**。`inspect_canvas_view` 需要可见的桌面设计画布和匹配的 `projectId`、`artifactId`、`frameId`，可传 `expectedUpdatedAt`。按 `dcId` 定位，或用 `textQuery` 忽略大小写查找唯一的可见直接文本或输入框提示语。无自身 ID 时可能返回 `ancestorDcId` 作为线索。返回节点、相对画板的尺寸位置、关键计算样式和子节点，`maxDepth` 默认 1、范围 0 至 3，总计最多 32 个节点。结构化文本不读取表单值或可编辑区输入。运行后出现的节点可能没有对应的静态源码，修改生成代码后应重新打开核对。
- **按需截图**。显式传 `screenshot=true` 才会随节点结果附带 PNG。默认取画板可见部分，也可在 `dcId`、`textQuery`、`rect` 中选一项。`rect` 使用缩放前的画板 CSS 像素，返回 `capture.rect`、实际像素宽高和 `clipped`。截图可能包含区域内的输入内容，只取必要区域，目标和视图未变时复用结果。目标完全在视口外、桌面控件覆盖、切换画布或截图期间位置改变时拒绝。嵌入子文档不支持实时检查。
- **保存后核对**。`update_canvas_elements`、`patch_artifact_element` 和 `patch_artifact_source` 接受可选的 `verify`。指定 `dcId` 或 `textQuery` 中的一项，可附带 `maxDepth`、`screenshot`。前两者沿用写入画板，源码替换还须在 `verify` 内提供 `frameId`。例如批量修改后检查父组件可加 `"verify":{"dcId":"card","screenshot":true}`。省略时不发起额外读取。写入前校验参数，保存失败不查画面。
- **核对结果**。MCP 在写入成功后复用当前画板查询，版本固定为本次保存的 `meta.updatedAt`。一次模型调用包含一次写入和一次本地读取。桌面端在预览落后时最多等约 1 秒，截图还需等画面绘制。检查仍限当前目标，画面变化时拒绝旧结果。保留原写入响应并附带 `verification`，状态 `observed` 表示已读到该版本的节点，可检查 `node.visible`、子节点、计算样式及可选 `capture.clipped`。PNG 单独返回一次。调用方仍须核对内容，点击等行为要另测。状态 `unavailable` 附带 `reason`，表示已保存但未取得画面，只能按需重查，不能因此重复写入。
- **批量修改**。`update_canvas_elements` 需要 `frameId` 和 `expectedUpdatedAt`。同一画板 1 至 32 项 `changes` 各自含 `dcId`，可指定纯文本叶节点的 `text`、内联样式 `style`（如 `{"font-size":"26px"}`）或 `duplicateAs`。全部按同一份源码和锁、手调检查，任一失败整批不写。成功一次保存，支持 `editGroupId`。
- **复制**。`duplicateAs` 指定新标识，副本紧随原件。同行的文字与样式只改副本。返回 `duplicates` 中的组件及 HTML ID 对照，更新内部标签、ARIA、锚点和 `url(#…)` 等引用。不会改写外部 CSS 或脚本中写死的选择器。优先用事件委托并核对原件与副本交互。包含内嵌代码、事件属性、模板、表单、受管理组件或会破坏手调的复制请求会被拒绝。
- `patch_artifact_source` 必须提供 `expectedUpdatedAt` 和 1 至 32 项 `changes: [{before, after}]`。所有原文须在同一个版本中唯一匹配、互不重叠。任一不符或版本过期，整批返回 409。不能绕过锁、手调和 EDITMODE。存在任意画板或元素锁时，改变脚本或样式块会返回 423。结构性修改用 `patch_artifact_element`、`patch_artifact_frame`，参数用 `patch_artifact_editmode`。
- `upsert_artifact`、画板和元素工具兼容可选 `expectedUpdatedAt`。更新已有内容时从大纲获取版本，后续串联每次保存返回的 `meta.updatedAt`。连续的整页、画板、元素或源码写入可传同一 `editGroupId`（1 至 128 个字符）。新建先保存有内容的区域并调用一次 `open_artifact`，继续按区域提交。每步保持可运行，控件和对应行为一起生效。
- `artifact.updated` 可带 `canvasEdit: {baseUpdatedAt, editGroupId?}`。桌面端取回已保存的完整版本，只为版本连续的 HTML 变更保留增量预览和分组撤销。组内只保留首次更新前的撤销点，切换任务、手调或版本断开会结束合并。首次创建产物不属于 HTML 撤销历史。
- 桌面端比较前后源码，针对普通文字、属性、子树和已有样式发送 `__studio_patch_canvas`。沙箱核对目标和旧值，经 MessageChannel 确认。更新等待确认时只保留最新版本。代码、模板、画板结构变化，或目标不符、超时、缺少可靠版本时，重新加载保存的 HTML。重载会重置运行态。

## 5. Local Daemon HTTP + WebSocket API（Protocol v6）

Daemon 默认绑定 `127.0.0.1:47821`（冲突顺延 `47822..47841`，兜底 OS 随机空闲端口），将 `protocolVersion: 6` 发现信息写入 `~/.vibit/daemon.json`、私有控制密钥以 `0o600` 写入 `~/.vibit/daemon-control.json`；`/ws` 端点广播 `projects.updated`、`project.updated`、`designSystem.updated`、`artifact.updated`、`artifact.deleted`、`comments.updated`、`locks.updated`、`fonts.updated`、`vendorLibs.updated`、`mcp.connected`、`mcp.disconnected`、`daemon.replacing`、`agent.activity` 与 `studio.openArtifact` 事件，并原样透传 `X-Antielement-Mutation-Id` 供客户端忽略自身写回响。

### 5.1 服务发现、多进程治理与平滑接管协议

- **启动互斥与防双活（Fail-Closed）**：Electron 桌面端与独立 CLI 启动前均须获取 `~/.vibit/daemon.lock`；锁超时或健康 Daemon 拒绝退出时严禁拉起第二个进程。
- **鉴权优雅停机与在途写排空**：`POST /api/daemon/shutdown` 校验 `X-Antielement-Control-Token`（不匹配返回 `403`），校验通过后广播 `daemon.replacing`、进入 `503` draining 状态、排空所有在途 HTTP 写请求与 `projectLocks` 后再清理自身 `daemon.json` / `daemon-control.json` 并退出；旧无协议进程仅在确认为独立 `antielement-daemon` 时才温和 `SIGTERM`。
- **MCP 多宿主心跳与客户端乐观锁合并**：按 `X-Antielement-Host`、`X-Antielement-Client`、`X-Antielement-Mcp-Instance`、`X-Antielement-Mcp-Pid` 结合 35s TTL 与 PID 存活追踪多宿主连接；桌面端多标签会话在切服重连与后台外部更新时依托 `expectedUpdatedAt`（`409 VERSION_CONFLICT`）安全合并本地未落盘操作与撤销历史。

### 5.2 核心 HTTP 端点契约（Protocol v6）

- **健康、上下文、工作区探针与离线动效库接口**：`GET /healthz`、`POST /api/daemon/shutdown`、`POST /api/mcp/disconnect`、`GET|PUT /api/studio/context`、`GET|PUT /api/studio/activity`、`POST /api/studio/open`、`GET|POST /api/projects`（支持 `?workspacePath=` 跨 Git worktree 自动匹配 `gitCommonDir`）、`GET|PATCH|DELETE /api/projects/:projectId`（`GET` 同步输出只读 `workspaceMotionProfile`）、`GET /api/vendor-libs`（列出 Tier 1/2 动效库目录与本机安装状态）、`GET /api/vendor-libs/:id/script`（按需返回 `ae-canvas` 或 `motion | gsap | paper-shaders | three` 离线脚本文本与 `ETag`，彻底隔离 MCP JSON 载荷）、`POST /api/vendor-libs/:id/install`（触发 Tier 2 `three` 多源下载与强制 `SHA-256` 校验缓存，完成后广播 `vendorLibs.updated`）
- **多态 Artifact 载荷、分层引用与原子生命周期**：
  - `GET|PUT|PATCH|DELETE /api/projects/:projectId/artifacts/:artifactId`（`GET` 对四类基础资产返回 `html: ""` 与 `<kind>-artifact.json` 的 `payload`；视频工程的入口 HTML 保持原样，`editModeDefaults` 为 `null`，不解析画布微调或动效库标记；`PUT` 及局部 HTML 写接口对非 `'design' | 'design-system'` 返回 `400 UNSUPPORTED_ARTIFACT_KIND`，且所有写路径无损保留 `meta.refs` / `meta.summary`）
  - `PUT /api/projects/:projectId/artifacts/:artifactId/payload`（创建或更新类型化 `<kind>-artifact.json`、`summary`、`refs` 及基础元数据，强制校验 `meta.locked` `423` 与 `expectedUpdatedAt` `409`）
  - `PATCH /api/projects/:projectId/artifacts/:artifactId/refs`（执行 O(1) `ARTIFACT_KIND_TIER` 无环、同项目存在性、基数上限与唯一 `alias` 校验，违规返回 `400 INVALID_ARTIFACT_REFERENCE`）
  - `GET /api/projects/:projectId/artifacts/:artifactId/linked-assets`（返回按 `Direct > Transitive DS` 合成的动态色板/字体样式包与 `outdatedRefs`）
  - `POST /api/projects/:projectId/artifacts/:artifactId/{icon-ops,font-ops,palette-ops,logo-ops}`（四类非网页产物的网格准备、编译、选版、导入、画布原子同步与 ZIP/Brand Kit 导出）
  - `GET /api/projects/:projectId/artifacts/:artifactId/files/:fileName`（带安全文件名校验与 `Access-Control-Allow-Origin: *` 的产物内嵌字体/资产二进制服务，兼容沙箱 `Origin: null` `@font-face` 加载）
  - `POST /api/projects/:projectId/artifacts/:artifactId/duplicate`（整目录或 `.zip` 归档原子克隆，重写 `comments.json` `artifactId` 并保留出向 `refs`）
  - `POST /api/projects/:projectId/artifacts/:artifactId/move`（按排序后 `[sourceProjectId, targetProjectId]` 加双项目锁；存在出向或入向引用时返回 `409 ARTIFACT_HAS_REFERENCES`，否则完整迁移全部子目录）
  - `POST /api/projects/:projectId/artifacts/:artifactId/archive` / `unarchive`（普通产物校验 `256 MiB` 与 `2000` 文件上限，视频使用[独立流式归档配额](motion-artifact-and-hyperframes.md)；`delete` 与 `archive` 均全量扫描活跃及已归档产物的入向 `refs`，被引用时返回 `409 ARTIFACT_REFERENCED_BY_OTHERS`）
  - `GET /api/projects/:projectId/artifacts/:artifactId/raw`、`PATCH .../frames/:frameId`、`PATCH .../editmode`（支持三层 `{ op?: 'set' | 'reset', edits?, keys?, baseUpdatedAt?, baseDesignDefaults?, baseUserOverrides? }` 与字段级三路 `409 TWEAK_CONFLICT` 校验）
- **按需隔离设计系统与工作区字体**：
  - `GET|PUT /api/projects/:projectId/design-system`、`GET|PUT .../design-system/package`、`GET .../design-system/file`、`GET .../artifacts/:artifactId/design-system`、`PATCH .../artifacts/:artifactId/design-system/tokens`（严格隔离单 DS 锁与 `primaryDesignSystemId` 根同步）
  - `GET|POST /api/projects/:projectId/fonts`、`DELETE .../fonts/:fontId`、`GET .../fonts/files/:fileName`
- **五维 Lock 治理（Design System / Artifact / Frame / Element / Item）**：
  - `GET|PUT /api/projects/:projectId/artifacts/:artifactId/locks`（读写 `frames[]`、`elements[]`、`items[]`；外部 `*-mcp` 客户端修改锁状态一律返回 `403`；锁定目标在全部写/同步/删除接口均触发 `423 Locked` 硬拦截）
- **现有 UI 捕获、大纲检索、元素级局部修改与批注队列**：
  - `GET|PUT /api/studio/trusted-workspaces`、`POST .../artifacts/:artifactId/capture`、`POST .../capture-snapshot`、`GET /capture-client.js`、`GET /capture-picker.js`、`GET .../outline`、`PATCH .../source`、`PATCH .../elements`、`PATCH .../frames/:frameId/elements/:dcId`
  - `POST /api/studio/canvas-view` 供本机 MCP 请求当前画板。Daemon 经 `studio.readCanvasView` 通知桌面端，由有效桌面会话通过 `POST /api/studio/canvas-view/:requestId` 应答。结果和图像仅返回原请求方，不随 WebSocket 广播。
  - `GET|POST /api/projects/:projectId/artifacts/:artifactId/comments`、`PATCH|DELETE .../comments/:commentId`
