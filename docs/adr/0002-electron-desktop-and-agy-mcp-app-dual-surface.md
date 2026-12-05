# ADR 0002: 第一天直接采用 Electron 独立桌面端 + AGY MCP App 轻量入口

> Status: Current
> Last reviewed: 2026-12-04
> Applies to: Client application surface and hosting architecture.

## Status

Accepted

## Context

`antielement-design` 需要承载类似 Claude Design 的无限多画板 Pan/Zoom 画布、多画板隔离 `iframe` 沙箱、实时 Tweaks 调参栏与元素打点批注体验。可选方案包括：

1. 仅先做本地 Web App（浏览器打开），后续再包桌面壳；
2. 仅依赖 Antigravity 侧边栏 `aux_pane` MCP App 承载全部重型画布；
3. 第一天直接使用 **Electron 独立桌面应用** 作为主设计工作室，同时在 AGY 内保留轻量 `aux_pane` MCP App 作为辅助入口，两者共享本地 Daemon 与 Artifact 文件。

AGY 侧边栏空间受限于聊天主窗口尺寸，不适合多画板并排对比；同时用户明确决定主端第一天直接基于 Electron 构建原生桌面体验。

## Decision

第一天即采用 **Electron** 构建 `antielement-design` 独立桌面应用作为主画布载体；同时在 AGY 插件中保留一个轻量 `aux_pane` MCP App，用于对话内快速预览与消息回传联动。两套表面共用同一个本地 Daemon 与本地文件 Artifact 载体，不各自维护状态副本。

## Consequences

- **正向收益**：独立桌面窗口具备完整的画布视口、多画板并排对比空间、系统级文件/进程集成能力，从首版起即可打磨原生桌面交互。
- **额外成本**：Phase 1 需要搭建 Electron 主进程/预加载/渲染进程构建链与本地 Daemon 生命周期管理。
- **约束**：Electron 窗口内的画板预览仍须强制使用隔离 `iframe` 沙箱渲染生成物，禁止赋予生成 HTML 访问 Node/Electron IPC 的权限。
