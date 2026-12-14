# ADR 0003: 以 Antigravity 作为唯一 AI 大脑（桌面端不内置第二套聊天框）

> Status: Current
> Last reviewed: 2026-12-04
> Applies to: AI orchestration boundary between Antigravity and the standalone Electron studio.

## Status

Accepted（已由 [ADR-0005](./0005-multi-ai-host-and-codex-plugin-architecture.md) 扩展为多外部 AI 宿主平级架构：桌面端仍不内置 LLM 对话框，外部宿主扩展支持 Antigravity 与 ChatGPT / Codex）

## Context

在设计“AGY 插件 + Electron 独立应用”双端形态时，需要明确智能推理与对话交互的归属：

- 方案 A：在 Electron 应用内也嵌入一套完整的 LLM 对话框、模型选择器与 API Key 管理。
- 方案 B：**以 Antigravity 作为唯一 AI 大脑**，Electron 独立应用不内置聊天框，专注可视化呈现、Tweaks 调参、打点批注与直接改字；画布上的结构性修改诉求通过桥接通道直接回传唤醒 Antigravity 执行。

维护第二套对话与 Agent 循环会带来重复的 API Key 配置、割裂的上下文（与用户正在工作的代码仓库脱节）以及双倍的提示词/工具维护成本。

## Decision

确立 **Antigravity 为 `antielement-design` 的唯一 AI 大脑**。Electron 独立桌面端不内置独立 LLM 聊天窗或模型密钥管理；画布仅负责看图对比、零延迟 Tweaks 调参、直接文字微调与元素打点批注。

批注回传采用 **“落盘待处理队列 + AGY `aux_pane` 一键回传当前对话”** 闭环：Electron 提交批注后写入项目 `comments.json` 待处理队列 → Local Daemon 通过 WebSocket 推送更新至 AGY `aux_pane` MCP App → 用户在 `aux_pane` 一键点击触发 `app.sendMessage()`，将批注与锚点上下文直接送入**当前活跃的 AGY 对话**继续迭代（若未打开侧边栏，也可在对话中直接让 AGY 通过 MCP `list_comments` 拉取待处理批注）。

## Consequences

- **正向收益**：设计探索与编码仓库共享同一份 AGY 会话与工具上下文（可直接读源码提取设计系统、直接向工作区写回代码），零重复 API Key 维护成本。
- **约束**：Electron 应用对智能生成与结构级修改强依赖本地 AGY 运行时在线；在未连接 AGY 时仅可浏览与进行本地 Tweaks 调参。
- **为什么不采用 `ConversationService` 直接新开会话**：AGY 本地 `ConversationService.CreateConversation` 会创建新线程而非向当前对话追加消息；采用 `aux_pane` 的 `app.sendMessage()` 可以在同一条设计对话上下文里持续局部迭代，并兼顾 MCP `list_comments` 主动拉取兜底。
