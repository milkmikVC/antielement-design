# Motion 视频产物契约与原生 HyperFrames 集成架构

> Status: Current
> Last reviewed: 2026-12-29
> Applies to: `~/.vibit` home migration, `kind: "motion"` directory & sidecar contract, Opaque Sealed Preview `MessagePort` protocol, Level A/B/C editability, spatiotemporal comments, streaming ZIP archive, externalized `Resources/motion-engine` packaging, and license boundaries.

本文档记录已落地并通过全链路验收的 **Motion 视频创作线（`kind: "motion"` · 原生集成 `@hyperframes/*@0.10.81`）** 协议契约、存储结构、打包机制与合规边界（参见 [ADR-0008](../adr/0008-native-hyperframes-motion-workbench.md)）。

---

## 1. 跨线物理隔离与 `~/.vibit` 全局主目录迁移

### 1.1 物理模块隔离

Motion 视频工作台与普通 HTML 设计画布（`kind: "design"` / `"design-system"`）在代码、路由与运行时上完全正交隔离：

| 层次 | 物理路径 / 前缀 | 职责说明 |
| --- | --- | --- |
| **共享契约** | `packages/shared/src/videoMotionTypes.ts` | `MotionVibitMeta`、`MotionCompositionOutline`、3 档可编辑性、时空批注三态、多层锁、渲染任务与工具链状态类型（`DAEMON_PROTOCOL_VERSION = 6`） |
| **渲染与媒体引擎** | `packages/motion-engine/` | `ManagedToolchainManager`、独立 `motionWorkerEntry.js` Producer 子进程、`@hyperframes/lint` + 无头 `visualSweep`、FFmpeg 探测/波形/转码与 `libvpx-vp9` Alpha 像素校验 |
| **Daemon 领域服务** | `packages/daemon/src/videoMotion/` | `VideoMotionService`、Acorn AST 共享 Tween 拆分、`MotionStreamArchiveService`、`RenderQueueManager`、`206 Range` 预览流与外部 HyperFrames 目录/ZIP 导入器 |
| **HTTP 路由空间** | `/api/video-motion/*`<br/>`/api/projects/:pid/artifacts/:aid/video-motion/*` | 运行时脚本托管、工具链诊断/安装、合成大纲与补丁、多层锁、媒体/字幕/品牌同步/交付封存、独立渲染队列与 `206` 媒体流 |
| **桌面原生工作台** | `apps/desktop/src/renderer/src/workbenches/motion/` | `MotionWorkbench`（隔离舞台、多轨时间轴、字幕轨、免 FFmpeg Chromium 原生媒体探测、属性/时空批注/三版本导出抽屉） |
| **MCP 与双宿主技能** | `plugin/mcp-server/src/videoMotionTools.ts`<br/>`plugin/skills/motion-video/` | 7 个正交 Motion MCP 工具、`studio-cli.mjs` `motion-*` 子命令与 Antigravity (`/motion-video`) / Codex (`$motion-video`) 离线方法论参考库 |

### 1.2 `~/.vibit` 跨进程崩溃自愈迁移（`ensureVibitHomeMigrated`）

全局数据主目录按 `overrideHome` → `process.env.VIBIT_HOME` → `process.env.ANTIELEMENT_HOME` → 默认 **`~/.vibit`** 解析（`studio-cli.mjs` 优先读取 `~/.vibit/daemon.json`，缺失时回退 `~/.antielement-design/daemon.json`）：

1. **跨进程独立迁移锁**：在 `os.homedir()` 下以 `O_CREAT | O_EXCL` 原子创建 `~/.vibit.migration.lock`（记录 `{ pid, startedAt }`，自动回收已退出死进程锁），确保多个宿主或桌面进程在读取 `daemon.lock` 前不会并发迁移。
2. **五态幂等状态机**：
   - **全新安装**：两目录均不存在时直接初始化 `~/.vibit/`，不创建冗余旧软链；
   - **旧版正常升级**：仅存在真实 `~/.antielement-design` 时，先凭 `daemon-control.json` 请求旧 Daemon 优雅停机，写入 `.migrating-to-vibit` 标记，`fs.rename` 至 `~/.vibit`，并在旧路径补建指向 `~/.vibit` 的目录软链（macOS/Linux `symlink`，Windows `junction`），最后清理标记；
   - **崩溃中断自愈**：检测到 `~/.vibit/.migrating-to-vibit` 残留时，自动补齐兼容软链并清理事务标记；
   - **双真实目录并存**：两路径均为真实目录时绝不覆盖或删除任一方，以 `~/.vibit` 为唯一主目录并按项目 ID 只读增量拷入旧目录缺失项目；
   - **双宿主同源发现**：未重启的旧宿主进程经软链访问 `daemon.json` 与新进程指向同一物理 inode，零双活脑裂。

---

## 2. Motion Artifact 本地目录契约与不可变快照机制

每个 `kind: "motion"` 作品目录 `~/.vibit/projects/<project-id>/artifacts/<artifact-id>/` 本身即标准 HyperFrames 工程（可直接用 `npx hyperframes lint` 校验）：

```text
~/.vibit/projects/<project-id>/artifacts/<artifact-id>/
├── index.html                  # 根合成（data-composition-id="root", data-width, data-height, data-duration）
├── hyperframes.json            # 标准 HyperFrames 路径配置（blocks: "compositions", assets: "assets"）
├── compositions/               # 场景级子合成（<template><div data-composition-id="...">...</div></template>）
│   ├── scene-01-intro.html
│   └── components/             # 复用动效片段
├── assets/
│   ├── media/                  # 不可变内容哈希媒体（<slug>-<sha256_8>.<ext>，严禁原地覆写！）
│   ├── waveforms/              # 归一化波形峰值 JSON（<stem>.peaks.json，可由 Chromium 或 FFmpeg 生成）
│   ├── captions/               # 统一字幕轨 transcript.json（支持 .srt / .vtt / JSON 导入）
│   ├── brand/                  # 关联品牌资产离线快照（brand-tokens.css, fonts/, icons/, logos/）
│   └── vendor/                 # 本地化离线动画运行时脚本（禁止未本地化外链 CDN）
├── BRIEF.md / SCRIPT.md / STORYBOARD.md   # 可选创意简报、旁白台本与分镜脚本
├── renders/                    # 导出的成片（.mp4 / .webm / .mov / .gif / .zip）
├── releases/                   # 显式固定的正式交付版本封存（<release-id>/ 含成片 + 完整当时源码与品牌素材）
├── motion.vibit.json           # vibit 边车元数据（revision、画幅、fps、brandSnapshot digest、renders、releases）
├── comments.json               # 时空双锚定批注集合
├── locks.json                  # 多层锁（artifact / compositions / elements / tracks）
└── .render-snapshots/          # 渲染期临时 CoW 隔离快照（任务结束 finally 自动清理，永不进入归档或复制）
```

### 2.1 不可变素材契约、CoW 渲染隔离快照与 `releases/` 交付封存

1. **禁止原地覆写**：`POST .../video-motion/media` 导入或裁剪转码任何媒体文件时，一律计算内容 SHA-256 前 8 位生成新文件名 `<slug>-<sha256_8>.<ext>`（`flag: 'wx'`），绝不打开已有文件句柄原地覆写（in-place write）。
2. **写时复制（CoW）渲染快照**：`RenderQueueManager` 启动渲染前调用 `freezeMotionRenderSnapshot` 将当前源码与素材冻结至 `.render-snapshots/<jobId>/`——在 APFS 等支持写时复制的文件系统上使用 `fs.copyFile(src, dst, COPYFILE_FICLONE)`（瞬时零额外空间占用，且即便原路径被 `fs.open('r+')` 原地篡改也 100% 物理隔离），不支持时回退至独立字节拷贝，严禁使用 `fs.link` 硬链接。
3. **显式品牌同步与交付封存**：`ARTIFACT_KIND_TIER.motion = 4` 支持引用项目的 `design-system / palette / font / icon / logo`。上游色板或标志更新后，主工程仅标记 `brandOutdated: true` 并支持 `preview_brand_sync` 预览版本差异，不静默修改 `assets/brand/`；已通过 `pin_release` 封存至 `releases/<release-id>/` 的历史正式交付版本永久保留当时的品牌快照与源码，支持一键 `restore_release` 精确还原。

---

## 3. Opaque 隔离沙箱预览桥接与免 FFmpeg 媒体探测

1. **单一主控 Sealed Preview 管线**：
   - `MotionStage.tsx` 挂载 `<hyperframes-player sandbox-origin="opaque">`（内部 `iframe` 为严格 `sandbox="allow-scripts"`，无 `allow-same-origin`，**不传 `src` 属性**）；
   - Daemon 通过 `@hyperframes/core/compiler` 的 `bundleToSingleHtml(..., { inlineAssets: false, runtime: 'placeholder', stampHfIds: true, sceneParts: true })` 打包多镜头工程，执行 `stripEmbeddedRuntimeScripts` 剥离内嵌运行时以避免 `withDocumentSecret` 冲突，并在 `<head>` 起始注入 `<base href="http://127.0.0.1:<port>/api/projects/:pid/artifacts/:aid/video-motion/preview/">`；
   - 桌面端通过 `createSealedIframePreviewAdapter(player.iframeElement, { runtimeUrl, dispatch })` 调用 `adapter.load(preparedPreviewHtml)`，经专用 `MessagePort` 实现暂停态 `await adapter.pickAt(x, y)` 点选、`applyDraft` / `commitPreview` 实时位移，以及 HTML 落盘刷新后在 `ready` + `painted` 事件上自动 `player.seek(savedTime)` 保帧续播。
2. **RFC 9110 `206 Partial Content` 与沙箱 CORS**：
   - 由于 `sandbox="allow-scripts"` 的 `srcdoc` 帧运行于不透明源 `Origin: null`，`/api/video-motion/runtime/hyperframe.runtime.iife.js` 与 `.../video-motion/preview/*` 均无需会话 Token（严格限制在作品目录内，拒绝符号链接越界、路径穿越与 `.render-snapshots` 访问），并返回 `Access-Control-Allow-Origin: *` 与 `Access-Control-Expose-Headers: Accept-Ranges, Content-Range, Content-Length`，支持标准字节区间（`bytes=start-end`、`bytes=start-`、`bytes=-suffix`）与 `416 Range Not Satisfiable`。
3. **零 FFmpeg 原生媒体导入降级（`nativeMediaProbe.ts`）**：
   - 用户未安装 Tier B 工具链时拖入 `.mp4 / .webm / .mp3 / .wav`，渲染进程直接利用 Chromium 媒体解码与 `OfflineAudioContext` 提取精确时长、宽高与归一化峰值数组并调用 `save_client_probe` 写入 `assets/waveforms/<stem>.peaks.json`，自动向目标合成插入带 `data-link` 的静音 `<video muted playsinline>` + `<audio>` 双轨。

---

## 4. 三档动画可编辑性、多层锁与时空双锚定批注

### 4.1 Level A / B / C 可编辑性分级与 AST 拆分器

| 等级 | 枚举值 | 判定条件 | 工作台与 Daemon 行为 |
| --- | --- | --- | --- |
| **Level A** | `'direct'` | `comp.can({ type: 'setTiming' })` 通过且 `animationsLeftBehind` 为空 | 时间轴自由拖拽移动/缩放、双击改字、面板调样式；SDK 原子同步 HTML `data-*` 与 GSAP 脚本时间 |
| **Level B** | `'splittable'` | 非空 `animationsLeftBehind`，且可经 Acorn AST `parseGsapScriptAcornForWrite` + `locateTween` 定位多选择器 Tween | 未带 `splitSharedTween: true` 时返回 `409 SHARED_TWEEN_SPLIT_REQUIRED`；确认拆分时在 `comp.batch` 内移除原共享 Tween 并按逗号子选择器逐个重建独立 Tween 后再改时 |
| **Level C** | `'script-bound'` | 动态循环、自定义时间计算或 Canvas/Shader 绑定无法安全自动拆分 | 时间轴显示 `Script` 徽章并禁用时间拖拽手柄（纯文本/CSS 变量仍可改），提供一键生成时空批注交由 Agent 修订 |

### 4.2 多层锁（`423`）与乐观并发（`409`）

- 支持锁定整部作品（`artifact: true`）、子合成（`compositions`）、轨道（`tracks`）或单个 `compositionId:hfId` 元素（`elements`）。MCP 请求调用锁修改端点一律返回 `403`；写操作触碰任一锁定目标（或 `replace-composition-file` 改动锁定元素子树）立即原子返回 `423 Locked`。
- `PUT` / `PATCH` / `POST /media` 支持 `expectedRevision` 乐观锁，过期时返回 `409 VERSION_CONFLICT` 并附带 `currentRevision` 与期间用户手改记录 `recentUserPatches`。

### 4.3 时空双锚定批注三态解析（`MotionAnchorResolutionStatus`）

每条 Motion 批注持久化 `{ compositionId, compositionSrc?, clipId?, hfId?, createdGlobalTimeSec, createdGlobalEndTimeSec?, localOffsetSec, targetLabelSnapshot? }`，在读取与合成每次变更后实时解析并广播 `comments.updated`：

1. **`resolved-live`**：所属子合成与目标 `hfId` 均存活，有效全局时间动态重算为 `sceneBaseSec + clipStartSec + localOffsetSec`（例如片头延长 `+2.0s` 后，原 `00:08.0` 批注自动漂移至 `[00:10.0] (drifted +2.0s from 00:08.0)`）；
2. **`element-missing`**：所属子合成仍在但目标 `hfId` 已删除，标记 `element-missing` 并展示 `targetLabelSnapshot`；
3. **`scene-orphaned`**：所属子合成已被移除或卸载，时间回退停留在 `createdGlobalTimeSec` 并标记 `scene-orphaned`。

---

## 5. 流式大工程 ZIP 归档、外部化打包体积与许可证合规

### 5.1 恒定低内存流式归档与渲染生命周期协调

- `MotionStreamArchiveService` 独立于普通设计稿内存归档：压缩端采用 Node 文件读取流 + `fflate.Zip`（媒体/二进制后缀走 `ZipPassThrough` `level: 0` Store 直通，源码文本走流式 `ZipDeflate`）分块写入 `archives/<id>.zip.tmp` 后原子替换；恢复端基于 ZIP Central Directory 流式逐条目解压，强制拦截 Zip-Slip 路径穿越与 Unix 符号链接（`0o120000`），单工程配额支持至 `20 GiB / 20,000 文件`。
- 归档自动排除 `.render-snapshots/`、`*.tmp` 与可重算的 `assets/waveforms/`；`duplicate_artifact` 仅克隆可编辑源工程与 `assets/`（不复制旧作品的 `renders/`、`releases/`、`comments.json`、`locks.json`）。
- 作品存在活跃渲染任务时，`archive` 与 `move_artifact` 返回 `409 RENDER_IN_PROGRESS`；`delete_artifact` 先执行 `cancelAndAwaitMotionRenderCleanup` 递归终止整个渲染与无头浏览器进程树后再删除目录。

### 5.2 外部化 `Resources/motion-engine` 打包契约与实测体积

`@hyperframes/producer@0.10.81` 运行时按 `import.meta.url` 相对路径加载同目录下的 **6 个伴生资产与 `worker_threads` 脚本**（`hyperframe.manifest.json`、`hyperframe.runtime.iife.js`、`compileWorker.js`、`hyperframeLintWorker.js`、`healthWorkerThread.js`、`shaderTransitionWorker.js`），因此**严禁拍扁打入 `app.asar`**：

- 构建打包通过 `scripts/materialize-motion-engine.mjs` 执行 `pnpm --filter @antielement/motion-engine deploy --prod --legacy packages/motion-engine/.deploy-runtime`，剔除非运行期 `.d.ts` / `.map` / `__test_utils__`，随附 `THIRD_PARTY_NOTICES.md`，校验全部 6 个伴生文件完整后由 `electron-builder.yml` `extraResources` 映射至安装包 `Resources/motion-engine`。
- 运行期 Daemon 优先从 `VIBIT_MOTION_ENGINE_DIR` → `path.join(process.resourcesPath, 'motion-engine')` → 工作区 `packages/motion-engine` 动态加载驱动，并以 `ELECTRON_RUN_AS_NODE=1`（Electron 45 内置 Node `24.23.0`，配置 `enableBrowserPool: false`）拉起 `dist/motionWorkerEntry.js` 独立子进程；当单独导出 `<template>` 子合成为 `webm-alpha`、`mov-prores4444` 或 `mp4` 时，Worker 自动在同级目录生成透明背景解包入口并在 `finally` 清理，确保相对资源路径与 Alpha 透明通道 100% 准确（通过 `ffmpeg -c:v libvpx-vp9 -f rawvideo -pix_fmt rgba` 像素级断言 `backgroundAlpha === 0 && foregroundAlpha > 0`）。

**实测体积记录（`darwin-arm64`，`@hyperframes/*@0.10.81`）**：

| 产物分层 | 实测指标 | 备注 |
| --- | --- | --- |
| **Tier A 桌面渲染进程增量** | Vite 主包含 Tree-shaken `@hyperframes/{player,sdk,studio}` 约 **`1.54 MiB` minified / `524.0 KiB` gzip**（独立分块 `hyperframes-player` `145.58 kB`、`parent-audio` `77.26 kB`） | `0 B` `@phosphor-icons/react`；`runtime-inline` (`906.19 kB`) 为惰性回退异步块，由 Daemon `runtimeUrl` 托管时永不加载 |
| **外部化 `Resources/motion-engine`** | 裁剪后 **`4,838` 个文件、`270` 个软链、`95,635,737 B`（`91.21 MiB` 逻辑体积）**；较未裁剪省去 `4,057` 个非运行期文件（`34.79 MiB`）；安装包压缩增量约 **`28.2 MiB` (`.tar.gz`) / `33.4 MiB` (`.zip`)** | 含平台原生 `@img/sharp-libvips` 与 `@esbuild`，须在目标 OS/Arch 本机物化构建 |
| **Tier B 受管渲染工具链** | 安装包内 **`0 B`**（按需下载至 `~/.vibit/toolchains/motion/<version>/`） | 强制校验 SHA-256 摘要，macOS 完整保留 `.app` 包级结构以符合 Seatbelt 沙箱签名校验 |

### 5.3 第三方开源与商业许可证边界

1. **HyperFrames（`Apache-2.0`）**：`@hyperframes/{core,engine,lint,parsers,player,producer,sdk,shader-transitions,studio}@0.10.81` 及内置 `plugin/skills/motion-video/` 参考库均基于 `Apache-2.0` 许可，与仓库 `GPL-3.0-only` 兼容，完整声明见仓库根目录 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)（随 `Resources/motion-engine/` 一并分发）。
2. **FFmpeg / Headless Chromium（Tier B 按需组件）**：不在桌面安装包内预捆绑；按需安装至 `~/.vibit/toolchains/motion/<version>/` 时，在 `LICENSES/` 目录完整持久化 `FFMPEG-LICENSE.txt`、`ffmpeg-buildconf.txt`、`CHROMIUM-LICENSE.txt` 与上游源码地址说明 `SOURCES.json`。
3. **GSAP Standard "No Charge" License 边界**：vibit 不内置无代码关键帧建站器，Motion 工作台仅对标准 HyperFrames HTML 时间轴属性（`data-start`、`data-duration`、`data-track-index`、媒体裁剪、字幕与文案）及用户工程已有脚本做剪辑与批注协同；复杂动画由用户外部 AI 代理在本地工程生成，且内置模板与 `motion-video` Skill 原生提供 100% MIT / Apache-2.0 兼容的纯 Web Animations API（WAAPI）`FrameAdapter`（`window.__timelines`）无外部依赖方案。
