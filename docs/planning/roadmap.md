# 阶段路线图（Roadmap）

> Status: Current
> Last reviewed: 2026-12-28
> Applies to: Intended implementation phasing and priorities for antielement-design.

## 当前阶段

项目已完成 **Phase 1（MVP 核心黄金闭环：Phase 1.1–1.4）** 及多 AI 宿主（Antigravity + Codex）、按需字体/图标工坊与实时页面捕获扩展，当前正在落地 **Phase 1.5：多态 6 类 Artifact 工作台、显式按需引用图与多标签 Studio 外壳（ADR-0007 / Protocol v5）**。

## 排期原则

- 优先夯实“外部 AI 宿主（Antigravity / Codex）发起创作 → Local Daemon 原子持久化多态 Artifact → Electron 多标签画布与原生工作台实时交互 → Tweaks 调参 / 多态打点批注回传局部演进”的核心闭环。
- 默认保持零打断的自由探索体验，将 Design System 与跨资产关联设计为显式按需（Explicit Opt-In）且拓扑无环的分层引用（Tiered `refs[]`）。
- 架构细节与长期拍板沉淀在 `docs/architecture/` 与 `docs/adr/`，逐项代码落地真值统一维护在 `docs/planning/implementation-status.md`。

## 阶段规划

| 阶段 / 模块 | Status | 目标与包含范围 | 明确暂缓项 |
| --- | --- | --- | --- |
| **基线：文档治理与架构确立** | Shipped | 引入 `repo-docs-skills`、确立核心产品原则与首批核心 ADR | — |
| **Phase 1.1：Monorepo 工程骨架** | Shipped | pnpm workspaces 目录划分（`apps/desktop`、`packages/daemon`、`packages/shared`、`plugin/`）、TS/Build/Vitest 基础配置 | 安装器签名与自动更新 |
| **Phase 1.2：Local Daemon & Artifact 引擎** | Shipped | 本地 HTTP + WebSocket 服务、Artifact 目录初始化与读写、`/*EDITMODE-BEGIN*/` 源码区间并发安全回写、`comments.json` 持久化 | 多版本可视化 Diff 计算 |
| **Phase 1.3：Electron 独立应用（核心画布）** | Shipped | 无限画布 Pan/Zoom、多画板隔离 `iframe` 沙箱、Tweaks 调参面板与 `/*EDITMODE-BEGIN*/` 回写、元素打点内联批注、`DESIGN.md` 编辑与 WS 热更新 | 内置第二套 LLM 聊天框（已由 ADR-0003 明确排除） |
| **Phase 1.4：多宿主插件、实时捕获与字体/图标工坊** | Shipped | Antigravity + 原生 Codex 双宿主插件（ADR-0005）、按需 SIL OFL AI 字体工坊（ADR-0006）与图标工坊、1:1 页面捕获与局部 Tailwind 编译回写、四层锁治理与 Protocol v4 平滑接管 | 扩展非网页多媒介工作台 |
| **Phase 1.5：多态 6 类 Artifact、按需引用与多标签工作台（ADR-0007）** | In progress | Protocol v5 多态 6 类载体（`design` / `design-system` / `icon` / `font` / `palette` / `logo`）、Explicit Opt-In Design System（`/design-system`）与单 DS 锁隔离、O(1) 分层无环 `refs[]`（`Direct > Transitive DS > Built-in`）、原子整目录 `duplicate`/`move` 与对称 256 MiB 归档及全量反向引用保护、原生 React 四大工作台（`Icon`/`Font`/`Palette`/`Logo`）、双行多标签外壳与按项目分组首页、10 个多宿主 Skills 与 MCP 侧栏 6 类徽章 | 跨项目共享引用与可视化版本 Diff |
| **Phase 2.1：版本快照与 Handoff 交付** | Deferred | `versions/` 快照浏览与可视化 Diff、Handoff Bundle 打包与 `design-handoff` 生产代码转译 Skill | — |
| **Phase 2.2：多媒介导出与扩展 Skills** | Deferred | PPTX / PDF / 视频导出，以及 `wireframe`、`flier`、`make-a-doc`、`animated-video`、`3d-object` 等垂类 Skills | — |
