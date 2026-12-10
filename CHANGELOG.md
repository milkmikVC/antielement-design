# Changelog

All notable changes to Antielement Design will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.6] - 2026-12-11

### 中文

新增设计稿压缩归档、12 款中英文精选内置字体与 Agent 实时编辑动效，迭代画稿时自动保留画布视角与手动样式修改，并修复 Windows 一键更新、端口冲突与 Play 播放滚动问题。

#### 升级提示
- **Windows 用户请手动下载安装包覆盖安装或卸载重装**：由于此前版本（v0.1.5）的 Windows 更新脚本存在缺陷，无法通过应用内一键更新升级至本版本。请前往 GitHub Releases 重新下载 0.1.6 安装包直接覆盖安装（或卸载旧版后重装），本地项目与设计稿数据不会丢失；升级到 v0.1.6 后即可正常使用应用内一键更新。

#### 新增
- 新增设计稿压缩归档功能，支持将不活跃的设计稿一键压缩归档以节省本地空间；首页新增「显示已归档」筛选开关，可随时查看归档体积并一键解压恢复（完整保留画布源码、批注与锁定状态）。
- 内置 12 款中英文精选开源字体（7 款离线英文字体与 5 款按需加载中文字体，涵盖 Google Sans、Inter、Space Grotesk、JetBrains Mono、MiSans、思源黑体、霞鹜文楷等），可在选字器、画布预览与 AI 生成中开箱即用。
- 新增 Agent 实时编辑进度提示与目标画板骨架加载/完成动效，并在首页卡片同步显示「Agent 编辑中…」状态，让 AI 协作修改画稿的过程直观可见。

#### 变更
- 优化 AI 迭代已有设计稿时的联动体验：当前已打开目标设计稿时不再重置画布缩放、平移位置与视图模式，并默认自动保留你在桌面端手动微调的元素样式，避免被后续生成覆盖。
- 优化批注显示与界面稳定性：已解决批注现默认在画布和侧栏自动隐藏，新增「未处理 / 已解决」显隐切换开关与状态图标；同时统一各侧栏与弹窗的滚动条占位，消除内容变化时的界面抖动。
- 统一中英文界面中的「画板 / Artboard」术语，并升级 Antigravity 连接状态为主动检测，在线状态指示更准确。

#### 修复
- 修复 Windows 应用内一键更新无法正确触发管理员权限（UAC）提权导致更新失败的问题；取消授权时保留已下载并校验的安装包，再次点击无需重新下载。
- 修复 Windows 环境下默认本地端口被占用或被系统保留时桌面端与插件无法启动或连接的问题，现会自动切换至可用端口。
- 修复单页原生 HTML 设计稿在画布 Play 播放模式下滚轮失效、`position: sticky` 吸顶及滚动交互无法生效的问题。

### English

Added compressed artifact archiving, 12 curated EN/ZH built-in fonts, and live Agent editing animations; preserved canvas state and manual style overrides across AI iterations; and fixed Windows one-click updates, port conflicts, and Play mode scrolling.

#### Upgrade Notice
- **Windows users: please download the 0.1.6 installer manually to overwrite or reinstall**: Because the Windows update script in v0.1.5 had an elevation bug, in-app one-click updates cannot upgrade from v0.1.5 to v0.1.6. Please download the `0.1.6` installer from GitHub Releases and run it to overwrite your existing installation (or uninstall the previous version and reinstall). Your local projects and designs will remain intact, and in-app updates will work normally from v0.1.6 onward.

#### Added
- Added compressed artifact archiving to save local disk space on inactive designs, along with a "Show archived" filter on Home to inspect archive sizes and restore designs with their source, comments, and locks intact.
- Added 12 curated English and Chinese built-in open-source fonts (7 bundled offline English fonts and 5 on-demand Chinese fonts, including Google Sans, Inter, Space Grotesk, JetBrains Mono, MiSans, Noto Sans SC, and LXGW WenKai), ready to use across the font picker, canvas, and AI generation.
- Added live Agent activity indicators with target artboard skeleton and completion animations, plus an "Agent editing…" badge on Home cards so AI edits are visible in real time.

#### Changed
- Preserved your current canvas zoom, pan position, view mode, and manual element style overrides when AI iterates on an open design so manual tweaks are no longer wiped out.
- Auto-hid resolved comments by default on both the canvas and Notes drawer, added quick visibility toggles and status icons for open and resolved comments, and stabilized scrollbar gutters to prevent layout shift.
- Unified "Artboard" terminology across the interface and upgraded Antigravity connection detection to active probing for more accurate online status.

#### Fixed
- Fixed Windows in-app one-click updates failing to elevate with administrator (UAC) privileges, and preserved the verified installer cache if elevation is cancelled so retrying does not re-download.
- Fixed local service startup failures when the default local port is occupied or reserved by the OS (especially on Windows) by automatically falling back to an available port.
- Fixed mouse wheel scrolling, `position: sticky` behavior, and scroll interactions inside canvas Play mode for native single-HTML designs.

## [0.1.5] - 2026-12-09

### 中文

正式支持 Windows 桌面端安装、插件连接与应用内一键更新，优化 macOS 窗口圆角视觉，并修复原型播放模式的滚轮滚动与圆角裁切问题。

#### 新增
- 新增 Windows 桌面版安装包，支持自定义安装路径（自动补全应用目录）及应用内检查与一键静默更新。
- 新增 Windows 端原生标题栏、系统快捷键提示与 Antigravity 插件一键安装连接支持。

#### 变更
- 优化 macOS 窗口与内容舞台的同心圆角比例，使亮色外壳与画布边缘衔接更自然。

#### 修复
- 修复原型播放模式下画板圆角裁切异常、滚轮无法正常滚动以及「适应画板」视图顶部留白偏差的问题。

### English

Added full Windows desktop support with installer, Antigravity plugin connection, and one-click in-app updates, refined macOS concentric window corners, and fixed prototype playback scrolling and corner clipping.

#### Added
- Added the Windows desktop installer with customizable install directory (auto-appending the app folder) and SHA-256 verified one-click in-app updates.
- Added Windows-native titlebar controls, platform-aware shortcut labels, and one-click Antigravity plugin installation and connection.

#### Changed
- Refined concentric window and canvas stage corner radii on macOS for cleaner alignment between the window frame and workspace surface.

#### Fixed
- Fixed artboard corner clipping, mouse wheel scrolling inside prototype playback mode, and top-gap alignment in Fit view.

## [0.1.4] - 2026-12-08

### 中文

新增工作区字体注入与实时选字器，优化设计系统侧栏视觉，并修复修改字体与样式后画布刷新、属性栏清空的问题。

#### 新增
- 支持通过 MCP 向项目或单个画稿工作区注入候选字体（本地字体文件、在线字体链接或 Google Fonts），并实时同步至桌面端供快速对比。
- 属性面板与设计系统排版编辑器升级为可搜索的实时选字器，聚合「项目字体」与本机已安装「本机字体」，支持字形预览与悬停即时试看。

#### 变更
- 重做设计系统左侧导航栏视觉，融入窗口浅灰外壳与圆角画布语言，统一选中态配色并默认折叠组件分组。

#### 修复
- 修复修改元素字体、样式或设计系统排版后画布整页闪烁刷新、当前选中元素丢失、属性栏被清空及撤销历史重置的问题。
- 修复字体选择器此前列出大量未加载的无效字体导致切换后字形无变化的问题。

### English

Added workspace font injection and a live searchable font picker, refined the Design System sidebar styling, and fixed canvas reloads after font or style edits.

#### Added
- Added MCP workspace font injection for projects and individual artifacts (local font files, remote font URLs, or Google Fonts) with instant live sync to the desktop app for side-by-side comparison.
- Upgraded both the element Properties Drawer and Design System typography editor to a searchable font picker with real typeface previews and instant hover preview across Project Fonts and installed System Fonts.

#### Changed
- Refined the Design System left sidebar to blend seamlessly with the window chrome and elevated rounded canvas, removing hardcoded blue highlights and collapsing component groups by default.

#### Fixed
- Fixed full-canvas reloads, lost element selection, cleared properties drawer, and wiped undo history after editing element fonts, inline styles, or Design System tokens.
- Fixed broken hardcoded font options that had no loaded font faces and fell back to the same default typeface.

## [0.1.3] - 2026-12-08

### 中文

优化桌面端浮层、选色器、字体编辑器与各类弹框的点击收起交互体验。

#### 修复
- 修复设计系统选色器与字体编辑器打开后，点击画布区域、顶部标题栏或按 Esc 键无法关闭的问题，并在关闭时自动保存已输入的数值改动。
- 修复画板导出菜单、顶部下拉菜单右键点击以及导入与各类确认弹框在顶部拖拽区域点击时无法正常关闭的问题。

### English

Improved outside-click and Escape dismissal reliability across desktop popovers, token editors, and modal dialogs.

#### Fixed
- Fixed Design System color and typography editors not closing when clicking the canvas, titlebar, or pressing Escape, while preserving pending input edits on dismiss.
- Fixed artboard export menus, toolbar popovers on right-click, and import/confirmation dialogs not dismissing cleanly when clicking outside or along the top window drag bar.

## [0.1.2] - 2026-12-08

### 中文

新增中英双语界面、应用内自动更新、画布右键菜单与撤销重做、四层锁定保护，以及更流畅的缩放与更新日志体验。

#### 新增
- 新增简体中文与英文界面及首页、画布顶栏一键语言切换。
- 新增 macOS 应用内版本检查与一键更新能力，并在打开 GitHub 限流时自动回退至网页端获取版本。
- 新增画布右键上下文菜单，支持复制为 PNG 图片、复制 HTML、复制/粘贴样式、翻转、移至首尾、快速编组及锁定等操作。
- 新增画布操作撤销与重做（⌘Z / ⇧⌘Z），支持最多 50 步元素编辑与样式微调历史记录。
- 新增设计稿、画板、元素与设计系统的锁定保护，防止误改关键界面内容。
- 新增结构化设计系统侧栏、规范阅读器与可视化 Token 微调，并支持导入新版设计系统归档。

#### 变更
- 重做版本更新弹窗为简洁双语视图，聚焦用户感知的功能新增与修复说明。
- 优化画布平移缩放性能，减少缩放过程中的卡顿；精简锁按钮、Play 按钮及首页语言切换图标细节。

### English

Added English/Chinese UI localization, in-app macOS updates, canvas context menu & undo/redo, lock protection, and smoother canvas zoom and release notes.

#### Added
- Added Simplified Chinese and English UI localization with one-click language switching from Home and canvas toolbars.
- Added macOS in-app update checking and one-click updates with automatic GitHub web fallback when REST API rate limits occur.
- Added a canvas right-click context menu with Copy as PNG, Copy HTML, copy/paste styles, flip, reorder, wrap in flex/grid, and lock actions.
- Added 50-step canvas Undo and Redo (⌘Z / ⇧⌘Z) across element mutations and inline style edits.
- Added lock protection for artifacts, artboards, elements, and design systems to prevent unintended edits.
- Added a structured Design System sidebar, spec viewer, visual token editors, and updated bundle import support.

#### Changed
- Redesigned the What's New & Updates dialog with concise bilingual, user-facing release notes.
- Optimized canvas zoom and pan responsiveness and refined the lock toggle, Play button, and Home language button.

## [0.1.1] - 2026-12-07

### 中文

优化 macOS 安装体验，修复下载后无法正常打开的问题。

#### 修复
- 修复 macOS 安装包下载后提示应用已损坏的问题，现在可在系统设置的「隐私与安全性」中正常允许打开。

#### 变更
- 更新产品介绍与 macOS 首次启动指引。

### English

Improved macOS installation so downloaded builds open reliably.

#### Fixed
- Fixed an issue where downloaded macOS builds could be reported as damaged; the app can now be approved normally in System Settings → Privacy & Security.

#### Changed
- Updated product overview and first-launch guidance for macOS.

## [0.1.0] - 2026-12-07

### 中文

Antielement Design 首个 macOS 桌面版发布，支持与 Antigravity 协同完成设计稿预览、标注与迭代。

#### 新增
- 支持多画板总览与单页原型视图，支持画板快速切换与可交互的 Play 预览模式。
- 支持将单个画板或整套设计稿导出为 PNG（1x / 2x）、PDF、HTML 或打包归档。
- 支持画布钉选评论、选中元素微调样式，并与本地项目实时同步。
- 内置 Antigravity 插件，支持一键安装、更新与连接。
- 支持导入设计稿 HTML、压缩包或目录，并自动识别或提取设计系统。

#### 修复
- 修复 Play 模式下画面交互被遮挡的问题，以及部分画板导出时卡住的情况。
- 修复在画布与首页打开的导出、操作菜单无法通过点击外部或按 Esc 关闭的问题。

### English

Initial macOS release of Antielement Design for previewing, annotating, and iterating on designs with Antigravity.

#### Added
- Multi-artboard canvas overview and focused single-page view with quick artboard switching and interactive Play mode.
- Native export for individual artboards or full artifacts in PNG (1x / 2x), PDF, HTML, and ZIP archives.
- Pinned canvas comments and inline element style adjustments synced live with your local projects.
- Bundled Antigravity plugin with one-click install and update from the desktop app.
- Support for importing HTML files, ZIP archives, and bundle folders with optional design system extraction.

#### Fixed
- Fixed blocked interactions in Play mode and stalls when exporting certain artboards.
- Fixed export and action popovers not closing on outside clicks or pressing Escape.
