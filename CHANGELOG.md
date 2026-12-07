# Changelog

All notable changes to Antielement Design will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
