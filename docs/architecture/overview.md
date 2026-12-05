# 系统架构总览（Architecture Overview）

> Status: Current
> Last reviewed: 2026-12-05
> Applies to: Established system topology, component boundaries, core data flows, and settled engineering defaults.

## 目的

定义 **Antielement Design** 已确立的整体系统边界、组件所有权与核心运行数据流。协议细节与 JSON Schema 草案见 [Artifact 与协议草案](./artifact-and-protocol.md)。

## 已确立系统拓扑（Established Architecture）

```mermaid
flowchart TB
  subgraph AGY["Antigravity Host"]
    Plugin["AGY Plugin (antielement-design)<br/>skills/ + rules/AGENTS.md + mcp_config.json"]
    MCPApp["AGY 侧边栏轻量画布 (MCP App aux_pane)<br/>快速预览 / app.sendMessage 回传"]
  end

  subgraph Core["Local Core & Artifact Engine"]
    MCP["MCP Server (stdio/HTTP)<br/>薄代理：读写 Artifact / 设计系统 / 批注"]
    Daemon["antielement-design Local Daemon<br/>HTTP API + WebSocket 热更新 + EDITMODE 回写"]
    Store[("Artifact Workspace (~/.antielement-design/projects/&lt;id&gt;/)<br/>DESIGN.md / manifest.json / artifacts/&lt;id&gt;/{index.html, comments.json}")]
  end

  subgraph Desktop["antielement-design 独立桌面应用 (Electron)"]
    Canvas["单层全视口 Artifact 画布<br/>1:1 聚焦 · 平移缩放 · 极简顶栏 + 按需抽屉"]
  end

  Plugin <--> MCP
  MCP <--> Daemon
  Daemon <--> Store
  Daemon <--> Canvas
  MCP -. "ui:// 资源 + app.sendMessage()" .-> MCPApp
```

## 核心组件与职责边界

| 组件 | 运行载体 | 职责范围 | 明确不负责 |
| --- | --- | --- | --- |
| **AGY Plugin** | `~/.gemini/config/plugins/antielement-design/`（或工作区关联） | 提供 `rules/AGENTS.md`（极薄触发规则）、按需加载的 `skills/`（设计范式与流程编排）、`mcp_config.json` 与 `aux_pane` MCP App 入口 | 不直接持有画布状态，不绕过 Daemon 直接篡改锁定的协议字段 |
| **MCP Server** | AGY 拉起的局部进程（`stdio`） | 作为薄代理将 AGY 工具调用转发至 Local Daemon，并暴露 `ui://` 资源给 `aux_pane` MCP App | 不重度持久化业务数据，不承载图形渲染 |
| **Local Daemon & Artifact 引擎** | 本地后台服务（可随 Electron 启动或独立守护） | 管理 `Project → Artifact` 文件读写、维护 `manifest.json` / `comments.json`、执行 `/*EDITMODE-BEGIN*/` 精确源码区间回写、通过 WebSocket 广播变更 | 不直接调用外部 LLM API |
| **Electron 独立桌面应用** | Electron 主进程 + 渲染进程 | 以极简 `42px` 顶栏 + 全视口单层隔离 `iframe` 承载单个 Artifact 大画布（支持单层平移缩放、1:1 原生分辨率聚焦、按需 Tweaks/批注/设计系统抽屉），杜绝双层画布嵌套 | 不内置第二套 LLM 对话框或独立模型 Key 管理 |

## 核心数据流

1. **AI 生成与热更新流**：用户在 Antigravity 发起设计请求 → AGY 激活对应 Skill 并调用 MCP 工具写入 `DESIGN.md` / `manifest.json` / `artifacts/<id>/index.html` → Local Daemon 落盘并通过 WebSocket 通知 Electron 全视口画布即时刷新（同时同步更新 `aux_pane` 预览）。
2. **Tweaks 零延迟调参回写流**：用户在按需展开的 Tweaks 抽屉拖动滑块或改色 → 沙箱 `iframe` 立即在本地 DOM 生效，并通过 `postMessage` 发送 `__edit_mode_set_keys` 增量 delta → Electron 转发至 Local Daemon → Daemon 直接重写磁盘 HTML 文件中 `/*EDITMODE-BEGIN*/ ... /*EDITMODE-END*/` 区间，零 Token 消耗。
3. **画布打点批注闭环流**：用户在单层画布指定元素（基于 `frameId` + `data-dc-id` 等锚点）打点提交批注 → 写入 `artifacts/<id>/comments.json` 待处理队列 → Daemon 通过 WebSocket 同步至 AGY `aux_pane` MCP App → 用户一键触发 `app.sendMessage()` 将批注回传至**当前 AGY 对话**（未打开侧边栏时亦可在对话中由 AGY 调用 MCP `list_comments` 拉取）→ AGY 针对目标区域局部修改代码，经 Daemon 热更新回画布。

## 已收敛工程选型（Settled Defaults）

结合用户确认的产品边界与工程约定，Phase 1 起采用以下默认选型：

1. **Monorepo 与 Electron 工程栈**：采用 `pnpm workspaces` + TypeScript + `electron-vite` + React 构建统一工作区与桌面端。
2. **Local Daemon 发现与托管**：Node/TypeScript 本地后台服务，启动时获取单实例锁并将监听端口与 PID 写入 `~/.antielement-design/daemon.json`，供 Electron 与 AGY MCP Server 共享发现。
3. **Artifact 全局存储**：集中存放于 `~/.antielement-design/projects/<project-id>/`（不污染业务代码仓），通过 `manifest.json` 的可选 `workspacePath` 关联需要读取或交接的本地代码仓。
4. **画布 → AGY 回传闭环**：采用 `comments.json` 待处理队列 + `aux_pane` MCP App 一键 `app.sendMessage()` 回传当前对话（保持上下文连续），并以 MCP `list_comments` 作为未开侧边栏时的拉取兜底。
