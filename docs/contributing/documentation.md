# 文档工作流与治理规范

> Status: Current
> Last reviewed: 2026-12-04
> Applies to: Project-local documentation workflow, separation rules, and status markers.

## 目的

文档是本仓库工程系统的一部分，用于沉淀产品定位、已确立架构决策、协议契约、路线图与真实实现状态，同时防止外部调研结论与尚未落地的设计草案污染代码事实。

## 标准工作流

在开展实质性的产品、架构、协议、存储或插件开发工作前：

1. 阅读与任务相关的最小文档集（以 [docs/README.md](../README.md) 为索引）。
2. 完成设计或代码变更。
3. 在同一次变更中更新受影响的文档，或在交付说明中解释为何无需更新文档。

## 项目文档路径与严格分层规则

本项目在标准 `repo-docs-skills` 路径外，额外注册 `docs/research/` 用于沉淀外部调研与逆向资料。所有贡献者与代理必须遵守以下四层边界，禁止混写：

| 层次 | 目录 / 范围 | 权威性要求 |
| --- | --- | --- |
| **1. 调研结论** | `docs/research/` | 仅记录外部项目/产品的调研与逆向发现及对照评估，**不直接构成项目契约或已实现事实**。 |
| **2. 已确立设计/决策** | `docs/product/`、`docs/architecture/overview.md`、`docs/adr/` | 仅记录经用户或团队明确确认并拍板的愿景、架构边界与 ADR。 |
| **3. 协议草案** | `docs/architecture/*.md` 中标记 `Status: Draft` 的文件 | 记录细化后的格式、Schema 与工具接口设计，在代码落地并验证前必须保持 `Draft`。 |
| **4. 代码实现真值** | `docs/planning/implementation-status.md` | 只记录仓库中实际存在且经过验证的代码状态（`Matches` / `Partial` / `Gap` / `Not started`）。 |

## 何时将对话事实沉淀为文档

当对话中确认了以下内容时，应及时更新文档：

- 长期有效的产品定位、原则或非目标；
- 经明确拍板的架构边界、技术选型或 ADR；
- 可复用的协议约定、目录契约或阶段路线图调整；
- 对过时假设或错误认知的纠正。

不要为一次性临时指令、未定稿的头脑风暴或局部试探性想法编写权威文档。

## 文档状态标记规范

所有重要文档顶部需包含紧凑状态块（保留英文标准状态词，便于治理脚本解析）：

```md
> Status: Current
> Last reviewed: YYYY-MM-DD
> Applies to: Short scope statement.
```

文档可用状态：

- `Current`：在适用范围内为当前有效权威文档。
- `Draft`：已整理成文但尚未完全拍板或尚未经实现验证的草案。
- `Experimental`：当前阶段性实验或技术验证。
- `Superseded`：已被新文档或新 ADR 替代（需注明替代路径）。
- `Historical`：已过时但保留用于追溯背景与理由。
- `Archived`：不再生效且不指导后续工作。
- `Unknown`：状态尚不明确。

路线图与规划条目使用以下状态关键字：`Planned`、`In progress`、`Shipped`、`Partial`、`Deferred`、`Dropped`、`Superseded`。

## 完成前文档检查清单

在完成任务准备交付前，检查本次工作是否影响了以下任一项：

- 产品行为、交互边界或核心非目标；
- 系统架构、模块所有权、数据流、持久化目录或通信协议；
- AGY 插件配置（`plugin.json`、Skills、Rules、MCP 工具集或 MCP App）；
- 阶段路线图（`docs/planning/roadmap.md`）、实现真值（`docs/planning/implementation-status.md`）或 ADR；
- 调研结论向已采纳/暂缓决策的状态迁移。

如受影响，请同步更新最小相关文档；如未受影响，说明无需更新的原因。
