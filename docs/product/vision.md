# 产品愿景（Product Vision）

> Status: Current
> Last reviewed: 2026-12-14
> Applies to: Product thesis, established principles, and explicit non-goals for vibit.

## 产品定位

**vibit** 是面向 **Antigravity（AGY）**、**ChatGPT / Codex** 等外部 AI 宿主的本地优先可视化设计工作室，由 **宿主原生插件（Skills + 共享 MCP Server，AGY 额外提供轻量 MCP App）** 与 **`antielement-design` Electron 独立桌面应用** 构成，以本地独立文件目录形式的 **Artifact** 作为一等载体，复刻并融合 Claude Design 的多画板设计、实时调参与精准批注体验。

产品名统一写作 **vibit**。为兼容旧版安装和已连接的 AI 宿主，应用 ID `com.antielement.design`、插件 ID `antielement-design` 和项目数据目录 `~/.antielement-design/` 保持不变。

## 核心主张（Product Thesis）

AI 辅助设计不应被困在聊天消息流中的单块代码片段里，也不应在设计工具内重新堆砌一套割裂的模型对话与 API Key 体系。通过让 **外部 AI 宿主（Antigravity、ChatGPT / Codex 等）充当智能大脑**、**本地文件 Artifact 承载完整设计状态**、**Electron 独立应用提供专业无限画布交互**，开发者与设计师可以在本地工作区无缝完成从“设计系统约束 → 多方向对比 → 零延迟微调与打点批注 → 生产代码落地”的闭环（多宿主平等接入决策详见 [ADR-0005](../adr/0005-multi-ai-host-and-codex-plugin-architecture.md)）。

## 已确立原则（Established Principles）

1. **外部 AI 宿主充当智能大脑（桌面端零内置 LLM）**：Electron 独立应用不内置第二套 LLM 聊天窗口或独立 API Key 配置，专注画布呈现、调参、打点批注与直接改字；外部 AI 宿主（Antigravity、ChatGPT / Codex 等）通过标准 MCP 协议与 Skills 驱动画布（AGY 额外支持通过 MCP App `sendMessage` 唤起对话，Codex 支持一键复制带完整上下文的批注提示词并在 Codex 会话中执行）。
2. **本地文件 Artifact 为单一事实源**：所有设计系统（`DESIGN.md`）、画布拓扑（`manifest.json`）、画板源码（`artifacts/<id>/index.html`）与批注（`comments.json`）均落盘为可读、可 Git 版本化的本地文件，不锁定在云端私有存储。
3. **设计系统与 Anti-Slop 优先**：生成前优先读取或提取 `DESIGN.md` 契约，以渐进式 Skills 强制排版、色彩体系、留白与交互完整性，摒弃通用 AI 模板味。
4. **画布零延迟直接操纵**：颜色、间距、字号、密度等视觉参数通过 `/*EDITMODE-BEGIN*/` 与 `postMessage` 协议在画布内即时生效并直接回写磁盘源码，不消耗 Token；结构性修改通过元素打点批注精准回传外部 AI 宿主局部执行。

## 核心术语约定（Domain Terminology）

产品文案、文档与 UI 统一采用以下四层对象命名（底层协议字段保持稳定，不因展示文案改动而破坏兼容）：

| 层级 | 英文（UI / 业务） | 中文（UI / 业务） | 协议 / 代码标识 | 说明 |
| --- | --- | --- | --- | --- |
| 项目 | **Project** | **项目** | `projectId` | 顶层设计工作区，关联代码仓库与 `DESIGN.md` |
| 设计稿 / 画布 | **Artifact** | **设计稿**（编辑态称「画布」） | `artifactId` | 一份独立的单层大画布文件目录（`design` 或 `design-system`） |
| 单个画板 | **Artboard** | **画板** | `frameId` / `[data-ae-frame]` | 画布中并排摆放的单个独立界面或方案画板（不混称 `Page` / `Board`） |
| 元素 | **Element** | **元素** | `data-dc-id` / `selector` | 画板内的具体 UI 节点，可单独锁定、改样式与打点批注 |

> 注：**Prototype（原型演示）** 仅用于指代 `Play` 交互演示模式或单画板原型视图，不用于指代单个画板对象本身。

## 明确非目标（Non-goals）

- 不在 Electron 桌面应用内维护第二套模型接入、Prompt 编排引擎或独立的聊天面板。
- Phase 1 不做云端账号体系、多人实时协同画布或远端托管。
- 不做 Figma 级通用矢量布尔运算与钢笔绘图内核（画板底层基于 HTML/CSS/JS 与浏览器渲染）。
- Phase 1 不包含 PPT/PDF/视频多媒介导出与版本可视化 Diff（列为 Phase 2 规划）。
