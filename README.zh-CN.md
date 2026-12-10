<div align="center">
  <img src="apps/desktop/build/icon.svg" alt="Antielement Design" width="84" height="84" />
  <h1>Antielement Design</h1>
  <p>
    <strong>源于 Claude Design，不止于 Claude Design。</strong><br />
    为 <strong>Antigravity</strong> 打造的开源、纯本地独立可视化设计画布，支持 macOS 与 Windows。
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

**Antielement Design** 源于 **Claude Design** 工作流，为 **Antigravity** 打造安静、专注的独立可视化画布桌面端，原生支持 **Apple Silicon macOS** 与 **Windows**，让探索、精修与交付一气呵成。

无需第二套 AI 对话框，无需额外购买高价设计会员，告别昂贵的 BYOK API Key 与不稳定的第三方中转：**Antigravity 始终是你唯一的 AI 大脑**，只需你的 Google 订阅即可全速出图。调间距、换字体、改颜色等日常微调完全在本地即时完成，**零额度消耗**；所有设计稿、设计系统与批注均以清晰文件保存在本地电脑 —— **GPL-3.0 全开源、无需登录、100% 本地隐私**。

<p align="center">
  <img src="docs/assets/screenshot-canvas-zh.png" alt="Antielement Design 极简多画板画布界面" width="100%" />
</p>

## 核心特性

- **直接消耗 Antigravity 额度，零额外成本**：只需已有 Google 订阅即可通过 Antigravity 全速出图，不填 API Key、不用第三方中转、无额外订阅焦虑；改字号、调边距、换圆角等日常微调直接在本地实时回写 HTML，不消耗任何额度。
- **精选 Claude Design 规范与内置 Skills**：内置反同质化审美准则与 5 个渐进式设计 Skills，让 Gemini 真正理解设计规范与排版层次；画布批注与设计系统持续回流，越改越贴合品牌风格。
- **极速多画板画布与 Agent 实时协作**：并排对比 `1440px` 桌面端或 `390px` 移动端方案画板，支持硬件加速缩放平移、50 步撤销重做、右键快捷操作（**复制为 PNG**、**复制 HTML**、复制/粘贴样式、调序、编组）、**单画板视图**（`填充` / `适应`）与可交互 **Play** 预览；AI 迭代画稿时实时呈现 Agent 编辑进度与目标画板骨架动效，并自动保留当前画布视角与手动样式修改。
- **12 款中英文精选内置字体 + 工作区字体注入**：开箱内置 7 款离线英文字体（`Google Sans`、`Inter`、`Plus Jakarta Sans`、`Space Grotesk`、`Playfair Display`、`Instrument Serif`、`JetBrains Mono`）与 5 款按需加载中文字体（`MiSans`、思源黑体、思源宋体、霞鹜文楷、得意黑），支持通过 MCP 注入项目或画稿候选字体，实时选字器悬停即预览。
- **结构化设计系统与四层锁定保护**：专属**设计系统侧栏**集中呈现色板、字阶、Token 可视化微调、组件预览与 `DESIGN.md` 规范文档；支持对设计系统、设计稿、画板与单个元素进行四层锁定，由桌面端与本地守护进程 / MCP 服务共同拦截误改。
- **钉选批注、压缩归档与导入导出**：在任意元素上钉选批注（已解决批注默认自动隐藏并支持快捷显隐切换），在 Antigravity 中运行 `/design-comments` 精准迭代；支持一键压缩归档不活跃设计稿以节省本地空间；支持拖放导入 Claude Design `.html` / `.zip` 归档，一键导出 `1x`/`2x` PNG、PDF、HTML 或打包归档，并支持双端应用内检查与一键更新。
- **GPL-3.0 全开源 · 无需登录 · 100% 本地隐私**：全部源码公开透明、无付费解锁墙；不强制注册账号、不绑云端工作区；每一页设计稿、规范与批注都只留在你的电脑上，绝不上传第三方服务器。

<p align="center">
  <img src="docs/assets/screenshot-design-system-zh.png" alt="Antielement Design 结构化设计系统侧栏与 Token 画布" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/screenshot-home-zh.png" alt="Antielement Design 首页设计稿画廊" width="100%" />
</p>

## 工作流程

1. **在 Antigravity 中发起设计** — 让 Antigravity 从现有代码库提取结构化设计系统，或在同一画布中探索 2–3 个不同方向的界面画板，桌面端会自动打开并实时呈现 Agent 编辑进度。
2. **在画布中微调与锁定** — 并排浏览对比不同方案，零额度消耗直接微调字体、配色与布局，右键快速复制图像/样式或调整层级，锁定满意的画板或元素，并在需要结构重构的地方钉选批注。
3. **迭代修改与导出交付** — 在 Antigravity 中运行 `/design-comments`，AI 只针对未锁定目标精准解决批注且不覆盖你手动微调过的样式；定稿后可一键导出高清图、PDF 或直接将 HTML/CSS 投入生产。

## 快速开始

### macOS（Apple Silicon / `arm64`）

1. 前往 [GitHub Releases](https://github.com/milkmikVC/antielement-design/releases/latest)（或 [antielement-design.com](https://antielement-design.com/)）下载 `.dmg` 安装包，打开后将 **Antielement Design.app** 拖入 **Applications（应用程序）**。
2. 启动 **Antielement Design**，点击顶栏 **从 Antigravity 开始 → 安装插件**，即可将内置的零依赖插件一键安装至 `~/.gemini/config/plugins/antielement-design`。

> [!NOTE]
> 当前 macOS 安装包使用本地 ad-hoc 签名（未使用付费 Apple Developer ID 公证），首次打开时系统可能会提示拦截。可在 **系统设置 → 隐私与安全性** 中点击 **仍要打开**，或在终端执行：
> ```bash
> xattr -dr com.apple.quarantine "/Applications/Antielement Design.app"
> ```

### Windows（`x64`）

1. 前往 [GitHub Releases](https://github.com/milkmikVC/antielement-design/releases/latest)（或 [antielement-design.com](https://antielement-design.com/)）下载 `Antielement-Design-Setup-<version>-x64.exe` 安装包并运行安装。
2. 启动 **Antielement Design**，点击顶栏 **从 Antigravity 开始 → 安装插件**，即可将内置插件一键安装至 `%USERPROFILE%\.gemini\config\plugins\antielement-design`。

> [!NOTE]
> 当前 Windows 安装包暂未配置代码签名证书，首次运行时 Windows Defender SmartScreen 可能提示未知发布者，点击 **更多信息 → 仍要运行** 即可。安装完成后可在应用内直接检查并一键更新后续版本。

> [!IMPORTANT]
> 安装或更新插件后，请**重启 Antigravity**（或新开窗口），以确保加载最新的 `studio` MCP 工具与设计 Skills。

### 从源码运行

环境要求：macOS（推荐 `arm64`）或 Windows（`x64`）、Node.js `22+` 与 `pnpm@11`。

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
> - `/design-comments 检查并处理当前设计稿上的未解决批注。`

<details>
<summary>开发者文档 — 内置 Skills、本地存储结构与常用命令</summary>

### 内置 Antigravity Skills

| Skill | 职责说明 |
| --- | --- |
| `design-orchestrator` | 协调设计系统检查、多方案探索、原型生成、批注迭代、锁定状态校验以及打开 Studio 侧栏 |
| `design-system-extract` | 扫描代码库或品牌描述，生成并保存结构化 Design System v2 包与双层 `DESIGN.md` 规范 |
| `design-options` | 在同一画布中并排放置 2–3 个对比鲜明的 `1440px` / `390px` 画板方向 |
| `frontend-prototype` | 编写高完成度的单层 HTML 原型画板，并规范生成 `/*EDITMODE-BEGIN*/` 与 `data-dc-id` 锚点 |
| `design-comments` | 读取当前设计稿中的未关闭批注，对未锁定区域进行精准修改并标记已解决 |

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
    ├── fonts/                          # 项目级工作区注入字体
    ├── archives/                       # 压缩归档后的设计稿存储目录
    └── artifacts/<artifact-id>/
        ├── index.html                  # 单层画布文件（<section data-ae-frame>）
        ├── locks.json                  # 画板与元素级锁定配置
        └── comments.json               # 画布钉选批注队列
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
| `pnpm dist:mac` | 构建并打包 macOS `arm64` `.dmg`、`.zip` 与 `checksums.sha256` |
| `pnpm dist:win` | 构建并打包 Windows `x64` NSIS `.exe` 安装包与校验清单 |

关于架构边界、协议契约与 ADR 决策，可继续查阅 [docs/architecture/overview.md](docs/architecture/overview.md) 与 [docs/README.md](docs/README.md)。

</details>
