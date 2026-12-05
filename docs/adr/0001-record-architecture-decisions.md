# ADR 0001: 记录架构决策（Record Architecture Decisions）

> Status: Current
> Last reviewed: 2026-12-04
> Applies to: Project decision-recording process.

## Status

Accepted

## Context

`antielement-design` 横跨 AGY 插件体系、本地后台守护进程、Artifact 文件协议与 Electron 桌面端，需要长期、可追溯地记录关键技术拍板，避免后续迭代遗忘背景或混淆调研假设与既定决策。

## Decision

所有长期架构与关键技术边界决策均以 ADR 形式记录在 `docs/adr/` 目录下，使用递增四位编号（`NNNN-kebab-title.md`）。若旧决策被推翻，将其状态标记为 `Superseded` 并链接至新 ADR，不直接删除历史记录。

## Consequences

- 后续编码代理与贡献者可快速区分“已拍板边界”与“外部调研/草案”。
- 新增重大边界调整时，需同步提交或更新对应 ADR。
