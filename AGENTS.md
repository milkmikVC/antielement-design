# Antielement Design — Agent 项目规则

本文件面向在本仓库工作的编码代理，仅保留最精简的项目级硬规则。

## 文档与事实边界

- 运行时由技能系统自动发现 `.agents/skills/`（含 `repo-docs-router` 与 `project-docs-governance`），本文件不负责路由技能。
- 工作前按 `docs/contributing/documentation.md` 与 `docs/README.md` 按需查阅对应文档，并严格区分三类信息：
  1. **已确立的产品与架构决策**（`docs/product/`、`docs/architecture/overview.md`、`docs/adr/`）：当前已拍板的长期边界与约束。
  2. **协议与 Schema 草案**（标为 `Draft` 的架构文档）：待 Phase 1 落地时按代码实现同步转正或修订。
  3. **代码实现真值**（`docs/planning/implementation-status.md`）：只记录当前仓库真实存在且已验证的代码状态。

## 工程原则

- 遵循架构决策：Electron 独立桌面端不内置第二套 LLM 对话框，由外部 AI 宿主（Antigravity、ChatGPT / Codex 等）通过插件与 MCP 驱动；本地文件 Artifact 目录为单一事实源。
- 同一业务规则只维护一份实现。跨端类型、引用约束、锁键和计算规则复用 `packages/shared`，写入和校验统一由 Daemon 存储层执行。新增写入入口时，用相同的成功和拒绝场景对照已有入口，参见 `docs/architecture/artifact-and-protocol.md` 第 1.3 节。
- 单文件体积硬约束（反巨石规则）：凡新增的非测试、非自动生成 `.ts` / `.tsx` 业务模块必须控制在 `<= 600` 行以内（由 `repo-file-size.test.ts` 强制守护）；新增能力须按领域服务、自定义 Hooks 与子组件清晰拆分，严禁向存量巨石模块无序追加堆叠。
- 桌面端浮层与弹框硬规则（详见 `docs/contributing/desktop-overlays.md`）：凡下拉、菜单、选色/选字体等浮层必须复用 `ui/popover.tsx`（DOM 触发）或 `ui/floating-layer.tsx`（`FloatingDismissLayer`，坐标/iframe 触发），全屏模态遮罩必须含 `ae-no-drag` 并支持点击外部与 `Escape` 关闭；严禁在业务组件中手写 `window/document.addEventListener('pointerdown'|'mousedown'|'click', ...)` 处理外部点击收起（由 `floating-layer.test.ts` 强制守护）。
- 变更影响架构边界、协议、工具契约或阶段状态时，在同一变更中同步更新对应文档。
- 分支与合并规范：日常开发均在 `dev` 或功能分支进行，严禁直接向 `main` 提交或推送；所有合入 `main` 的变更必须通过 Pull Request（PR）完成。
