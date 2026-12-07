<div align="center">
  <img src="apps/desktop/build/icon.svg" alt="Antielement Design" width="84" height="84" />
  <h1>Antielement Design</h1>
  <p>
    <strong>为 Antigravity 打造的极简、本地优先可视化设计工作室</strong>
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-0.1.2-111318?style=flat-square" alt="版本 0.1.2" />
    <img src="https://img.shields.io/badge/platform-macOS%20arm64-374151?style=flat-square" alt="平台 macOS arm64" />
    <img src="https://img.shields.io/badge/license-GPL--3.0-c86446?style=flat-square" alt="协议 GPL-3.0" />
  </p>
  <p>
    <a href="README.md">English</a> · <strong>简体中文</strong>
  </p>
</div>

**Antielement Design** 将 **Claude Design** 的设计工作流带到 **Antigravity** —— 受 Claude Design 与本地优先设计工具启发，去繁就简，提供安静、专注的 macOS 独立画布桌面端。

我们不在工具里塞入第二套 AI 对话框，也不需要单独配置 API Key：**Antigravity 始终是你唯一的 AI 大脑**。所有的页面布局、设计系统规范和画布评论都以清晰的本地文件形式保存在你的电脑上，随时可检视、锁定、微调和交付。

<p align="center">
  <img src="docs/assets/screenshot-canvas-zh.png" alt="Antielement Design 极简多画板画布界面" width="100%" />
</p>

## 核心特性

- **极简画布与中英双语界面**：克制柔和的浅色工作台，原生支持**简体中文**与 **English** 一键切换；悬浮工具胶囊配合 **50 步撤销/重做**（`⌘Z` / `⇧⌘Z`）与硬件加速平滑缩放平移，让你专注于设计本身。
- **多方向并排探索与交互预览**：在同一张无限点阵画布上并排对比多个 `1440px` 桌面端或 `390px` 移动端方向，一键切换专注的**单页视图**（`填充` / `适应`）或直接点击画板右上角的 **Play** 进入可交互预览。
- **画布右键菜单与零成本实时微调**：右键画板或选中元素即可**复制为 PNG**、**复制 HTML**、**复制/粘贴样式**、翻转、移至首尾、快速编组或锁定；点击元素即可直接微调字号、间距、配色与布局，即时回写本地 HTML，不消耗任何 AI Token。
- **结构化设计系统（`DESIGN.md` + 可视化 Token）**：在专属**设计系统侧栏**中集中查看颜色色板、字体阶梯、间距/圆角 Token、组件预览和规范文档，未锁定时还支持可视化微调核心 Token。
- **四层锁定保护**：支持锁定整套设计系统、单个设计稿、指定画板或具体元素，同时由桌面端与本地守护进程 / MCP 服务共同拦截误改。
- **钉选评论、导入导出与一键更新**：在任意元素上钉选评论后，在 Antigravity 中运行 `/design-comments` 即可精准迭代并保留手工微调；支持拖放导入 Claude Design `.html` / `.zip` 归档、一键导出 `1x`/`2x` PNG、PDF 或 HTML，并支持应用内检查与一键升级新版本。

<p align="center">
  <img src="docs/assets/screenshot-design-system-zh.png" alt="Antielement Design 结构化设计系统侧栏与 Token 画布" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/screenshot-home-zh.png" alt="Antielement Design 首页设计稿画廊" width="100%" />
</p>

## 工作流程

1. **在 Antigravity 中发起设计** — 让 Antigravity 从现有代码库提取结构化设计系统，或在同一画布中生成 2–3 个不同方向的界面方案，桌面端会自动打开并展示画布。
2. **在画布中微调与锁定** — 并排浏览对比不同方案，零 Token 消耗直接微调样式，右键快速复制图像/样式或调整层级，将满意的画板或元素锁定，并在需要结构重构的地方钉选评论。
3. **迭代修改与导出交付** — 在 Antigravity 中运行 `/design-comments`，AI 只针对未锁定的目标精准解决评论；定稿后可一键导出高清图、PDF 或直接将最终 HTML/CSS 投入生产。

## 快速开始（macOS）

> [!NOTE]
> 当前 `0.1.2` 版本面向 **macOS（Apple Silicon / `arm64`）**，后续版本将逐步补齐跨平台构建。

### 桌面端安装包（`.dmg`）

1. 前往 [GitHub Releases](https://github.com/milkmikVC/antielement-design/releases/latest) 下载 `Antielement Design-0.1.2-arm64.dmg`，打开后将 **Antielement Design.app** 拖入 **Applications（应用程序）**。
2. 启动 **Antielement Design**。后续版本可在应用内直接通过**检查更新**自动下载校验并重启升级。
3. 点击顶栏的 **从 Antigravity 开始** → **安装插件**，即可将内置的零依赖插件一键安装至 `~/.gemini/config/plugins/antielement-design`。

> [!NOTE]
> 当前 macOS 安装包使用本地 ad-hoc 签名（未使用付费 Apple Developer ID 公证），首次打开时系统可能会提示拦截。可在 **系统设置 → 隐私与安全性** 中点击 **仍要打开**，或执行 `xattr -dr com.apple.quarantine "/Applications/Antielement Design.app"`。

> [!IMPORTANT]
> 安装或更新插件后，请**重启 Antigravity**（或新开窗口），以确保加载最新的 `studio` MCP 工具与设计 Skills。

### 从源码运行

环境要求：macOS（推荐 `arm64`）、Node.js `22+` 与 `pnpm@11`。

```bash
git clone git@github.com:milkmikVC/antielement-design.git
cd antielement-design
pnpm install && pnpm build
pnpm dev:desktop
```

> [!TIP]
> 你可以直接尝试以下提示词开启设计协作：
> - `在 Antielement Design 中为我的产品探索 2 个不同风格的 1440px 定价页方案。`
> - `从当前代码仓库提取一份结构化 Design System 并同步到 Antielement Design。`
> - `/design-comments 检查并处理当前设计稿上的未解决评论。`

<details>
<summary>开发者文档 — 内置 Skills、本地存储结构与常用命令</summary>

### 内置 Antigravity Skills

| Skill | 职责说明 |
| --- | --- |
| `design-orchestrator` | 协调设计系统检查、多方案探索、原型生成、评论迭代、锁定状态校验以及打开 Studio 侧栏 |
| `design-system-extract` | 扫描代码库或品牌描述，生成并保存结构化 Design System v2 包与双层 `DESIGN.md` 规范 |
| `design-options` | 在同一画布中并排放置 2–3 个对比鲜明的 `1440px` / `390px` 布局方向 |
| `frontend-prototype` | 编写高完成度的单层 HTML 原型画板，并规范生成 `/*EDITMODE-BEGIN*/` 与 `data-dc-id` 锚点 |
| `design-comments` | 读取当前设计稿中的未关闭评论，对未锁定区域进行精准修改并标记已解决 |

### 本地目录结构

```text
~/.antielement-design/
├── daemon.json                         # 守护进程监听地址、端口与 PID
├── settings.json                       # 全局工作室设置（如语言偏好）
├── cache/thumbnails/                   # 主进程磁盘缓存的静态画板缩略图（LRU）
└── projects/<project-id>/
    ├── manifest.json                   # 项目元数据、锁定状态与设计稿索引
    ├── DESIGN.md                       # 设计系统规范与设计原则
    ├── design-system/                  # 结构化 Design System v2 资源包（Tokens、文档、资产）
    └── artifacts/<artifact-id>/
        ├── index.html                  # 单层画布文件（<section data-ae-frame>）
        ├── locks.json                  # 画板与元素级锁定配置
        └── comments.json               # 画布钉选评论队列
```

### Monorepo 常用命令

| 命令 | 说明 |
| --- | --- |
| `pnpm build` | 构建 `@antielement/shared`、`@antielement/daemon`、`@antielement/mcp-server` 与 `@antielement/desktop` |
| `pnpm typecheck` | 对全部工作区包执行严格 TypeScript 类型检查 |
| `pnpm test` | 运行全部 Vitest 单元测试与端到端集成测试 |
| `pnpm dev:desktop` | 以开发模式启动 Electron 桌面端 |
| `pnpm dev:daemon` | 单独运行本地 HTTP / WebSocket 守护进程 |
| `pnpm version:check` | 校验所有包清单、插件清单与 `CHANGELOG.md` 版本一致性 |
| `pnpm dist:mac` | 校验版本一致、全量构建并打包 macOS `arm64` `.dmg`、`.zip` 与 `checksums.sha256` |

关于架构边界、协议契约与 ADR 决策，可继续查阅 [docs/architecture/overview.md](docs/architecture/overview.md) 与 [docs/README.md](docs/README.md)。

</details>
