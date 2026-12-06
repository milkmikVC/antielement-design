# Antielement Design — Agent 项目规则

本文件面向在本仓库工作的编码代理，仅保留最精简的项目级硬规则。

## 文档与事实边界

- 运行时由技能系统自动发现 `.agents/skills/`（含 `repo-docs-router` 与 `project-docs-governance`），本文件不负责路由技能。
- 工作前按 `docs/contributing/documentation.md` 与 `docs/README.md` 按需查阅对应文档，并严格区分四类信息：
  1. **外部调研与逆向参考**（`docs/research/`）：仅作设计参考输入，不视为本项目既定契约或已实现事实。
  2. **已确立的产品与架构决策**（`docs/product/`、`docs/architecture/overview.md`、`docs/adr/`）：当前已拍板的长期边界与约束。
  3. **协议与 Schema 草案**（标为 `Draft` 的架构文档）：待 Phase 1 落地时按代码实现同步转正或修订。
  4. **代码实现真值**（`docs/planning/implementation-status.md`）：只记录当前仓库真实存在且已验证的代码状态。

## 工程原则

- 遵循架构决策：Electron 独立桌面端不内置第二套 LLM 对话框，Antigravity 为唯一 AI 大脑；本地文件 Artifact 目录为单一事实源。
- 变更影响架构边界、协议、工具契约或阶段状态时，在同一变更中同步更新对应文档。
- 分支与合并规范：日常开发均在 `dev` 或功能分支进行，严禁直接向 `main` 提交或推送；所有合入 `main` 的变更必须通过 Pull Request（PR）完成。
