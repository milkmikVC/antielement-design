# 系统架构总览（Architecture Overview）

> Status: Current
> Last reviewed: 2026-12-31
> Applies to: Established system topology, component boundaries, core data flows, and settled engineering defaults.

## 目的

定义 **vibit** 已确立的整体系统边界、组件所有权与核心运行数据流。协议细节与 JSON Schema 草案见 [Artifact 与协议草案](./artifact-and-protocol.md)。

## 已确立系统拓扑（Established Architecture）

```mermaid
flowchart TB
  subgraph Hosts["External AI Hosts (Equal Peers)"]
    AGY["Antigravity Host<br/>AGY Plugin (skills + rules + mcp_config.json)<br/>+ aux_pane MCP App"]
    Codex["ChatGPT / Codex Host (App · CLI · IDE)<br/>Codex Plugin (.codex-plugin + .mcp.json + skills)<br/>~/.antielement-design/codex-marketplace/"]
  end

  subgraph Core["Local Core & Artifact Engine"]
    MCP["Shared MCP Server Runtime (~/.antielement-design/runtime/)<br/>stdio 薄代理 (--client antigravity | codex)"]
    Daemon["antielement-design Local Daemon<br/>HTTP API + 按宿主追踪 + WebSocket 热更新 + EDITMODE 回写"]
    Store[("Artifact Workspace (~/.antielement-design/projects/&lt;id&gt;/)<br/>DESIGN.md / manifest.json / artifacts/&lt;id&gt;/{index.html, comments.json}")]
  end

  subgraph Desktop["antielement-design 独立桌面应用 (Electron)"]
    Canvas["单层全视口 Artifact 画布<br/>1:1 聚焦 · 平移缩放 · 极简顶栏 + 按需抽屉 + 一键复制批注 Prompt"]
  end

  AGY <--> MCP
  Codex <--> MCP
  MCP <--> Daemon
  Daemon <--> Store
  Daemon <--> Canvas
```

## 核心组件与职责边界

| 组件 | 运行载体 | 职责范围 | 明确不负责 |
| --- | --- | --- | --- |
| **AI Host Plugins（AGY & Codex）** | AGY：`~/.gemini/config/plugins/antielement-design/`<br/>Codex：本地 Marketplace `~/.antielement-design/codex-marketplace/` → `~/.codex/plugins/cache/` | 复用同一份宿主中立的 `skills/`（5 套设计工作流）与图标资产；AGY 提供 `rules/AGENTS.md` 与 `aux_pane` 入口，Codex 通过 `.codex-plugin/plugin.json` 描述路由与 `.mcp.json`（含 `env_vars` 白名单）接入 | 不直接持有画布状态，不绕过 Daemon 篡改锁定字段，不污染用户 `~/.codex/AGENTS.md` 或 `~/.agents/skills/` |
| **Shared MCP Server Runtime** | 宿主按需或常驻拉起的本地 `stdio` 进程（共享运行时 `~/.antielement-design/runtime/`） | 作为薄代理将工具调用转发至 Local Daemon，按 `--client antigravity\|codex` 上报宿主身份，并为支持的宿主暴露 `ui://` 资源 | 不重度持久化业务数据，不承载图形渲染 |
| **Local Daemon & Artifact 引擎** | 本地后台服务（随 Electron 启动或独立守护） | 管理 `Project → Artifact` 文件读写、维护 `manifest.json` / `comments.json` / `locks.json`、执行 `/*EDITMODE-BEGIN*/` 精确回写、按宿主追踪 MCP 活跃状态与 `agent.activity` 并广播 WS 事件 | 不直接调用外部 LLM API |
| **项目图标** | `packages/icon-forge` 与 Daemon 的 `iconForgeService` | 宿主提供图像生成能力，本地复用网格检测与矢量化。候选、选定版本和画稿应用分开保存，画稿内联图标以保持可独立打开。详见[图标协议](./artifact-and-protocol.md#43-项目图标与单枚替换)。 |
| **Electron 独立桌面应用** | Electron 主进程 + 渲染进程 | 承载单层全视口 Artifact 画布、双宿主接入中心（一键安装/同步/卸载 AGY 与 Codex 插件）、Tweaks/属性/批注抽屉（含一键复制结构化批注 Prompt） | 不内置第二套 LLM 对话框或独立模型 Key 管理 |

### HTML 预览的进程边界

工作台与交互式预览使用不同的渲染进程。Chromium 按沙箱文档隔离，普通画板仍共享一份画布文档。工作台负责检测失去响应的预览，可以直接卸载或重建预览，无需等待故障脚本处理退出消息。详见[预览隔离与恢复](../contributing/canvas-scroll-and-play-mode.md#预览隔离与恢复)。

## 核心数据流

1. **AI 生成与热更新流**：用户在 Antigravity 或 ChatGPT / Codex 发起设计请求 → 激活对应 Skill 并调用 `studio` MCP 工具写入 `DESIGN.md` / `manifest.json` / `artifacts/<id>/index.html` → Local Daemon 落盘、标记 `AgentActivityState.host` 并通过 WebSocket 通知 Electron 全视口画布即时刷新。
2. **Tweaks 零延迟调参回写流**：用户在按需展开的 Tweaks 抽屉拖动滑块或改色 → 沙箱 `iframe` 立即在本地 DOM 生效，并通过 `postMessage` 发送 `__edit_mode_set_keys` 增量 delta → Electron 转发至 Local Daemon → Daemon 直接重写磁盘 HTML 文件中 `/*EDITMODE-BEGIN*/ ... /*EDITMODE-END*/` 区间，零 Token 消耗。
3. **画布打点批注闭环流**：用户在单层画布指定元素（基于 `frameId` + `data-dc-id` 等锚点）打点提交批注 → 写入 `artifacts/<id>/comments.json` 待处理队列 → 用户可通过任一方式回传 AI：① 在 AGY `aux_pane` 一键 `app.sendMessage()` 回传当前对话；② 在桌面端 `NotesDrawer` 点击「复制批注给 AI 处理」一键粘贴到 Codex 或 Antigravity；③ 直接在对话发送 `$design-comments`（Codex）或 `/design-comments`（AGY）由 MCP `get_active_artifact` + `list_comments` 自动拉取并局部修订。

## 已收敛工程选型（Settled Defaults）

结合用户确认的产品边界与工程约定，Phase 1 起采用以下默认选型：

1. **Monorepo 与 Electron 工程栈**：采用 `pnpm workspaces` + TypeScript + `electron-vite` + React 构建统一工作区与桌面端。
2. **Local Daemon 发现与托管**：Node/TypeScript 本地后台服务，启动时获取单实例锁并将监听端口与 PID 写入 `~/.antielement-design/daemon.json`，供 Electron 与 AGY MCP Server 共享发现。
3. **Artifact 全局存储**：集中存放于 `~/.antielement-design/projects/<project-id>/`（不污染业务代码仓），通过 `manifest.json` 的可选 `workspacePath` 关联需要读取或交接的本地代码仓。
4. **画布 → AI Host 回传闭环**：采用 `comments.json` 待处理队列 + 三种互补触发方式：AGY `aux_pane` 一键 `app.sendMessage()`、桌面端 `NotesDrawer` 一键复制结构化批注 Prompt（跨 Codex / AGY 通用），以及 `$design-comments` / `/design-comments` 通过 MCP `get_active_artifact` + `list_comments` 主动拉取。
