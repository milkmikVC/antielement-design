<div align="center">
  <img src="apps/desktop/build/icon.svg" alt="Antielement Design" width="84" height="84" />
  <h1>Antielement Design</h1>
  <p>
    <strong>源于 Claude Design，不止于 Claude Design。</strong><br />
    为 <strong>Antigravity</strong> 与 <strong>ChatGPT (Codex)</strong> 打造的开源、纯本地独立可视化设计工作室，支持 macOS 与 Windows。
  </p>
  <p>
    <a href="https://antielement-design.com/"><img src="https://img.shields.io/badge/官网-antielement--design.com-c86446?style=flat-square" alt="官方网站" /></a>
    <a href="https://github.com/milkmikVC/antielement-design/releases/latest"><img src="https://img.shields.io/github/v/release/milkmikVC/antielement-design?label=release&color=111318&style=flat-square" alt="最新版本" /></a>
    <img src="https://img.shields.io/badge/platform-macOS%20arm64%20%7C%20Windows%20x64-374151?style=flat-square" alt="平台 macOS arm64 | Windows x64" />
    <img src="https://img.shields.io/badge/license-GPL--3.0-16804d?style=flat-square" alt="协议 GPL-3.0" />
  </p>
  <p>
    <a href="https://antielement-design.com/">官方网站</a> ·
    <a href="https://github.com/milkmikVC/antielement-design/releases/latest">下载安装包</a> ·
    <a href="README.md">English</a> ·
    <strong>简体中文</strong>
  </p>
</div>

**Antielement Design** 源于 **Claude Design** 多画板工作流，为 **Antigravity** 与 **ChatGPT (Codex)** 打造专注、高速的独立本地可视化画布桌面端，原生支持 **Apple Silicon macOS** 与 **Windows**。

无需第二套 AI 对话框，无需额外购买高价设计会员，告别 BYOK API Key 与不稳定的第三方中转：**你正在使用的 AI 宿主始终是唯一大脑**，直接依托已有 Google 或 OpenAI 订阅全速出图。改字号、换字体、调间距与配色等日常微调全部在本地实时回写 HTML，**零额度消耗**；所有设计稿、设计系统、定制字体与批注均以清晰文件保存在你的电脑上 —— **GPL-3.0 全开源、无需登录、100% 本地隐私**。

<p align="center">
  <img src="docs/assets/screenshot-canvas-zh.png" alt="Antielement Design 多画板可视化画布界面" width="100%" />
</p>

## 核心特性

- **双 AI 宿主原生支持（Antigravity + ChatGPT / Codex）· 零 BYOK**：在顶栏「**AI 宿主连接**」中心一键接入 **Antigravity** 与 **ChatGPT (Codex)**（支持 ChatGPT/Codex 桌面端、Codex CLI 与 IDE 扩展），零侵入用户全局 `AGENTS.md`。两大宿主平等共享同一套本地项目、设计系统、定制字体与四层锁治理，支持侧栏 Tab 联动、按宿主标识实时编辑状态，以及批注抽屉一键「**复制批注给 AI 处理**」。
- **现有网页 1:1 实时捕获与局部 Tailwind 重设计**：告别把现有页面重新手写一遍的低效流程。提供内置无头捕获、支持免登录预览受保护页面的网络 Mock 捕获、拖拽即用的**一键书签**，以及随安装包内置的开源 **Chrome / Edge 浏览器扩展**（仅申请当前标签页权限）。捕获后自动生成锁定的 1:1 原始基线画板与可编辑改造方案画板；在「**关联代码库**」中关联项目（自动识别同仓 Git Worktree）并经二次确认授权本地编译后，AI 可只改动目标区域并直接复用项目真实的 Tailwind 类与设计 Token。
- **按需 AI 定制展示字体工坊（`.ttf` + `.woff2`）**：默认基于经核验的 SIL OFL 开源字体骨架并内置商业字体版权风险审查，按需生成并纯本地编译标准 `.ttf` 与 `.woff2` 原创展示字体（支持英文展示字集 `A–Z & !` 及扩展 `a–z` / `0–9`，以及中文 Hero 标题按需子集与多批次自动合并），零 Python 依赖。编译完成即热注入画布，可在选字器查看覆盖字符并一键导出含 `.ttf`、`.woff2`、CSS 引入代码与衍生授权说明的完整字体包。
- **极速多画板画布与 Agent 实时协作**：并排对比 `1440px` 桌面端或 `390px` 移动端方案画板，支持硬件加速缩放平移、50 步撤销重做、右键快捷操作（**复制为 PNG**、**复制 HTML**、复制/粘贴样式、调序、编组）、**单画板视图**（`填充` / `适应`）与可交互 **Play** 预览；AI 迭代时实时展示按宿主标识的进度与画板骨架动效，自动保留当前画布视角、手动样式微调与未打开的历史画稿。
- **12 款中英文精选内置字体 + 实时可搜索选字器**：内置 7 款离线英文字体（`Google Sans`、`Inter`、`Plus Jakarta Sans`、`Space Grotesk`、`Playfair Display`、`Instrument Serif`、`JetBrains Mono`）与 5 款按需加载中文字体（`MiSans`、思源黑体、思源宋体、霞鹜文楷、得意黑），统一聚合项目注入字体、AI 定制字体与本机字体，悬停即时试看字形。
- **结构化设计系统与四层锁定保护**：专属**设计系统侧栏**集中管理色板、字阶、Token 可视化微调、组件预览与 `DESIGN.md` 规范；支持对设计系统、设计稿、画板与单个元素进行四层锁定，由桌面端与 MCP 服务共同拦截误改。
- **钉选批注、压缩归档与原生导出**：在画布任意元素上钉选批注（已解决批注默认自动隐藏并支持快捷切换），支持一键压缩归档不活跃设计稿以节省空间，支持导入 Claude Design `.html` / `.zip` 归档，一键导出 `1x`/`2x` PNG、PDF、HTML 或 ZIP，并支持 macOS 与 Windows 应用内一键更新。

<p align="center">
  <img src="docs/assets/screenshot-design-system-zh.png" alt="Antielement Design 结构化设计系统侧栏与 Token 画布" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/screenshot-home-zh.png" alt="Antielement Design 首页设计稿画廊" width="100%" />
</p>

## 核心工作流

| 使用场景 | 协作方式 |
| --- | --- |
| **从零探索多套方向** | 让 Antigravity 或 Codex 在同一画布中生成 2–3 套对比鲜明的 `1440px` / `390px` 画板方案，并排比选、零额度消耗本地微调并锁定定稿区域。 |
| **现有项目 1:1 捕获与局部改造** | 通过 MCP 或首页「**捕获页面**」（一键书签 / 浏览器扩展）将运行中的本地或已登录页面 1:1 推送到画布，在「**关联代码库**」中授权本地样式编译后，对照锁定基线精准重设计局部模块。 |
| **提取并演进设计系统** | 扫描现有代码库或品牌描述生成结构化 Design System v2 与 `DESIGN.md`，在专属侧栏可视化调整 Token，定稿后一键锁定。 |
| **定制品牌 Hero 展示字体** | 让 AI 基于 SIL OFL 开源骨架定制英文展示字或中文 Hero 标题子集，即时应用到画布比选，并在选字器一键导出 `.ttf` + `.woff2` + 授权说明包。 |
| **打点批注闭环精修** | 在任意元素上钉选批注，运行 `/design-comments`（Antigravity）、`$design-comments`（Codex），或在批注抽屉点击「**复制批注给 AI 处理**」精准迭代且不覆盖手动微调。 |

## 快速开始

### 1. 安装桌面端应用

- **macOS（Apple Silicon / `arm64`）**：前往 [GitHub Releases](https://github.com/milkmikVC/antielement-design/releases/latest)（或 [antielement-design.com](https://antielement-design.com/)）下载 `.dmg` 安装包，将 **Antielement Design.app** 拖入 **Applications（应用程序）**。
- **Windows（`x64`）**：前往 [GitHub Releases](https://github.com/milkmikVC/antielement-design/releases/latest)（或 [antielement-design.com](https://antielement-design.com/)）下载 `Antielement-Design-Setup-<version>-x64.exe` 安装包并运行安装。

> [!NOTE]
> - **macOS**：安装包采用本地 ad-hoc 签名（未使用付费 Apple Developer ID 公证），首次打开请在 **系统设置 → 隐私与安全性** 点击 **仍要打开**，或在终端执行 `xattr -dr com.apple.quarantine "/Applications/Antielement Design.app"`。
> - **Windows**：安装包暂未配置代码签名证书，首次运行若触发 SmartScreen 提示，点击 **更多信息 → 仍要运行** 即可。安装完成后双端均支持在应用内检查并一键更新。

### 2. 连接 AI 宿主

启动 **Antielement Design**，点击顶栏「**连接 AI**」（或「**AI 宿主**」）：

- **Antigravity**：在 **Antigravity** 标签页点击「**安装插件**」，自动安装至 `~/.gemini/config/plugins/antielement-design`（Windows 下为 `%USERPROFILE%\.gemini\config\plugins\antielement-design`），随后**重启 Antigravity**（或新开窗口）。
- **ChatGPT (Codex)**：在 **ChatGPT (Codex)** 标签页点击「**安装插件**」，自动注册本地原生 Codex 插件（兼容 ChatGPT/Codex 桌面端、Codex CLI 与 IDE 扩展，不修改 `~/.codex/AGENTS.md`），随后新建对话并 `@Antielement Design` 即可使用。

> [!IMPORTANT]
> 安装或自动同步更新插件后，请**重启 Antigravity** 或**开启新的 Codex 对话**，以确保加载最新的 `studio` MCP 工具与设计技能。

### 3. 可选：从浏览器捕获已登录页面

点击首页顶栏「**捕获页面**」，可通过本机 `127.0.0.1` 将当前浏览页面直接推送到画布：

- **一键书签**：将「**捕获到 Antielement**」拖到浏览器书签栏，在 `localhost` 开发页点击即可捕获。
- **浏览器扩展**：点击「**打开目录**」，在 `chrome://extensions`（或 `edge://extensions`）开启开发者模式并加载内置的开源 MV3 扩展（仅申请 `activeTab` 权限，无任何远端上报），可稳定捕获 HTTPS 及严格 CSP 的已登录网页。

> [!TIP]
> 可以直接尝试以下提示词开启设计协作（在 ChatGPT / Codex 中加上 `@Antielement Design`）：
> - `在 Antielement Design 中为我的产品探索 2 个不同风格的 1440px 定价页方案。`
> - `将 http://localhost:3000 1:1 捕获到 Antielement Design，并基于项目现有 Tailwind 样式只重设计顶部数据概览区域。`
> - `为这个首页主标题定制一款高对比度衬线展示字体，编译并应用到当前画布。`
> - `/design-comments`（Antigravity）或 `$design-comments`（Codex）— `检查并处理当前设计稿上的未解决批注。`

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

### 内置 AI 宿主 Skills（Antigravity 与 Codex 共享）

| Skill | 职责说明 |
| --- | --- |
| `design-orchestrator` | 协调服务检测、多仓库 / Worktree 项目匹配、设计系统门禁、现有网页 1:1 捕获与局部改造、历史画布安全策略、批注闭环与打开侧栏 |
| `design-system-extract` | 扫描现有代码库或品牌描述，生成并保存结构化 Design System v2 资源包与双层 `DESIGN.md` 规范 |
| `design-options` | 在同一画布中并排放置 2–3 个对比鲜明的 `1440px` / `390px` 画板方向 |
| `frontend-prototype` | 编写响应式的单层 HTML 原型画板，并规范生成 `/*EDITMODE-BEGIN*/` 与 `data-dc-id` 锚点 |
| `design-comments` | 读取当前设计稿未关闭批注，对未锁定区域进行精准修改（保留手动样式覆盖）并标记已解决 |
| `custom-font` | 跨 Antigravity 与 Codex 设计、版权核验、编译并热注入原创 AI 展示字体（`.ttf` + `.woff2`） |
| `custom-icons` | 生成与扩充图标、单枚迭代与回退、按名称应用到画稿并导出 SVG 或 PNG |

### 本地目录结构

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
    ├── icons/                          # 图标任务、候选与定稿版本、预览和 ZIP 导出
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

关于架构边界、ADR 决策与浏览器扩展权限审计，可继续查阅 [docs/architecture/overview.md](docs/architecture/overview.md)、[docs/README.md](docs/README.md) 与 [packages/browser-extension/README.md](packages/browser-extension/README.md)。

</details>
