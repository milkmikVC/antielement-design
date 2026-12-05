# ADR 0004: 以独立本地文件目录作为 Artifact 载体并采用 EDITMODE/postMessage 协议

> Status: Current
> Last reviewed: 2026-12-05
> Applies to: Artifact persistence model, design system contract, and canvas-host live-tweak protocol.

## Status

Accepted

## Context

若仅靠聊天文本流或内存态保存生成物，AI 在多轮修改时极易发生上下文退化与整页重写，且用户在画布上调好的间距、色彩等微调无法保留到最终代码交接。参考 Claude Design 逆向分析与 `nexu-io/open-design`、`plannotator/artifact-server` 的工程实践，本地独立文件存储与源码区间回写协议能够彻底解耦“高耗能结构生成”与“零延迟视觉微调”。

## Decision

1. **文件目录即 Artifact 一等载体**：所有设计项目集中持久化在全局目录 `~/.antielement-design/projects/<project-id>/` 下（不污染业务代码仓库），每个项目包含 `DESIGN.md`、`manifest.json`（含 `artifacts` 列表及可选 `workspacePath`）、`artifacts/<artifact-id>/{index.html, comments.json}`、`versions/` 与 `assets/`。每个 Artifact 本身即是一张完整的单层大画布：每个 `[data-ae-frame]` 内部以流式响应式 HTML 编写，同时通过 `data-width` / `data-height` 声明名义视口（如 `1440×900` / `390×844`），供画布按名义视口排版预览，并在 `Open full window` 下按真实视口支持 `Fill`（全屏流式铺满）与 `Fit`（按名义视口等比缩放），由 Local Daemon 统一管理并发事件并供 AGY MCP 与 Electron 桌面端共同读写。
2. **双层 `DESIGN.md` 契约**：统一以“YAML 结构化 Tokens + Markdown 审美哲学/禁忌”作为设计系统载体，要求设计生成 Skills 在输出 Artifact 前优先读取或提取该文件。
3. **Tweaks 源码区间回写协议**：采纳在 Artifact HTML 源码内声明 `/*EDITMODE-BEGIN*/ ... /*EDITMODE-END*/` 配置块，配合单层隔离 `iframe` 与宿主之间的 `window.postMessage` 协议（`__edit_mode_available` / `__activate_edit_mode` / `__deactivate_edit_mode` / `__edit_mode_set_keys`），由 Local Daemon 直接重写源码区间以实现零 Token 消耗的持久化微调。
4. **单层画布打点批注锚定**：关键元素使用 `data-dc-id`（结合所属 `frameId`、选择器与归一化坐标兜底）承载内联批注，持久化至 `artifacts/<artifact-id>/comments.json` 以支持局部精准修改。

## Consequences

- **正向收益**：所有设计产出默认与业务代码仓 Git 历史隔离，不污染业务仓库，同时仍为纯文件结构，随时可备份、跨项目复用或按需导出；微调零延迟且直接沉淀进 HTML 源码，后续 Handoff 可直接读取最新参数。
- **约束**：生成端（AGY `frontend-prototype` 等 Skills）必须遵守 `/*EDITMODE-BEGIN*/` 与 `data-dc-id` 注入规范；Daemon 必须对源码区间替换做严格边界校验，防止误破坏同文件其他 JS 代码。
