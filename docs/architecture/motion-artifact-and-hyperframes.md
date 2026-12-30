# Motion 视频产物契约与原生 HyperFrames 集成架构

> Status: Current
> Last reviewed: 2026-12-30
> Applies to: `~/.vibit` home migration, `kind: "motion"` directory & sidecar contract, signed `/preview-s/:token/` Opaque Sealed Preview `MessagePort` protocol, Level A/B/C editability & root-stage sub-composition picking, mandatory Agent `expectedRevision` (`409 REVISION_REQUIRED`), streaming binary `POST .../media/upload`, managed `compositions/vibit-captions.html` captions, Lanczos FFmpeg rescaling & `ffprobe` truth gate, spatiotemporal comments, streaming ZIP archive, externalized `Resources/motion-engine` packaging, pinned Tier B upstream manifest, and license boundaries.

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
│   ├── vibit-captions.html     # 导入 .srt/.vtt/JSON 字幕时自动生成并挂载的受管字幕叠层子合成（可被自定义字幕替换）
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

### 2.1 不可变素材契约、流式二进制上传、自动上屏字幕、CoW 渲染隔离快照与 `releases/` 交付封存

1. **禁止原地覆写与大体积二进制流式直传（`POST .../video-motion/media/upload`）**：
   - 导入或裁剪转码任何媒体文件时，一律计算内容 SHA-256 前 8 位生成新文件名 `<slug>-<sha256_8>.<ext>`（`flag: 'wx'`），绝不打开已有文件句柄原地覆写（in-place write）。
   - 桌面端本地文件导入通过 `POST /api/projects/:pid/artifacts/:aid/video-motion/media/upload` 直接流式传输原始二进制字节流（`64 KiB` 写入 `highWaterMark`，边收边算 SHA-256 落盘至 `.upload-*.tmp`，仅当 `req.complete === true` 且字节数与 `Content-Length` 完全一致时才在项目锁内原子晋升，上限默认 `4 GiB`；连接中断或超限时立即清理 `.tmp`，保持 `index.html` 与 `motion.vibit.json` 逐字节不变），彻底消除了早期 Base64 JSON 编码导致的 `64 MiB` 请求体（约 `48 MiB` 原始文件）`413` 限制。
2. **字幕导入自动上屏与自定义字幕保护（`captionsRenderer.ts`）**：
   - `import_captions`（支持 `.srt`、`.vtt` 与 `json`）除写入标准化 `assets/captions/transcript.json` 外，自动生成并向根合成 `index.html` 挂载受管透明字幕叠层子合成 `compositions/vibit-captions.html`（携带 `data-vibit-managed-captions="1"`，对时间重叠字幕按贪心区间着色分配无碰撞 `data-track-index`，`0` `@hyperframes/lint` 报错，且不污染业务场景计数 `sceneCount`），确保默认模板及普通工程导入字幕后在实时预览与导出成片中即刻可见（`captionRenderMode: "managed-overlay"`）；根画幅缩放或时长变化时自动同步，导入空字幕 `[]` 时干净卸载，而若工程已含 Agent 编写的自定义字幕合成或自定义脚本渲染器则自动保留不覆盖（`captionRenderMode: "custom-preserved"`）。
3. **写时复制（CoW）渲染快照与 Lanczos 缩放 + `ffprobe` 成片真值门禁**：
   - `RenderQueueManager` 启动渲染前先校验目标分辨率（必须为正偶数且与源合成长宽比误差 `<= 2%`，否则快速失败返回 `400 INVALID_RENDER_DIMENSIONS` / `RENDER_ASPECT_RATIO_MISMATCH`），再调用 `freezeMotionRenderSnapshot` 将当前源码与素材通过 `COPYFILE_FICLONE`（APFS 零拷贝写时复制，回退独立字节拷贝，严禁 `fs.link` 硬链接）冻结至 `.render-snapshots/<jobId>/`。
   - 因 `@hyperframes/producer@0.10.81` 缩小视口时会钳制回合成原生 CSS 像素，`motionWorkerEntry.ts` 先按原生 CSS 尺寸渲染帧级画面，再通过 `outputScaler.ts` 执行确定性 FFmpeg Lanczos 缩放（`scale=W:H:flags=lanczos`，其中 `webm-alpha` 在 `-i` 前显式指定 `-c:v libvpx-vp9` 解码并保留 `yuva420p` Alpha 通道，`mov-prores4444` 保留 `prores_ks` `yuva444p10le`）；最终在 `RenderQueueManager` 标记 `completed` 前强制执行 **`ffprobe` 真值门禁**，核实磁盘成片真实 `width × height` 与请求完全一致（若不符则立即删除错误产物并将任务置为 `failed`）。
4. **显式品牌同步与交付封存**：`ARTIFACT_KIND_TIER.motion = 4` 支持引用项目的 `design-system / palette / font / icon / logo`。上游色板或标志更新后，主工程仅标记 `brandOutdated: true` 并支持 `preview_brand_sync` 预览版本差异，不静默修改 `assets/brand/`；已通过 `pin_release` 封存至 `releases/<release-id>/` 的历史正式交付版本永久保留当时的品牌快照与源码，支持一键 `restore_release` 精确还原。

---

## 3. Opaque 隔离沙箱预览、签名能力令牌（`/preview-s/:token/`）、总画面跨合成点选与免 FFmpeg 媒体探测

1. **单一主控 Sealed Preview 管线与总画面跨合成编辑（`resolveStageTargetAcrossOutline`）**：
   - `MotionStage.tsx` 挂载 `<hyperframes-player sandbox-origin="opaque">`（内部 `iframe` 为严格 `sandbox="allow-scripts"`，无 `allow-same-origin`，**不传 `src` 属性**）；
   - Daemon 通过 `@hyperframes/core/compiler` 的 `bundleToSingleHtml(..., { inlineAssets: false, runtime: 'placeholder', stampHfIds: true, sceneParts: true })` 打包多镜头工程，执行 `stripEmbeddedRuntimeScripts` 剥离内嵌运行时以避免 `withDocumentSecret` 冲突，并在 `<head>` 起始注入携带短效签名能力令牌的 `<base href="http://127.0.0.1:<port>/api/projects/:pid/artifacts/:aid/video-motion/preview-s/<token>/">`；
   - 桌面端通过 `createSealedIframePreviewAdapter(player.iframeElement, { runtimeUrl, dispatch })` 调用 `adapter.load(preparedPreviewHtml)`，经专用 `MessagePort` 实现暂停态 `await adapter.pickAt(x, y)` 点选、`applyDraft` / `commitPreview` 实时位移，以及 HTML 落盘刷新后在 `ready` + `painted` 事件上自动 `player.seek(savedTime)` 保帧续播；
   - **总画面（`root`）直达子合成解析**：当用户在 `Root Composition` 总画面暂停并单击、双击或拖拽嵌套子场景内的元素（如 `clip-scene-01/s1-title`）时，`resolveStageTargetAcrossOutline` 按当前播放头活跃窗口自动定位真实归属子合成（`owningCompositionId: "scene-01-intro"`），使双击内联改字预填真实文本并向归属子合成提交 `PATCH`，同时在拖拽位移、属性面板、元素锁（`scene-01-intro:s1-title`）、撤销/重做与时空批注上保持 100% 一致，无需手动切入子合成。
2. **短效签名能力 URL（`/preview-s/:token/`）、默认拒绝白名单与 RFC 9110 `206 Partial Content`**：
   - **区分公用运行库与项目私有资源**：仅固定只读脚本 `/api/video-motion/runtime/hyperframe.runtime.iife.js` 允许跨源公开读取；作品级 `/preview/*` 与 `/preview-s/:token/*` 端点**不再公开豁免鉴权**——调用方必须出示桌面会话令牌（`X-Antielement-Token`）或由 `GET / PUT / PATCH .../video-motion` 签发的每进程随机密钥 HMAC-SHA256 能力令牌 `previewToken`（绑定 `{ projectId, artifactId, exp }`，默认有效期 30 分钟）。未授权、跨作品、跨项目或已过期的跨源请求直接拒绝（`401/403`）且**绝不返回任何 `Access-Control-Allow-*` 响应头**。
   - **作品类型门禁与默认拒绝白名单**：强制校验目标产物为未归档的 `kind === "motion"`（普通 `design`、`palette` 等一律返回 `403`），且仅放行预览渲染必需的白名单相对路径（`index.html`、`hyperframes.json`、`compositions/**/*.html`、`assets/{media,brand,vendor,waveforms,captions}/**`、`renders/**`）；即便持有合法 `previewToken`，访问 `comments.json`、`locks.json`、`motion.vibit.json`、`releases/**`、`.render-snapshots/**`、`*.md`（如 `BRIEF.md`）、隐藏点文件或作品内软链均强制返回 `403`。
   - **已授权沙箱 `206 Range` 流式传输**：通过能力令牌鉴权后，针对 `Origin: null` 沙箱帧返回 `Access-Control-Allow-Origin: *` 与 `Access-Control-Expose-Headers: Accept-Ranges, Content-Range, Content-Length`，完整支持字节区间拖动（`bytes=start-end`、`bytes=start-`、`bytes=-suffix`）与 `416 Range Not Satisfiable`。
3. **零 FFmpeg 原生媒体探测与 `32 MiB` 渲染进程内存门禁（`nativeMediaProbe.ts`）**：
   - 拖入或选择本地 `.mp4 / .webm / .mp3 / .wav` 时，渲染进程通过零拷贝 `URL.createObjectURL(file)` 驱动离屏 `<video>` / `<audio>` 秒级读取精确时长与分辨率；
   - 仅当 `file.size <= 32 MiB`（`MAX_INLINE_WEBAUDIO_DECODE_BYTES`）时才调用 `file.arrayBuffer()` + `OfflineAudioContext` 解码 120 桶波形峰值；超过 `32 MiB`（如 `52 MiB` WAV 或 `110 MiB` MP4）自动跳过渲染进程整包内存解码（优先复用 Daemon 端机会性磁盘 `ffmpeg` 峰值，未装 Tier B 时回退轻量包络峰值），经 `POST .../video-motion/media/upload` 流式上传后调用 `save_client_probe` 插入 `<video muted playsinline>` + `<audio>` 双轨。

---

## 4. 三档动画可编辑性、多层锁与时空双锚定批注

### 4.1 Level A / B / C 可编辑性分级与 AST 拆分器

| 等级 | 枚举值 | 判定条件 | 工作台与 Daemon 行为 |
| --- | --- | --- | --- |
| **Level A** | `'direct'` | `comp.can({ type: 'setTiming' })` 通过且 `animationsLeftBehind` 为空 | 时间轴自由拖拽移动/缩放、双击改字、面板调样式；SDK 原子同步 HTML `data-*` 与 GSAP 脚本时间 |
| **Level B** | `'splittable'` | 非空 `animationsLeftBehind`，且可经 Acorn AST `parseGsapScriptAcornForWrite` + `locateTween` 定位多选择器 Tween | 未带 `splitSharedTween: true` 时返回 `409 SHARED_TWEEN_SPLIT_REQUIRED`；确认拆分时在 `comp.batch` 内移除原共享 Tween 并按逗号子选择器逐个重建独立 Tween 后再改时 |
| **Level C** | `'script-bound'` | 动态循环、自定义时间计算或 Canvas/Shader 绑定无法安全自动拆分 | 时间轴显示 `Script` 徽章并禁用时间拖拽手柄（纯文本/CSS 变量仍可改），提供一键生成时空批注交由 Agent 修订 |

### 4.2 多层锁（`423`）与强制 Agent 版本乐观锁（`409 REVISION_REQUIRED` / `409 VERSION_CONFLICT`）

- 支持锁定整部作品（`artifact: true`）、子合成（`compositions`）、轨道（`tracks`）或单个 `compositionId:hfId` 元素（`elements`）。MCP 请求调用锁修改端点一律返回 `403`；写操作触碰任一锁定目标（或 `replace-composition-file` 改动锁定元素子树）立即原子返回 `423 Locked`。
- **Agent 写操作强制版本核对**：凡来自 MCP / Agent 的请求（`ctx.isMcpRequest === true` 时服务端强制覆写 `author = 'agent'`，拒绝请求体伪造 `author: 'user'`），除首次新建尚不存在的作品可省略 `expectedRevision` 外，对任何既有作品（`rev >= 1`）发起 `PUT`、`PATCH` 或变更型 `POST .../media` / `POST .../media/upload`（`import`、`import_captions`、`trim_or_transcode`、`sync_brand_assets`、`restore_release`）时**必须携带整数 `expectedRevision`**——漏传或类型非法时在落盘前直接返回 **`409 REVISION_REQUIRED`**（附 `currentRevision` 与 `recentUserPatches`），彻底杜绝 Agent 漏传版本号静默覆盖用户手动编辑；版本号落后时返回 **`409 VERSION_CONFLICT`**，引导重读合并后提交。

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

- 构建打包通过 `scripts/materialize-motion-engine.mjs` 执行 `pnpm --filter @antielement/motion-engine deploy --prod --legacy packages/motion-engine/.deploy-runtime`，剔除非运行期 `.d.ts` / `.map` / `__test_utils__` 以及会导致 `@electron/osx-sign` 递归死循环的 pnpm 自引用软链，随附 `THIRD_PARTY_NOTICES.md`，再由 `apps/desktop/scripts/after-pack.mjs` 在代码签名前完整暂存至安装包 `Contents/Resources/motion-engine`（macOS）或 `resources/motion-engine`（Windows，解引用软链为普通目录），并在包内当场强校验全部 6 个伴生文件完整（规避 `electron-builder` `FileMatcher` 默认剔除 `node_modules/.pnpm` 的陷阱）。
- 运行期 Daemon 优先从 `VIBIT_MOTION_ENGINE_DIR` → `path.join(process.resourcesPath, 'motion-engine')` → 工作区 `packages/motion-engine` 动态加载驱动，并以 `ELECTRON_RUN_AS_NODE=1`（Electron 45 内置 Node `24.23.0`，配置 `enableBrowserPool: false`）拉起 `dist/motionWorkerEntry.js` 独立子进程；当单独导出 `<template>` 子合成为 `webm-alpha`、`mov-prores4444` 或 `mp4` 时，Worker 自动在同级目录生成透明背景解包入口并在 `finally` 清理，确保相对资源路径与 Alpha 透明通道 100% 准确（通过 `ffmpeg -c:v libvpx-vp9 -f rawvideo -pix_fmt rgba` 像素级断言 `backgroundAlpha === 0 && foregroundAlpha > 0`）。

**实测体积与上游三组件受管工具链清单（`@hyperframes/*@0.10.81`，`DEFAULT_MOTION_TOOLCHAIN_MANIFEST` `2026.12.1`）**：

| 产物分层 | 实测指标 | 备注 |
| --- | --- | --- |
| **Tier A 桌面渲染进程增量** | Vite 主包含 Tree-shaken `@hyperframes/{player,sdk,studio}` 约 **`1.54 MiB` minified / `524.0 KiB` gzip**（独立分块 `hyperframes-player` `145.58 kB`、`parent-audio` `77.26 kB`） | `0 B` `@phosphor-icons/react`；`runtime-inline` (`906.19 kB`) 为惰性回退异步块，由 Daemon `runtimeUrl` 托管时永不加载 |
| **外部化 `Resources/motion-engine`** | 裁剪后 **`4,841` 个文件、`269` 个无环相对软链、`91.33 MiB` 逻辑体积**；较未裁剪省去 `4,060` 个非运行期文件（`34.81 MiB`）；安装包压缩增量约 **`28.2 MiB` (`.tar.gz`) / `33.4 MiB` (`.zip`)** | 含平台原生 `@img/sharp-libvips` 与 `@esbuild`，须在目标 OS/Arch 本机物化构建 |
| **Tier B 受管渲染工具链** | 安装包内 **`0 B`**；`darwin-arm64` 洁净首装从固定上游 CDN 下载 3 个归档共 **`129,978,430 B`（`129.98 MB`）** 至 `~/.vibit/toolchains/motion/2026.12.1/`，二次调用 `0` 网络请求命中本地缓存 | 四平台（`darwin-arm64`、`darwin-x64`、`win32-x64`、`linux-x64`）全量绑定真实 64 位 SHA-256：`@ffmpeg-installer/*`、`@ffprobe-installer/*` 与 Google Chrome for Testing `159.0.8154.112` `chrome-headless-shell`；支持 `VIBIT_MOTION_TOOLCHAIN_MANIFEST_URL` 镜像源覆盖 |

**`DEFAULT_MOTION_TOOLCHAIN_MANIFEST`（`version: "2026.12.1"`）四平台固定摘要清单**：

| 平台 | 组件 | 上游包 / 版本 | 归档大小 | SHA-256 |
| --- | --- | --- | --- | --- |
| `darwin-arm64` | `ffmpeg` / `ffprobe` / `chrome` | `@ffmpeg-installer/darwin-arm64@4.1.5` / `@ffprobe-installer/darwin-arm64@5.0.1` / CfT `159.0.8154.112` `mac-arm64` | `15.71 MB` / `8.40 MB` / `105.87 MB` | `8a4306e64ed3ba3cb5e51093266c8c72f65314bec146c899a50426f21aaa0f44` / `27069fc32879761968823c3ce5353d3c6573f5df7d83d40b60bc2d878e886d39` / `8f64b835cbc04ab0a6f6cf014fcf5b1acd97bc386045e96d5e3d8fddc9714a54` |
| `darwin-x64` | `ffmpeg` / `ffprobe` / `chrome` | `@ffmpeg-installer/darwin-x64@4.1.0` / `@ffprobe-installer/darwin-x64@5.1.0` / CfT `159.0.8154.112` `mac-x64` | `22.36 MB` / `25.00 MB` / `112.23 MB` | `4f22b9ce0c0507e3f4cd6e822fb23214abc5fb70d48eb046ff94a1484299cdbf` / `efe50b1fc86deb59a0263013a3f2c08ad5771ad1258a436e117e44b75ec8bd47` / `07deeee4d25bd2e561f7c5c215dd777e0d691f2088956f73d473323a8d3075a8` |
| `win32-x64` | `ffmpeg` / `ffprobe` / `chrome` | `@ffmpeg-installer/win32-x64@4.1.0` / `@ffprobe-installer/win32-x64@5.1.0` / CfT `159.0.8154.112` `win64` | `22.20 MB` / `28.82 MB` / `130.12 MB` | `2aa313be3585994d710197bc4196f5fcbb6a1469be1013b24d200e45d773592f` / `97992b5e3b651c7df625831fd369eecc5ec0e9532ac98921138b1c4fbc8de96e` / `7ad3b156ffc0c19e6cb6ecb2767c00b4d97496425d1792688e1a98bed58e8ccd` |
| `linux-x64` | `ffmpeg` / `ffprobe` / `chrome` | `@ffmpeg-installer/linux-x64@4.1.0` / `@ffprobe-installer/linux-x64@5.2.0` / CfT `159.0.8154.112` `linux64` | `23.07 MB` / `29.00 MB` / `131.97 MB` | `b836abe532912ae6c3388dbe713952af293a3d005fc9e4d34d52f14da99dda71` / `8b6b2e34bad5ea7cfbe1914185145f514f620f24203a1a421e8d00a698bf8e61` / `698e182d4e1144476a76e1453057a7cd8b4a5532270ff8813942df620b02a802` |

### 5.3 第三方开源与商业许可证边界

1. **HyperFrames（`Apache-2.0`）**：`@hyperframes/{core,engine,lint,parsers,player,producer,sdk,shader-transitions,studio}@0.10.81` 及内置 `plugin/skills/motion-video/` 参考库均基于 `Apache-2.0` 许可，与仓库 `GPL-3.0-only` 兼容，完整声明见仓库根目录 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)（随 `Resources/motion-engine/` 一并分发）。
2. **FFmpeg / Headless Chromium（Tier B 按需组件）**：不在桌面安装包内预捆绑；按需安装至 `~/.vibit/toolchains/motion/<version>/` 时，在 `LICENSES/` 目录完整持久化 `FFMPEG-LICENSE.txt`、`ffmpeg-buildconf.txt`、`CHROMIUM-LICENSE.txt` 与上游源码地址说明 `SOURCES.json`。
3. **GSAP Standard "No Charge" License 边界**：vibit 不内置无代码关键帧建站器，Motion 工作台仅对标准 HyperFrames HTML 时间轴属性（`data-start`、`data-duration`、`data-track-index`、媒体裁剪、字幕与文案）及用户工程已有脚本做剪辑与批注协同；复杂动画由用户外部 AI 代理在本地工程生成，且内置模板与 `motion-video` Skill 原生提供 100% MIT / Apache-2.0 兼容的纯 Web Animations API（WAAPI）`FrameAdapter`（`window.__timelines`）无外部依赖方案。
