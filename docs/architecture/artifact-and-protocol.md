# Artifact 载体与通信协议

> Status: Current
> Last reviewed: 2026-12-17
> Applies to: File layout, DESIGN.md format, EDITMODE/postMessage protocol, inline comment schema, 4-layer Lock contracts, compressed Artifact archive storage, live page capture & surgical Tailwind patching, on-demand font and icon generation, multi-host Daemon governance (Protocol v4), and MCP/Skill contracts.

> [!NOTE]
> 本文件规范已在 Phase 1.1–1.4 全部随代码实现与端到端测试验证落地，状态由 `Draft` 转正为 `Current`。

---

## 1. Project → Artifact 目录契约

每个设计项目集中存放在全局 `~/.antielement-design/projects/<project-id>/` 目录下（`manifest.json` 可选携带 `workspacePath` 关联本地业务代码仓）。全局 `~/.antielement-design/` 根目录同时承载以下运行时与多宿主插件状态：

- `daemon.json`：公开的 Daemon 服务发现文件（`host`、`port`、`pid`、`version`、`protocolVersion`、`instanceId`、`mode`、`startedAt`；**绝不包含任何控制密钥**）。
- `daemon-control.json`（POSIX `0o600` 权限）：本地私有控制密钥（`pid`、`instanceId`、`controlToken`），仅由同机 Daemon 启动方与桌面端主进程读取，永不暴露给 MCP Server 或 AI 宿主。
- `daemon.lock`：单实例启动互斥锁，避免多窗口或并发 CLI 启动导致双 Daemon 分裂。
- `runtime/`：宿主无关的共享 MCP Server 运行时与稳定 Node 启动器（由 Antigravity / Codex 插件共同引用，避免应用更新后硬编码路径失效）。
- `codex-marketplace/`：本地 Codex 插件市场源（供 `codex plugin marketplace add` / `codex plugin add` 安装与升级，零侵入 `~/.codex/AGENTS.md`）。

项目内的每个 **Artifact** 本身就是一张完整的单层画布：

```text
~/.antielement-design/projects/<project-id>/
├── DESIGN.md                    # 项目设计系统（YAML tokens + Markdown 审美规范与禁忌）
├── design-system/               # 可选：项目级结构化 Design System v2 包（ae-ds-package.json、tokens.json、tokens.css、README.md、components/、assets/、fonts/）
├── fonts/                       # 可选：项目级工作区候选字体（fonts.json 清单 + .woff2/.woff/.ttf/.otf 二进制字体）
├── icons/                       # 可选的图标清单、任务、版本和导出文件
├── manifest.json                # 项目元数据与 artifacts[] 列表（含可选 workspacePath）
├── artifacts/
│   └── <artifact-id>/
│       ├── index.html           # 自包含可运行单层画布源码（含 [data-ae-frame]、EDITMODE 与 data-dc-id）
│       ├── comments.json        # 当前 Artifact 的打点内联批注集合
│       ├── locks.json           # 当前 Artifact 的页面（frames[]）与元素（elements[]）锁定集合
│       ├── fonts/               # 可选：单画稿级工作区候选字体（fonts.json + 字体文件）
│       └── design-system/       # 可选：当前 Design System Artifact 的结构化 v2 包（支持同项目多套 DS 并存）
├── archives/
│   └── <artifact-id>.zip        # 已归档 Artifact 的整目录压缩包（归档时删除原展开目录与缩略图缓存，恢复时原子解压还原）
├── versions/                    # 轻量快照目录（Phase 2 深化可视化 Diff）
└── assets/                      # 本地图片、图标等静态资源
```

### `DESIGN.md` 双层结构约定

- **YAML Front-matter（机器可读 Tokens）**：定义主辅色板（推荐 `oklch()` / hex）、字体家族与字阶、间距基数、圆角、阴影及断点。
- **Markdown 正文（Agent 审美指南）**：描述视觉风格方向、信息密度原则、组件组合习惯以及明确禁止的模板化写法（Do's / Don'ts）。

---

## 2. `/*EDITMODE-BEGIN*/` 与 `postMessage` 协议

### 2.1 源码内嵌约定

所有支持 Tweaks 的 `artifacts/<id>/index.html` 在脚本初始化处按约定声明可控参数块：

```html
<script>
  const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
    "accentColor": "#D97757",
    "density": "comfortable",
    "radius": 8
  }/*EDITMODE-END*/;
</script>
```

### 2.2 宿主与画板 `iframe` 通信消息

画板运行在 `sandbox="allow-scripts"`（无 `allow-same-origin`）的隔离 `iframe` 中，按以下生命周期通过 `window.postMessage` 通信：

| 方向 | 消息 `type` | 载荷（Payload）说明 |
| --- | --- | --- |
| Guest → Host | `__edit_mode_available` | 画板已注册好 `message` 监听且声明了可调参数，通知宿主解锁 Edit / Tweaks 控件 |
| Host → Guest | `__activate_edit_mode` | 通知画板激活调参面板或辅助编辑态 |
| Host → Guest | `__deactivate_edit_mode` | 通知画板退出调参编辑态 |
| Guest → Host | `__edit_mode_set_keys` | `{ edits: Record<string, unknown> }`，仅回传发生变化的增量键值，由 Daemon 合并写回 `/*EDITMODE-BEGIN*/ ... /*EDITMODE-END*/` |

---

## 3. 单层画布打点批注规范

- **页面/方案标注（`[data-ae-frame]`）**：每个 Artifact 内的页面或方案使用 `<section data-ae-frame="<id>" data-title="..." data-note="..." data-width="1440" data-height="900">` 包裹（单页网页如未显式包裹，单层画布运行时会自动包装为 `main` Frame），确保标准 `1440×900`（桌面）或 `390×844`（移动）名义视口比例、清晰文字标注与完整交互预览。
- **同主题同 Artifact 演进约定**：针对同一设计主题或功能流程的后续修改、方案微调/衍生变体或新增关联页面，默认复用同一个 `artifactId`——先调用 `get_artifact` 读取磁盘最新源码，在原 `[data-ae-frame]` 上局部更新或追加新的 `<section data-ae-frame>` 画板（同时保留未改动画板与用户已调节的 `/*EDITMODE-BEGIN*/` 默认值），再写回同一 `artifactId`；仅在切换至无关设计主题、单独维护 `kind: "design-system"` 规范，或用户明确要求新建独立 Artifact 时才创建新的 `artifactId`。
- **响应式 HTML + 名义画板视口 + Full Window（`Fill` / `Fit`）架构**：
  - **产物源码层**：画板内部采用流式响应式网页布局（`width: 100%` / Flex / Grid），不写死外层固定像素盒子。
  - **画布模式（Canvas）**：外层画板容器按 `data-width` / `data-height` 锁定名义视口尺寸（默认 `1440×900` 或 `390×844`），并注入 `container-type: inline-size` 以隔离多画板容器宽度；画板默认锁定交互，点击 `▶ Play` 后解锁内部点击，并为单页原生画板锁定视口高度与 `overflow-y: auto` 滚动宿主（`data-ae-scroll-host="1"`），详见 [画布滚动与播放模式规范](../contributing/canvas-scroll-and-play-mode.md)。
  - **全窗口演示模式（`Open full window`）**：隔离渲染目标 `[data-ae-frame]`，并在宿主组件 `FullWindowView` 层直接以真实 `<iframe>` 视口切换两种浏览方式——**`Fill` 模式**让 `<iframe>` 100% 铺满当前窗口触发原生响应式排版；**`Fit` 模式**按名义宽高（`data-width × data-height`）固定 `<iframe>` 视口，再按窗口可用宽高共同等比缩放居中呈现。
- **元素锚定**：关键交互区域与容器元素建议附带稳定 `data-dc-id` 属性；若缺少 `data-dc-id`，画布运行时自动回退记录相对所属 Frame 的 CSS 选择器路径及归一化坐标。
- **待处理队列与回传闭环**：Electron 提交的批注先以 `status: "open"` 写入 `artifacts/<id>/comments.json` 队列并经 Daemon WebSocket 推至 AGY `aux_pane` MCP App，同时 Electron 会通过 `PUT /api/studio/context` 实时同步当前打开的 `projectId / artifactId / frameId`；用户既可在 `aux_pane` 一键通过 `app.sendMessage()` 送回当前对话，也可在任意对话直接输入 `/design-comments` 触发 `design-comments` 技能，经 MCP `get_active_artifact` 自动定位当前画布并批处理未解决批注。
- **`comments.json` 条目结构**：
  - `id`：批注唯一标识
  - `artifactId`：所属 Artifact ID
  - `anchor`：`{ frameId?: string, dcId?: string, selector?: string, xRatio: number, yRatio: number }`
  - `body`：用户修改意见文本
  - `status`：`open` | `resolved`
  - `createdAt` / `updatedAt`：时间戳

---

## 4. MCP 工具与多宿主 Skills 契约（Antigravity / Codex）

同一套 7 个设计 Skills 与共享 MCP Server 同时服务于 Antigravity 插件与 ChatGPT / Codex 原生插件（详见 [ADR-0005](../adr/0005-multi-ai-host-and-codex-plugin-architecture.md) 与 [ADR-0006](../adr/0006-on-demand-ai-font-forge.md)）。MCP App 侧栏资源 `ui://antielement/studio-pane.html` 与 `open_studio_pane` 工具同时声明了 Antigravity（`_meta["com.google.antigravity/ui"]`: `aux_pane` / `global`）与 OpenAI / Codex（`_meta["openai/ui"]`: `thread` / `global`）双宿主入口，并按宿主自动切换批注指令前缀（`/design-comments` 与 `$design-comments`）；Codex 插件通过 `ANTIELEMENT_CLIENT=codex`（或 `--client codex`）标识自身宿主身份。

### 4.1 核心 Skills（7 个）

| Skill 名称 | 核心职责 |
| --- | --- |
| `design-orchestrator` | 总控路由：检查 Daemon 状态与 `DESIGN.md`、优先定位并复用同主题现有 `artifactId`、路由单层多方案探索或同 Artifact 内就地修改/追加画板，以及执行 `list_comments` → 保留 `EDITMODE` 局部修改 → `resolve_comment` 闭环 |
| `design-comments` | 斜杠命令 `/design-comments`：通过 `get_active_artifact` 自动定位 Electron 当前打开的 Artifact，拉取 open 批注、保留 `EDITMODE` 局部修改、热更新并标记 `resolved` |
| `design-system-extract` | 扫描当前代码库（CSS 变量、Tailwind 配置、组件）或品牌描述，生成并写入双层 `DESIGN.md` |
| `design-options` | 在同一个 Artifact 内并排组织 2–3 个信息架构显著不同的 `1440px`/`390px` `[data-ae-frame]` 候选方案供对比与 1:1 聚焦；后续方案迭代在同一 `artifactId` 内就地修订或追加变体画板 |
| `frontend-prototype` | 按 `DESIGN.md` 与 Anti-Slop 纪律产出单文件自包含 HTML Artifact，强制注入 `[data-ae-frame]`、`TWEAK_DEFAULTS` 区块、`postMessage` 握手、`antielement:tweaks` 监听与 `data-dc-id` 锚点 |
| `custom-font` | 宿主中立的按需 AI 展示字体工坊：基于 SIL OFL 开源骨架通过 `prepare_font_grid` → 宿主参考图重构（Antigravity Nano Banana 3 / Codex 生图工具 / 外部接力与跨宿主共享）→ `compile_font_from_grid` 编译 `.ttf`/`.woff2` 并热注入画布与 `FontPicker` |
| `custom-icons` | 生成、扩充、预览、单枚选版与恢复、按名称应用和导出项目图标 |

### 4.2 Phase 1 MCP 资源与工具组（已实现并验证）

- **UI 资源**：`ui://antielement/studio-pane.html`（MIME `text/html;profile=mcp-app`，由 `esbuild` 打包为单文件 HTML `dist/studio-pane.html`）
- **模型可见工具（36 个）**：
  - 健康与项目：`get_daemon_status`、`list_projects`、`create_project`、`update_project`（补绑或更新 `workspacePath` / `workspacePaths` / `tailwindCssPath`）、`get_project_state`、`get_active_artifact`
  - 设计系统：`get_design_system`、`upsert_design_system`、`get_design_system_package`、`get_design_system_file`、`upsert_design_system_package`
  - 字体系统与字体工坊：`list_fonts`（返回工作区/设计系统字体以及 12 款开箱即用的预置中英精选字体清单，Agent 可直接在 CSS `font-family` 引用预置字体而无需注入）、`inject_fonts`（为额外自定义/品牌字体支持 `project` / `artifact` 作用域注入本地字体路径 `sourcePath`、Base64、`https://` `fontUrl`、`googleFont` 或 `cssUrl`，实时推送至桌面端选字器与画布）、`remove_font`、`prepare_font_grid`（渲染带青/粉定位线的 SIL OFL 骨架网格图并审查外部字体版权）、`compile_font_from_grid`（切格、亚像素贝塞尔矢量化、打包 `.ttf`/`.woff2` + `LICENSE-OFL-DERIVED.txt` 并自动注入工作区）
  - 项目图标见[单枚替换流程](#43-项目图标与单枚替换)，包括 `list_project_icons`、`prepare_icon_grid`、`compile_icon_grid`、`select_project_icons`、`apply_artifact_icons` 和 `export_project_icons`。
  - Artifact 管理与实时状态：`get_artifact`（除源码、`EDITMODE`、批注与锁外，显式解析并返回用户在桌面端手动修改的元素样式覆盖 `styleOverrides`）、`upsert_artifact`、`patch_artifact_frame`（局部替换或追加单个 `[data-ae-frame]` 画板，保留未改动画板、`EDITMODE` 与锁定区域；MCP 写入默认自动保留省略的 `<style data-ae-overrides="1">` 用户手动样式覆盖，除非显式传 `preserveStyleOverrides: false`）、`patch_artifact_editmode`、`delete_artifact`、`open_artifact`（先比对桌面端当前活跃画布，若已在目标 Artifact 则跳过跳转且不重置缩放/平移/视图状态，否则跳转打开目标 Artifact 与可选 `[data-ae-frame]`）、`set_canvas_activity`（向桌面端画布广播 Agent 实时工作进度与目标画板，写操作落盘时自动流转为更新完成动效并支持安全 TTL 自动回收）
  - 现有 UI 1:1 实时捕获与手术式局部改造：`capture_live_page`（零重型依赖原生 CDP 捕获，支持 4 种透明模式：无头隔离直抓、源码驱动 `mockRoutes` + `localStorage` 网络拦截与登录墙自动检测/未拦截 API 诊断、用户已登录浏览器 `127.0.0.1` 回环直推、显式调试端口 `cdpUrl`；自动生成锁定 `baseline` + 可编辑 `proposal` 双画板并在写盘时按 `workspacePath` 静态编译内联 Tailwind v4/v3 CSS）、`inspect_artifact_outline`（支持 `query` 关键字过滤与单元素 `dcId` 精确读取，避免拉取全量捕获 HTML）、`patch_artifact_element`（按 `data-dc-id` 支持 `replace_inner` / `replace_outer` / `insert_before` / `insert_after` / `append` / `prepend` / `remove` 与 class 替换，强制执行四层 Lock 与 `<style data-ae-overrides="1">` 保留并自动重编译项目 Tailwind CSS）
  - 导入与批注联动：`import_claude_bundle`、`list_comments`、`resolve_comment`
  - 侧边栏入口：`open_studio_pane`（同时声明 `com.google.antigravity/ui` 的 `aux_pane`/`global` 与 `openai/ui` 的 `thread`/`global` 入口，关联 `ui://antielement/studio-pane.html`，支持切项目/设计稿、一键唤起桌面端画布与批注回传对话）
- **App 专用工具（2 个，`_meta.ui.visibility: ["app"]`）**：`app_get_studio_state`、`app_update_comment_status`

---

### 4.3 项目图标与单枚替换

`custom-icons` 用宿主的图像编辑能力生成图片。共享 MCP 代理只读取本机指定的生成图，Daemon 负责切格、矢量化、分色、去背和项目写入。所有接口均为 `POST /api/projects/:projectId/icons/<操作>`。项目目录内的 `icons/manifest.json` 记录独立递增的 `revision` 和各名称的 `current`、`previous`、`history`。`jobs/` 保存输入、提示词、候选清单和预览，`versions/` 保存分配唯一 ID 的版本元数据与 SVG 或 PNG，`exports/` 保存导出的 ZIP。

| MCP 工具 | 操作 | 主要参数及效果 |
| --- | --- | --- |
| `list_project_icons` | `list` | 返回项目版本、定稿路径和历史。传 `artifactId` 时还返回画稿的 `updatedAt` 和可识别的图标位置 |
| `prepare_icon_grid` | `prepare` | `style` 可取 `solid`、`outline`、`chunky`、`duotone` 或 `clay`。`cells` 按行传入 1–16 格，黏土图最多 9 格。每格指定 `name`，可加 `brief`、`source`、`versionId`、`reference`。返回 `jobId`、`gridPath`、`prompt` 和准备时的 `revision` |
| `compile_icon_grid` | `compile` | 传 `jobId` 和绝对路径 `imagePath`，代理将不超过 18 MiB 的 PNG/JPEG 转为 `imageBase64`。每次编译都保留独立的候选、大小预览和告警，不自动选用 |
| `select_project_icons` | `select` | `expectedRevision` 与 `changes: [{name, versionId}]`。先核对整批名称、版本归属和文件摘要，再一次写入清单。可重选历史版本或传 `null` 恢复内置图标。已有画稿保持原样 |
| `apply_artifact_icons` | `apply` | `artifactId`、`names`、`expectedRevision`、`expectedUpdatedAt`。更新指定画稿内同名的所有受管位置。沿用画稿写锁和手动样式保护，成功后广播 `artifact.updated` 和 `project.updated` |
| `export_project_icons` | `export` | `expectedRevision`，可选 `names`。打包 1–500 枚定稿、`icons.json` 名称映射及参考图标许可。返回本地 `zipPath` |

- `upsert_artifact` 对空的 `<span data-ae-icon="lucide:calendar"></span>` 或 `i` 标签优先内联项目定稿，再查本地 Lucide / Heroicons。`custom:名称` 使用小写英文、数字和连字符，首次生成可用内置骨架或文字描述。图标随外层字号和颜色变化，双色可通过 `--icon-accent` 换辅色。普通图片、任意 SVG 和非受管内容不会被批量改写。
- 选择与画稿应用是两次独立操作。版本过期返回 409，锁定冲突返回 423。画稿被拒绝时保留已选项目版本和旧画稿，可重新核对后应用。该接口不写入关联的业务代码仓库。
- 同名的多个可编辑格构成候选，`option` 对应预览中的编号，`cell` 对应含参考图的原图格号，均从 1 开始。试加粗版共享同一编号并带 `addedWidth`。`reference: true` 的格子只作参考。
- 线宽比较优先使用同风格参考版本的估算线宽中位数。没有可用版本时，`outline` 可取内置参考图的显式描边宽度中位数（24 单位画布）。`prepare_icon_grid` 返回的 `referenceWeight` 为 0 时跳过比较。整批候选的估算线宽中位数与参考偏差超过 10% 时，`compile_icon_grid` 同时在工具文本和 `warnings` 中提示核对。偏细且需增加不超过 0.5 个设计单位时，额外保留试加粗版本。原版始终可选。

## 5. Local Daemon HTTP + WebSocket API（Protocol v4，已实现并验证）

Daemon 默认绑定 `127.0.0.1:47821`（端口冲突或被系统保留触发 `EADDRINUSE` / `EACCES` 时自动顺延尝试 `47822..47841`，最终兜底使用 OS 随机空闲端口），并将公开发现信息写入 `~/.antielement-design/daemon.json`、将私有控制密钥以 `0o600` 写入 `~/.antielement-design/daemon-control.json`；`/ws` 端点广播 `projects.updated`、`project.updated`、`designSystem.updated`、`artifact.updated`、`artifact.deleted`、`comments.updated`、`locks.updated`、`fonts.updated`、`mcp.connected`、`mcp.disconnected`、`daemon.replacing`、`agent.activity` 与 `studio.openArtifact` 事件（新连入的桌面端客户端会立即收到当前未过期的 `agent.activity` 状态）。其中写请求可携带 `X-Antielement-Mutation-Id` 请求头，Daemon 在 `artifact.updated` 与 `designSystem.updated` 事件中原样透传 `mutationId`，供桌面端准确忽略自身发起的保存回响（避免刷新画布与丢失当前选中状态）。

### 5.1 服务发现、多进程治理与平滑接管协议（Protocol v4）

- **启动互斥与防双活（Fail-Closed）**：Electron 桌面端与独立 CLI 启动前均须获取 `~/.antielement-design/daemon.lock`。获取锁超时、或现有健康 Daemon 拒绝退出时，调用方**严禁**绕过锁或并排拉起第二个 Daemon，确保同机同一 `ANTIELEMENT_HOME` 下永不出现双进程并发写盘。
- **鉴权优雅停机与在途写排空**：`POST /api/daemon/shutdown` 校验 `X-Antielement-Control-Token`（与 `daemon-control.json` 比对，拒绝返回 `403` 且不降级发送系统信号）；校验通过后立即广播 `daemon.replacing` 事件、进入 draining 状态（对新写/业务请求返回 `503`，`/healthz` 返回 `draining: true`）、等待所有在途 HTTP 写请求与项目写锁（`projectLocks`）完整提交落盘后，再清理自身 `pid + instanceId` 对应的 `daemon.json` / `daemon-control.json`、释放端口并退出进程。接管方仅在明确收到端口关闭（`ECONNREFUSED`）或新实例接管时判定旧服务已退出，请求超时不误判停机。
- **旧版无协议服务安全边界**：仅当 `/healthz` 明确返回 `protocolVersion < 2` 且匹配 PID、同时进程命令行被确认为独立 `antielement-daemon` 进程（非 `vibit.app` / `vibit.exe`、旧版 `Antielement Design` 或开发态 `Electron` 桌面窗口）时才发送温和 `SIGTERM`；若旧版服务宿主于打开的旧版 Electron 桌面窗口内，则安全拒绝接管并提示用户关闭旧窗口。
- **MCP 身份追踪与安全重试边界**：MCP Server 每次请求均携带 `X-Antielement-Host`（`antigravity` / `codex` / `unknown`）、`X-Antielement-Client`（如 `antigravity-mcp`、`codex-mcp`）、`X-Antielement-Mcp-Instance` 与 `X-Antielement-Mcp-Pid`，Daemon 按 35 秒心跳 TTL（`DEFAULT_MCP_CLIENT_TTL_MS = 35_000`）与进程存活校验实时维护 `mcpHosts` 与 `mcpClients`（返回于 `GET /healthz`），同时按宿主隔离 `agent.activity` 错误清理逻辑。MCP 代理在 Daemon 切换期间仅对发现失败、`503` draining 响应、读请求网络错误及明确的建连前失败（如 `ECONNREFUSED`）自动重连重试；对已建立连接后的写请求断连绝不自动重发，避免重复导入或重复创建。
- **客户端平滑切换与乐观锁合并**：Electron 桌面端将 `/healthz` 存活探测与 `/api/projects` 业务请求严格隔离（业务超时不触发双 Daemon），监听 `daemon.replacing`、WS 断连与 `daemon.json` 变化自动切换目标 Daemon，并在切服期间保留当前画布、撤销栈与未落盘样式操作；重连补存时先拉取远端最新 HTML 合并待保存样式，并携带 `expectedUpdatedAt`（版本冲突返回 `409 VERSION_CONFLICT` 自动重试合并），确保不覆盖外部 AI 宿主刚落盘的内容。

- **健康、多宿主 MCP 在线状态与控制接口**：`GET /healthz`（返回 `service: "antielement-daemon"`、`version`、`protocolVersion`、`instanceId`、`mode`、`mcpLastSeenAt`、`mcpActiveCount`、`mcpHosts` 与 `mcpClients`）、`POST /api/daemon/shutdown`（需 `X-Antielement-Control-Token`）、`POST /api/mcp/disconnect`（MCP 进程退出时主动注销在线状态并广播 `mcp.disconnected`）、`GET|PUT /api/studio/context`、`GET|PUT /api/studio/activity`、`POST /api/studio/open`、`GET|POST /api/projects`（`GET` 支持可选 `?workspacePath=<cwd>` 自动按共享 `gitCommonDir` 跨主仓与所有 Git worktree 匹配绑定项目）、`GET|PATCH|DELETE /api/projects/:projectId`（写入 `workspacePath` / `workspacePaths` 时自动解析并持久化 `gitCommonDir` / `gitRepoRoot`）
- **工作区字体与二进制字体服务**：
  - `GET /api/projects/:projectId/fonts`（可选 `?artifactId=...`，聚合项目级、画稿级与 Design System 字体并附带 `fileUrl`，同时透出 `builtinFonts` 预置中英精选字体目录）
  - `POST /api/projects/:projectId/fonts`（支持 `sourcePath`、`contentBase64`、`fontUrl`、`cssUrl`、`googleFont`，落盘后广播 `fonts.updated`）
  - `DELETE /api/projects/:projectId/fonts/:fontId`（可选 `?scope=&artifactId=`，删除条目与无引用字体文件并广播 `fonts.updated`）
  - `GET /api/projects/:projectId/fonts/files/:fileName`、`GET /api/projects/:projectId/artifacts/:artifactId/fonts/files/:fileName`、`GET /api/projects/:projectId/design-system/fonts/files/:fileName`（返回字体二进制并附带 `Access-Control-Allow-Origin: *` 与长缓存头）
- **设计系统**：`GET|PUT /api/projects/:projectId/design-system`、`GET|PUT /api/projects/:projectId/design-system/package`、`GET /api/projects/:projectId/design-system/file`、`GET /api/projects/:projectId/artifacts/:artifactId/design-system`、`PATCH /api/projects/:projectId/artifacts/:artifactId/design-system/tokens`
- **Artifact 与 EDITMODE / Frame 局部回写**：
  - `GET|PUT|PATCH|DELETE /api/projects/:projectId/artifacts/:artifactId`
  - `POST /api/projects/:projectId/artifacts/:artifactId/archive` / `POST /api/projects/:projectId/artifacts/:artifactId/unarchive`（归档将 `artifacts/<id>/` 整目录打包压缩为 `archives/<id>.zip`，写入 `manifest.json` 归档元数据与体积统计并清理展开目录及 `~/.antielement-design/cache/thumbnails/` 缩略图缓存；已锁定 Artifact 返回 `423`，已归档 Artifact 在读写/打开/批注/锁接口返回 `409`，取消归档时原子解压还原全部文件并删除压缩包）
  - `GET /api/projects/:projectId/artifacts/:artifactId/raw`（返回 `text/html` 与严格沙箱 CSP 头）
  - `PATCH /api/projects/:projectId/artifacts/:artifactId/frames/:frameId`（受每项目异步互斥锁与 DOM 锁校验保护，支持 `createIfMissing` 追加画板）
  - `PATCH /api/projects/:projectId/artifacts/:artifactId/editmode`（受每项目异步互斥锁与原子写保护）
- **四层 Lock 治理（Design System / Artifact / Frame / Element）**：
  - `GET|PUT /api/projects/:projectId/artifacts/:artifactId/locks`（读写 `locks.json` 中的 `frames[]` 与 `elements[]`；任何外部 MCP 客户端 `X-Antielement-Client: *-mcp` 如 `antigravity-mcp` / `codex-mcp` 修改锁状态及 `manifest.designSystemLocked` / `meta.locked` 会被 `403` 拒绝）
  - 锁定拦截：被锁定的 Design System（`manifest.designSystemLocked` / DS Artifact `locked`）、Artifact（`meta.locked`）、Frame 或 Element 在所有写接口（含 `PUT /artifacts/:id`、`PATCH /frames/:frameId`、`PATCH /editmode`、`DELETE`、`POST /comments` 及 DS 写接口）均触发 `423 Locked` 硬拦截；元素锁在画布交互层禁止选中内部子元素，但保留元素自身可选中与一键解锁
- **现有 UI 捕获、大纲检索、元素级局部修改与浏览器回环推送**：
  - `GET|PUT /api/studio/trusted-workspaces`（读写 `~/.antielement-design/settings.json` 中的 `trustedWorkspaces` 与 `deniedWorkspaces`；任何携带浏览器 `Origin` 的请求必须提供桌面端每会话凭证 `X-Antielement-Token`，`X-Antielement-Client: antigravity-mcp` 的 `PUT` 会被 `403` 拒绝；支持最深路径优先，允许在已授权父目录下单独撤销子目录授权）
  - `POST /api/projects/:projectId/artifacts/:artifactId/capture`（隔离无头 CDP 或 `cdpUrl` 捕获，支持 `mockRoutes` / `localStorage` / `cookies` / `allowAuthPage` / `onConflict`，生成锁定 `baseline` + 可编辑 `proposal`；对复用 `cdpUrl` 的捕获按浏览器实例标识（CDP browser UUID / 回环端点）串行排队，并按精确 `(name, domain, path, partitionKey)` 与原始键值在 `finally` 还原浏览器状态；仅当关联工作区及全部传递样式/模块依赖均已在桌面端显式授权且未被子目录撤权时，才在隔离子进程中静态编译内联 Tailwind CSS，未授权或已撤权路径跳过编译并附带清晰警告；检测到登录墙默认中止并返回 `authRequired: true` 与 `networkDiagnostics.unmockedApiRequests`）
  - `POST /api/projects/:projectId/artifacts/:artifactId/capture-snapshot`（接收浏览器回环推送的已序列化快照，默认 `onConflict: "unique"` 保护已有/已锁定画布，不可信跨源请求强制 `onConflict: "unique"`；可选 `openInStudio: true` 推送后自动广播 `studio.openArtifact` 打开桌面画布）
  - `GET /capture-client.js`（DevTools Console 轻量回环捕获辅助脚本 `window.__aeCaptureToStudio(...)` / 别名 `window.__antielementCapture(...)`，默认传 `openInStudio: true` 与 `onConflict: "unique"`）与 `GET /capture-picker.js`（一键书签 Shadow-DOM 浮动选择面板脚本，带 `[data-ae-ignore="1"]` 防自捕获并默认 `onConflict: "unique"`）
  - `GET /api/projects/:projectId/artifacts/:artifactId/outline`（支持 `?frameId=&dcId=&query=&maxDepth=` 低 Token 大纲与单元素外层 HTML 检索）
  - `PATCH /api/projects/:projectId/artifacts/:artifactId/frames/:frameId/elements/:dcId`（受每项目异步互斥锁与四层 Lock 校验保护的元素级局部修改，写入前自动解码 HTML 实体类名；若工作区已在桌面端授权编译，则静态编译内联 `<style id="ae-workspace-tailwind" data-ae-tailwind="1">`，且去重仅在声明与变量可证明完全等价时移除捕获样式表，确保锁定基线不发生样式漂移）
  - **配套最小权限开源浏览器扩展**（`packages/browser-extension/`）：MV3 架构，仅申请 `["activeTab", "scripting"]` 与 `host_permissions: ["http://127.0.0.1/*"]`，支持绕过 HTTPS 混合内容与严格页面 CSP 将任意已登录标签页 1:1 推送到本机 Daemon。
- **批注队列**：`GET|POST /api/projects/:projectId/artifacts/:artifactId/comments`、`PATCH|DELETE /api/projects/:projectId/artifacts/:artifactId/comments/:commentId`
