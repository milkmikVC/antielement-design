# vibit 文档总览

> Status: Current
> Last reviewed: 2026-12-29
> Applies to: Project documentation map and category boundaries.

本目录采用 `repo-docs-skills` 文档治理规范管理，显式区分**已确立设计与决策**、**协议草案**与**代码实现真值**。

## 目录导航与定位

| 目录 / 文件 | 状态定位 | 用途说明 |
| --- | --- | --- |
| [product/vision.md](./product/vision.md) | 已确立产品边界 | 项目愿景、核心原则与明确的非目标（Non-goals） |
| [architecture/overview.md](./architecture/overview.md) | 已确立系统架构 | 多 AI 宿主插件（AGY + Codex）+ Shared MCP Runtime + Local Daemon + Electron 独立应用的系统拓扑、组件职责与数据流 |
| [architecture/artifact-and-protocol.md](./architecture/artifact-and-protocol.md) | 已验证协议契约 (`Current`) | Artifact 目录契约、`DESIGN.md`、`EDITMODE` + `postMessage` 协议、批注 Schema、Daemon API 与 Phase 1 MCP/Skills 契约 |
| [architecture/motion-artifact-and-hyperframes.md](./architecture/motion-artifact-and-hyperframes.md) | 已验证协议契约 (`Current`) | `kind: "motion"` HyperFrames 视频工程契约、`~/.vibit` 崩溃自愈主目录、Opaque Sealed Preview `MessagePort` 协议、3 档可编辑性、时空批注、流式 ZIP 归档、外部化 `Resources/motion-engine` 打包实测体积与许可证边界 |
| [adr/](./adr/0001-record-architecture-decisions.md) | 已拍板长期决策 (`Accepted`) | 长期架构决策记录（ADR-0001 至 [ADR-0009 画布组件编辑与渐进预览](./adr/0009-incremental-html-canvas.md)） |
| [planning/roadmap.md](./planning/roadmap.md) | 阶段路线图 | Phase 1（MVP 核心黄金闭环）与 Phase 2（扩展与交付）的优先级与排期 |
| [planning/implementation-status.md](./planning/implementation-status.md) | 当前代码真值 | 对比文档期望与仓库真实代码状态，禁止把规划或草案写成已实现 |
| [contributing/documentation.md](./contributing/documentation.md) | 文档治理规范 | 本项目的文档工作流、分类隔离规则、状态标记规范与完成自检清单 |
| [contributing/desktop-overlays.md](./contributing/desktop-overlays.md) | 桌面端 UI 规范 (`Current`) | Electron + 沙箱 iframe 环境下下拉、弹框、选色/选字体浮层的点击外部与 Esc 收起规范 |
| [contributing/canvas-scroll-and-play-mode.md](./contributing/canvas-scroll-and-play-mode.md) | 画布与播放态规范 (`Current`) | 画布单页/播放态/全窗口演示的滚动宿主契约（`data-ae-scroll-host`）、`position: sticky` 踩坑排查与 Artifact 编写清单 |
| [contributing/release.md](./contributing/release.md) | 发布与部署指南 (`Current`) | macOS 与 Windows 打包（`.dmg` / `.zip` / `.exe` + 校验清单）、GitHub Actions 自动构建、Release 上传清单与应用内更新注意事项 |

## 使用原则

- 阅读具体模块文档前，先查看文件头部的 `> Status:` 标记，确认其属于 `Current` 既定事实还是 `Draft` 草案。
- 重要长期技术拍板统一沉淀为 `docs/adr/` 中的 ADR，不隐含在路线图散文中。
