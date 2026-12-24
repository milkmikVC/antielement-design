<div align="center">
  <img src="apps/desktop/build/icon.svg" alt="vibit" width="84" height="84" />
  <h1>vibit</h1>
  <p>
    <strong>Design — <em>just vibe it.</em></strong><br />
    <strong>属于自己的风格，一触即达。</strong>面向 <strong>Codex</strong> 与 <strong>Antigravity</strong> 的开源本地 AI 设计画布，原生支持 macOS 与 Windows。
  </p>
  <p>
    <a href="https://vibit.design/"><img src="https://img.shields.io/badge/官网-vibit.design-2d63eb?style=flat-square" alt="官方网站" /></a>
    <a href="https://github.com/milkmikVC/antielement-design/releases/latest"><img src="https://img.shields.io/github/v/release/milkmikVC/antielement-design?label=release&color=111318&style=flat-square" alt="最新版本" /></a>
    <img src="https://img.shields.io/badge/platform-macOS%20arm64%20%7C%20Windows%20x64-374151?style=flat-square" alt="平台 macOS arm64 | Windows x64" />
    <img src="https://img.shields.io/badge/license-GPL--3.0-16804d?style=flat-square" alt="协议 GPL-3.0" />
  </p>
  <p>
    <a href="https://vibit.design/">官方网站</a> ·
    <a href="https://vibit.design/#i-why">在线交互演示</a> ·
    <a href="https://github.com/milkmikVC/antielement-design/releases/latest">下载安装包</a> ·
    <a href="README.md">English</a> ·
    <strong>简体中文</strong>
  </p>
</div>

**vibit**（原 *Antielement Design*）带来一种为独特风格而生的全新设计方式。原生连接 **Codex**（涵盖 ChatGPT / Codex 桌面端、Codex CLI 与 IDE 扩展）与 **Antigravity**，让你在同一张画布上探索多套原型方向，为应用定制专属 **`.ttf` / `.woff2` 展示字体**与**整套 SVG / 3D 图标**，实现**从灵感到界面、从画布到代码的自由往返**。

无需第二套 AI 对话框，不绑定云端私有存储，告别 BYOK API Key 与第三方中转 —— **你正在使用的 AI 宿主始终是唯一大脑**，直接调用现有订阅与宿主生图能力。改字号、换字体、调间距与配色等日常微调全部在本地即时回写 HTML（离线亦可随时手动修改），**零 Token 消耗**；所有画板、设计 Token、定制字体、图标版本与批注均以清晰可读的本地文件由你完全掌控 —— **GPL-3.0 全开源、无需登录、100% 本地隐私**。

> [!TIP]
> 前往 **[vibit.design](https://vibit.design/#i-why)** 在线体验**原型探索**、**字体工坊**、**图标工坊**与**画布 ↔ 代码往返**实时交互演示。

## 核心能力

- **一个想法，多套设计方向同台比选**：没有明确方向也能直接交付干净好用的界面；丢入参考素材，更能延展独特风格。在同一画布并排对比 2–3 套 `1440px` 桌面端或 `390px` 移动端原型画板，支持硬件加速缩放平移、**单画板视图**（`填充` / `适应`）、可交互 **Play** 预览与 50 步撤销重做；Agent 协作迭代时实时展示宿主标识与骨架动效，自动保留画布视角、手动微调样式与未打开的历史画稿。
- **字体工坊 —— 定制专属展示字体（`.ttf` + `.woff2`）**：调用宿主生图能力（配合 Nano Banana 3 效果最佳）并通过 vibit 内置的本地裁切与矢量化工作流（零 Python 依赖），基于经核验的 SIL OFL 开源骨架（内置商业字库版权风险拦截）直接编译标准 `.ttf` 与 `.woff2` 原创展示字体。支持英文展示字集（`A–Z & !`，可扩展 `a–z` / `0–9`）与中文 Hero 标题按需子集（单批 `8–16` 字、多批次自动合并），编译即热注入画布，与内置 **12 款中英文精选开源字体**同台试看，并支持一键导出含 `.ttf`、`.woff2`、CSS 引入片段与衍生授权说明的完整字体包。
- **图标工坊 —— 定制整套图标与单枚精修（*v0.3.0 新增*）**：在 Codex 与 Antigravity 中全新创作整套图标、参考项目已定稿图标按统一粗细与视觉语言补齐扩展，或基于内置 **Lucide** / **Heroicons** 骨架演进，覆盖**线框（Outline）**、**粗线条（Chunky）**、**实心（Solid）**、**双色（Duotone）**与 **3D 黏土（3D Clay）**五种风格。不改动画稿即可在深浅双背景下并排对比原图与新方案在 `16`、`20`、`24` 与 `48 px` 下的真实表现；选定后可同步替换画稿中多处同名 `data-ae-icon` 图标，也支持单枚图标独立回退旧版本，并可一键打包导出 `SVG`（3D 黏土为透明背景 `PNG`）+ 图标清单与许可说明 ZIP 包。
- **从画布到代码自由往返 —— 现有网页 1:1 捕获与局部 Tailwind 改造**：Agent 在画布与代码库之间双向连接 Token、样式与组件。提供本地无头捕获、支持免登录预览受保护页面的网络 Mock 捕获、拖拽即用的**一键书签**，以及随安装包内置的开源 **Chrome / Edge 浏览器扩展**（仅申请 `activeTab` 当前标签页权限）。捕获后自动生成锁定的 1:1 原始基线画板与可编辑改造方案画板；在「**关联代码库**」中关联多个仓库（自动识别同仓 Git Worktree）并经显式确认授权本地编译后，即可复用项目真实的本地 Tailwind 类与设计 Token 精准改造目标模块。
- **Codex 与 Antigravity 双宿主原生插件中心**：在顶栏「**连接 AI**」中心一键接入 **ChatGPT (Codex)**（`@vibit`）与 **Antigravity**。依托原生 Agent Plugin 协议集中管理 Skills 与 MCP —— 零侵入用户全局 `AGENTS.md`、避免版本错位或干扰其他无关项目，两大宿主平等共享同一套本地项目、字体、图标与锁定状态。
- **结构化设计系统、四层锁定治理与批注闭环**：专属**设计系统侧栏**集中管理色板、字阶、Token 可视化编辑、组件预览与双层 `DESIGN.md` 规范；支持设计系统、设计稿、画板与单元素四层锁定（桌面端与 MCP 双重硬拦截），任意元素钉选批注（配合 `$design-comments`、`/design-comments` 或批注抽屉一键「**复制批注给 AI 处理**」），并支持设计稿压缩归档、外部 `.html` / `.zip` 画稿导入、`1x`/`2x` PNG / PDF / HTML / ZIP 导出以及 macOS 与 Windows 应用内一键更新。

## 核心工作流

| 使用场景 | 协作方式 |
| --- | --- |
| **一个想法，三种设计方向** | 告诉 Codex 或 Antigravity 你想做什么，在同一画布上并排对比 2–3 套 `1440px` / `390px` 原型，零 Token 消耗本地微调样式并锁定定稿区域。 |
| **定制专属展示字体** | 基于 SIL OFL 开源骨架生成英文展示字或中文 Hero 标题子集，热注入画布即时比选，并在选字器一键导出 `.ttf` + `.woff2` + CSS + 授权说明包。 |
| **定制与扩充整套图标** | 针对单枚图标生成多套方案或按现有风格补齐整套图标（支持线框 / 粗线条 / 实心 / 双色 / 3D 黏土），无损预览 `16–48 px` 深浅背景效果，一键同步替换画稿多处引用并导出 `SVG` / `PNG` ZIP 包。 |
| **画布 ↔ 代码自由往返** | 将运行中的 `localhost` 或已登录网页 1:1 捕获至锁定基线旁，在「**关联代码库**」中授权本地 Tailwind 编译，让 Agent 在画布与代码库之间精准同步组件与样式演进。 |
| **设计系统与批注闭环** | 扫描代码库或品牌描述提取结构化 Design System v2 与 `DESIGN.md`；在元素上钉选批注后使用 `$design-comments`、`/design-comments` 或「**复制批注给 AI 处理**」完成手术式局部精修。 |

## 快速开始

### 1. 安装桌面端应用

- **macOS（Apple Silicon / `arm64`）**：前往 [vibit.design](https://vibit.design/) 或 [GitHub Releases](https://github.com/milkmikVC/antielement-design/releases/latest) 下载 `vibit-<version>-arm64.dmg` 安装包，将 **vibit.app** 拖入 **Applications（应用程序）**。
- **Windows（`x64`）**：前往 [vibit.design](https://vibit.design/) 或 [GitHub Releases](https://github.com/milkmikVC/antielement-design/releases/latest) 下载 `vibit-Setup-<version>-x64.exe` 安装包并运行安装。

> [!NOTE]
> - **从 Antielement Design 升级**：保存在 `~/.antielement-design/` 下的原有项目、设计系统、字体与设计稿无需任何迁移，安装 **vibit** 后可直接打开。
> - **macOS**：安装包采用本地 ad-hoc 签名（未使用付费 Apple Developer ID 公证），首次打开请在 **系统设置 → 隐私与安全性** 点击 **仍要打开**，或在终端执行 `xattr -dr com.apple.quarantine "/Applications/vibit.app"`。
> - **Windows**：安装包暂未配置代码签名证书，首次运行若触发 SmartScreen 提示，点击 **更多信息 → 仍要运行** 即可。安装完成后双端均支持在应用内检查并一键更新。

### 2. 连接 Codex 或 Antigravity

启动 **vibit**，点击顶栏「**连接 AI**」（或「**AI 宿主**」）：

- **ChatGPT (Codex)**：在 **ChatGPT (Codex)** 标签页点击「**安装插件**」，自动注册本地原生 Codex 插件（兼容 ChatGPT / Codex 桌面端、Codex CLI 与 IDE 扩展，不修改 `~/.codex/AGENTS.md`），随后新建对话并输入 `@vibit` 即可使用。
- **Antigravity**：在 **Antigravity** 标签页点击「**安装插件**」，自动安装至 `~/.gemini/config/plugins/antielement-design`（Windows 下为 `%USERPROFILE%\.gemini\config\plugins\antielement-design`），随后**重启 Antigravity**（或新开窗口）。

> [!IMPORTANT]
> 安装或自动更新插件后，请**开启新的 Codex 对话**（输入 `@vibit`）或**重启 Antigravity**，以确保宿主加载最新的 `studio` MCP 工具与设计技能。

### 3. 可选：从浏览器捕获实时或已登录页面

点击首页顶栏「**捕获页面**」，可通过本机 `127.0.0.1` 将当前浏览页面直接推送到画布：

- **一键书签**：将「**捕获到 vibit**」拖到浏览器书签栏，在 `localhost` 开发页点击即可一键捕获。
- **浏览器扩展**：点击「**打开目录**」，在 `chrome://extensions`（或 `edge://extensions`）开启开发者模式并加载内置的开源 MV3 扩展（仅申请 `activeTab` 权限，无任何远端上报），可稳定捕获 HTTPS 及严格 CSP 的已登录网页。

> [!TIP]
> 可以直接复制以下提示词开启设计（在 ChatGPT / Codex 中加上 `@vibit`）：
> - `在 vibit 同一画布上为越野跑 App 探索 3 套风格迥异的首页原型方案。`
> - `为首页大标题定制一款有速度感的英文斜体展示字体，编译并同步应用到画板标题。`
> - `给日历图标画三个方案，线条和侧栏里的其他图标一样粗，并在深浅背景下对比 16–48px 的效果。`
> - `将 http://localhost:3000 1:1 捕获到 vibit，并基于项目本地 Tailwind Token 只重设计商品卡片区域。`
> - `$design-comments`（Codex）或 `/design-comments`（Antigravity）— `检查并处理当前活跃画布上的所有未解决批注。`

### 从源码运行

环境要求：macOS（推荐 `arm64`）或 Windows（`x64`）、Node.js `22+` 与 `pnpm@11`。

```bash
git clone git@github.com:milkmikVC/antielement-design.git
cd antielement-design
pnpm install && pnpm build
pnpm dev:desktop
```

<details>
<summary>开发者文档 — 内置 Skills、本地存储结构与常用命令</summary>

### 内置 AI 宿主 Skills（Codex 与 Antigravity 共享）

| Skill | 职责说明 |
| --- | --- |
| `design-orchestrator` | 协调服务检测、多仓库 / Git Worktree 项目匹配、设计系统门禁、现有网页 1:1 捕获与局部改造、历史画布安全策略、批注闭环与侧栏联动 |
| `design-options` | 在同一画布中并排放置 2–3 个对比鲜明的 `1440px` / `390px` 画板方案 |
| `frontend-prototype` | 编写响应式的单层 HTML 原型画板，并规范生成 `/*EDITMODE-BEGIN*/` 与 `data-dc-id` 锚点 |
| `custom-font` | 跨 Codex 与 Antigravity 设计、版权核验、裁切矢量化并热注入原创 AI 展示字体（`.ttf` + `.woff2`） |
| `custom-icons` | 支持 5 种风格整套图标生成与补齐、单枚图标多方案深浅背景 `16–48 px` 无损预览、画稿多处 `data-ae-icon` 同步替换、单图标版本回退及 `SVG` / `PNG` ZIP 导出 |
| `design-system-extract` | 扫描现有代码库或品牌描述，生成并保存结构化 Design System v2 资源包与双层 `DESIGN.md` 规范 |
| `design-comments` | 读取当前设计稿未关闭批注，对未锁定区域进行手术式局部修改（保留手动样式覆盖）并标记已解决 |

### 本地目录结构

为兼容既有安装与已连接的 AI 宿主，本地项目与运行时目录路径保持为 `~/.antielement-design/`：

```text
~/.antielement-design/
├── daemon.json                         # 守护进程公开服务发现信息（地址、端口、PID、协议版本）
├── daemon-control.json                 # 仅本机可见的控制密钥（0600，不向 AI 宿主暴露）
├── daemon.lock                         # 防止多守护进程冲突的排他启动锁
├── settings.json                       # 全局工作室设置与代码库 Tailwind 编译授权记录
├── runtime/                            # 宿主中立的共享 Studio MCP 运行时
├── codex-marketplace/                  # 本地原生 Codex 插件市场目录
├── cache/thumbnails/                   # 主进程磁盘缓存的静态画板缩略图（LRU）
└── projects/<project-id>/
    ├── manifest.json                   # 项目元数据、关联代码库/Worktree、锁定状态与索引
    ├── DESIGN.md                       # 设计系统规范与设计原则
    ├── design-system/                  # 结构化 Design System v2 资源包（Tokens、文档、资产）
    ├── fonts/                          # 注入字体与 AI 定制字体（含 _forge/ 锻造记录）
    ├── icons/                          # 图标任务、候选与定稿版本、预览及 ZIP 导出
    ├── archives/                       # 压缩归档后的设计稿存储目录
    └── artifacts/<artifact-id>/
        ├── index.html                  # 单层画布文件（<section data-ae-frame>）
        ├── locks.json                  # 画板与元素级锁定配置
        └── comments.json               # 画布钉选批注队列
```

### Monorepo 常用命令

| 命令 | 说明 |
| --- | --- |
| `pnpm build` | 构建 `@antielement/shared`、`@antielement/font-forge`、`@antielement/icon-forge`、`@antielement/daemon`、`@antielement/mcp-server` 与 `@antielement/desktop` |
| `pnpm typecheck` | 对全部工作区包执行严格 TypeScript 类型检查 |
| `pnpm test` | 运行全部 Vitest 单元测试与端到端集成测试 |
| `pnpm dev:desktop` | 以开发模式启动 Electron 桌面端 |
| `pnpm dev:daemon` | 单独运行本地 HTTP / WebSocket 守护进程 |
| `pnpm version:check` | 校验所有包清单、浏览器扩展、插件清单与 `CHANGELOG.md` 版本一致性 |
| `pnpm dist:mac` | 构建并打包 macOS `arm64` `.dmg`、`.zip` 与 `checksums.sha256` |
| `pnpm dist:win` | 构建并打包 Windows `x64` NSIS `.exe` 安装包与校验清单 |

关于产品边界、系统架构、ADR 决策与浏览器扩展权限审计，可继续查阅 [docs/README.md](docs/README.md)、[docs/product/vision.md](docs/product/vision.md)、[docs/architecture/overview.md](docs/architecture/overview.md) 与 [packages/browser-extension/README.md](packages/browser-extension/README.md)。

</details>
