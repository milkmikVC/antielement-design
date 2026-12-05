# 阶段路线图（Roadmap）

> Status: Current
> Last reviewed: 2026-12-04
> Applies to: Intended implementation phasing and priorities for antielement-design.

## 当前阶段

项目已完成 **Phase 1（MVP 核心黄金闭环：Phase 1.1–1.4 全部完成）**，可在 Electron 桌面端与 AGY 插件间运行完整闭环；后续可进入 Phase 2 扩展能力或继续打磨前端体验。

## 排期原则

- 优先跑通“AGY 发起设计 → Daemon 写入 Artifact → Electron 无限画布实时预览 → Tweaks 调参回写 / 打点批注回传 AGY 局部修改”的核心黄金闭环。
- 架构细节与决策沉淀在 `docs/architecture/` 与 `docs/adr/`，本文件仅表达实施顺序与范围取舍。

## 阶段规划

| 阶段 / 模块 | Status | 目标与包含范围 | 明确暂缓项 |
| --- | --- | --- | --- |
| **基线：文档治理与调研/架构确立** | Shipped | 引入 `repo-docs-skills`、沉淀调研结论、确立核心产品原则与 4 份 ADR | — |
| **Phase 1.1：Monorepo 工程骨架** | Shipped | pnpm workspaces 目录划分（`apps/desktop`、`packages/daemon`、`packages/shared`、`plugin/`）、TS/Build/Vitest 基础配置 | 安装器签名与自动更新 |
| **Phase 1.2：Local Daemon & Artifact 引擎** | Shipped | 本地 HTTP + WebSocket 服务、Artifact 目录初始化与读写、`/*EDITMODE-BEGIN*/` 源码区间并发安全回写、`comments.json` 持久化 | 多版本可视化 Diff 计算 |
| **Phase 1.3：Electron 独立应用（核心画布）** | Shipped | 无限画布 Pan/Zoom、多画板隔离 `iframe` 沙箱、Tweaks 调参面板与 `/*EDITMODE-BEGIN*/` 回写、元素打点内联批注、`DESIGN.md` 编辑与 WS 热更新 | 内置第二套 LLM 聊天框（已由 ADR-0003 明确排除） |
| **Phase 1.4：AGY 插件（核心闭环）** | Shipped | `plugin.json`、完整薄代理 MCP Server（13 个模型工具 + 3 个 App 工具）、4 个核心 Skills（`design-orchestrator` / `design-system-extract` / `design-options` / `frontend-prototype`）、`aux_pane` / `global` 单文件 MCP App 与一键回传闭环 | 扩展媒介 Skills |
| **Phase 2.1：版本快照与 Handoff 交付** | Deferred | `versions/` 快照浏览与可视化 Diff、Handoff Bundle 打包与 `design-handoff` 生产代码转译 Skill | — |
| **Phase 2.2：多媒介导出与扩展 Skills** | Deferred | PPTX / PDF / 视频导出，以及 `wireframe`、`flier`、`make-a-doc`、`animated-video`、`3d-object` 等垂类 Skills | — |
