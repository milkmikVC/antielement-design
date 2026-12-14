# ADR 0005: 多 AI 宿主平级架构与原生 Codex Plugin 接入

> Status: Current
> Last reviewed: 2026-12-14
> Applies to: AI host abstraction, Codex plugin distribution, and multi-host Local Daemon presence.

## Status

Accepted（扩展 [ADR-0003](./0003-antigravity-as-sole-ai-brain.md)）

## Context

[ADR-0003](./0003-antigravity-as-sole-ai-brain.md) 确立了核心工程边界：**Electron 独立桌面端不内置独立 LLM 对话框与模型密钥管理**，将智能推理交由外部编码代理完成。

随着 OpenAI ChatGPT / Codex 生态（特别是 GPT 6.3 Astra 在前端审美与页面架构上的突出表现）及原生 Codex Plugin 规范成熟，用户希望在保留 Local-first 与零重复聊天框原则的前提下，将 **ChatGPT / Codex（Codex Desktop App / ChatGPT 桌面端 Codex、Codex CLI、Codex IDE 扩展）** 作为与 **Antigravity** 完全平级的 AI 宿主接入 Antielement Design，并允许两者共享同一套本地项目、设计系统与四层锁治理。

候选接入形态对比：

1. 散装写入 `~/.codex/config.toml` 的 `[mcp_servers.*]` + 全局 `~/.agents/skills/` + `~/.codex/AGENTS.md` 托管块；
2. 打包为标准 **Codex Plugin**（本地 marketplace `~/.antielement-design/codex-marketplace/` + `.codex-plugin/plugin.json` + `.mcp.json` + `skills/`），通过官方 `codex plugin marketplace add` / `codex plugin add` 安装并由 Codex 独立托管缓存与启停。

## Decision

1. **保持核心非目标不变**：Electron 独立桌面端依然不内置第二套 LLM 聊天窗或 API Key 管理；外部 AI 大脑从单一 Antigravity 升级为 **多外部 AI 宿主平级接入**（当前一等支持 `antigravity` 与 `codex`）。
2. **共享运行时与多宿主身份识别**：
   - 将跨平台 MCP 启动器与打包后的 MCP Server 同步至宿主无关目录 `~/.antielement-design/runtime/`；
   - MCP Server 支持 `--client <antigravity|codex>`（及 `ANTIELEMENT_CLIENT`），通过 `X-Antielement-Client` / `X-Antielement-Host` 上报宿主身份；
   - Local Daemon 按宿主维度追踪活跃 MCP 客户端、WS 断连广播、四层锁写保护拦截以及 `AgentActivityState.host`。
3. **采用原生 Codex Plugin 作为唯一正式 Codex 接入形态**：
   - 桌面端从同一份 `plugin/` 源码物化本地 marketplace（`~/.antielement-design/codex-marketplace/`）并解析本机 `codex` CLI（优先 ChatGPT/Codex 桌面端内置二进制，回退 PATH / nvm / Homebrew / Windows 安装位）完成一键安装、更新与卸载；
   - 路由引导与别名（`@Antielement Design`、`$design-comments`）直接内置在插件 `description` 与 5 个宿主中立 `SKILL.md` 中，不侵入用户 `~/.codex/AGENTS.md` 与 `~/.agents/skills/`；
   - `.mcp.json` 指向 `~/.antielement-design/runtime/` 启动器并显式声明 `env_vars` 白名单。
4. **离线探测与批注闭环补齐**：
   - 桌面端离线读取 `~/.codex/config.toml` 与 `~/.codex/plugins/cache/` 探测安装与版本状态（不走联网 CLI 轮询），结合 Daemon 心跳与 `--client codex` 进程探测区分 `configured`（已就绪待对话唤醒）与 `connected`（会话活跃）；
   - 在 `open_studio_pane` 与 `ui://antielement/studio-pane.html` 上同时声明 `com.google.antigravity/ui`（`aux_pane` / `global`）与 `openai/ui`（`thread` / `global` + `preferredDisplayMode: "fullscreen"`）双宿主 MCP App 入口，使 Antigravity 与 Codex 桌面端均可打开独立侧栏 Tab 联动画布并一键 `sendMessage()` 回传批注；同时在 Electron 桌面端 `NotesDrawer` 保留**一键复制结构化批注 Prompt**，兼顾纯 CLI 场景。
5. **完整进程与连接治理（防脑裂、自动接管、故障转移）**：
   - 桌面端启用 `app.requestSingleInstanceLock()` 防止同源重复启动；
   - Local Daemon 启动握手受跨进程排他锁 `~/.antielement-design/daemon.lock`（含死 PID/陈旧锁恢复）保护；公开服务发现文件 `daemon.json` 仅持久化 `instanceId`、`protocolVersion`（当前 `2`）、`mode` 等非敏感信息，私有 `controlToken` 隔离保存于 `0600` 权限的 `~/.antielement-design/daemon-control.json` 且永不向 MCP Server 或 AI 宿主透出；`removeDaemonInfo` 与 `removeDaemonControlSecret` 均双重校验 `pid + instanceId` 防误删；
   - 新版/新协议应用启动时自动通过 `POST /api/daemon/shutdown`（先排空在途 HTTP 写请求与项目写锁再释放端口与退出；对历史无 token 旧版 Daemon 仅确认独立 `antielement-daemon` 进程后温和 `SIGTERM`，绝不误杀旧版 Electron 桌面窗口）优雅接管旧 Daemon；桌面端通过 `fs.watch(daemon.json)` + WebSocket `daemon.replacing`/断线故障转移自动跟随新 Daemon，并在重连补存时基于最新版本合并待保存样式（配合 `expectedUpdatedAt` 乐观锁防覆盖）；MCP Proxy 仅对安全可重试场景（发现失败、`503`、读请求及建连前失败）自动重读 `daemon.json` 重试；
   - MCP 客户端按 `instanceId` + 35s 心跳 TTL + PID 存活双重清理，支持同宿主多线程并行与跨宿主 `agent.activity` 隔离，并在接入弹窗内提供可折叠的「本地服务与连接诊断」与一键「重启本地服务」自愈入口。

## Consequences

- **正向收益**：Codex 与 Antigravity 在概念、品牌卡片、独立启停与卸载上完全对称；两宿主可无缝协作同一项目与 Design System，共享四层 Lock 与实时热更新；零侵入用户全局配置。
- **额外成本**：桌面端主进程需维护多宿主状态探测与 Codex CLI 路径解析，并在应用升级时自动同步两个宿主的过期插件版本。
- **约束**：禁止同时为 Codex 写入裸 `[mcp_servers.*]` 与 Codex Plugin，避免重复注册 MCP 工具与技能冲突。
