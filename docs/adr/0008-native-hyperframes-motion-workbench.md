# ADR 0008: 原生 HyperFrames 动画视频工作台（`kind: "motion"`）、`~/.vibit` 崩溃自愈主目录与外部化渲染引擎架构

> Status: Current
> Last reviewed: 2026-12-30
> Applies to: Global `~/.vibit` home migration, Tier 4 `kind: "motion"` HyperFrames artifact contract, signed `/preview-s/:token/` Opaque Sealed Preview `MessagePort` bridge, 3-tier GSAP editability & mandatory Agent `expectedRevision`, streaming large-media upload & auto-rendered captions, spatiotemporal comment anchors, CoW frozen render snapshots & Lanczos/`ffprobe`-gated delivery exports, and externalized `Resources/motion-engine` packaging.

## Status

Accepted（扩展 [ADR-0004](./0004-file-based-artifact-and-editmode-protocol.md)、[ADR-0005](./0005-multi-ai-host-and-codex-plugin-architecture.md) 与 [ADR-0007](./0007-polymorphic-artifacts-and-opt-in-references.md)）

## Context

在 [ADR-0007](./0007-polymorphic-artifacts-and-opt-in-references.md) 确立 6 类多态设计资产（`palette`、`font`、`icon`、`logo`、`design-system`、`design`）与分层无环 `refs[]` 引用图后，产品发布短片、功能演示、品牌片头与透明图层动效成为设计交付闭环的关键一环。要将确定性 HTML/CSS/JS 动画工程（HyperFrames `@hyperframes/*@0.10.81`）原生融入 vibit，必须解决七个核心工程与架构问题：

1. **安全沙箱与跨源点选编辑矛盾**：Electron 生产态与本地 Daemon 跨源，且作品代码绝不能获得 `allow-same-origin` 权限；同源 `iframe` 注入不仅违背安全底线，还会与播放器内部导航产生双重加载冲突。
2. **HTML 时间轴属性与命令式 GSAP 脚本脱节风险**：若时间轴 UI 仅改写 HTML `data-start` / `data-duration`，而元素与其它选择器共用同一条多选择器 GSAP Tween（如 `tl.from("#a, #b", ...)`）或受动态循环脚本控制，就会产生“时间轴条移动了、实际动画仍在原时间播放”的假成功。
3. **动态剪辑下的批注时间漂移与双孤儿退化**：传统静态 `(xRatio, yRatio)` 批注无法表达“第 8.0 秒处把标题推迟 0.4 秒”；一旦在片头前插入 2 秒镜头，静态绝对时间戳会立即错位指向错误画面，而删除目标元素或整段场景时也缺乏明确的三态降级语义。
4. **渲染期并发编辑串改、硬链接原地覆写污染与历史交付重现**：视频渲染耗时数秒至数分钟，用户在此期间继续改文案、换素材或同步新品牌色板时，若采用普通硬链接快照，任何原地文件覆写（in-place write）都会污染正在导出的视频或已封存的历史定稿。
5. **大体积视频工程归档内存峰值与在途渲染句柄冲突**：普通设计稿的内存式 ZIP 归档（`256 MiB / 2,000 文件`上限）无法承载含多段 4K 录屏的视频工程；渲染进行中执行归档、移动或删除还可能触发子进程孤儿残留与 Windows 文件句柄锁死。
6. **单文件打包破坏 `@hyperframes/producer` 伴生文件与 Worker 线程，以及首次打开的零门槛体验**：`@hyperframes/producer` 运行时通过相对路径加载同目录下的 2 个运行时资产与 4 个 `worker_threads` 脚本，用 esbuild/Vite 拍扁进 `app.asar` 会直接崩溃；同时重度无头浏览器与 FFmpeg（Tier B）不应阻塞首次打开与日常音视频导入预览。
7. **全局数据主目录品牌统一（`~/.antielement-design` → `~/.vibit`）与双动效开发线物理隔离**：升级主目录必须在不丢任何历史项目、不引发 Antigravity 与 Codex 双宿主脑裂或并发迁移竞态的前提下幂等自愈；同时必须与画布微交互线物理隔离、零路径碰撞。

## Decision

### 1. `~/.vibit` 全局主目录升级与 5 场景崩溃自愈迁移（`ensureVibitHomeMigrated`）

将全局数据根目录统一升级为 **`~/.vibit/`**（优先级：`overrideHome` → `VIBIT_HOME` → `ANTIELEMENT_HOME` → `~/.vibit`），同步更新 `studio-cli.mjs`、`antigravityProbe.ts` 与 `codexPlugin.ts`：

- 在父目录以 `O_CREAT | O_EXCL` 获取同级跨进程互斥锁 `~/.vibit.migration.lock`（带死进程 PID 回收），杜绝多进程在获取 `daemon.lock` 前并发迁移。
- 完整覆盖 **全新安装**、**旧版优雅停机原子重命名 + 兼容目录软链（macOS/Linux `symlink`、Windows `junction`）**、**迁移中断 `.migrating-to-vibit` 恢复**、**双真实目录并存按项目增量拷入（绝不覆盖删除）** 以及 **双宿主软链同源零双活** 5 类现场状态。

### 2. 第 7 类一等产物 `kind: "motion"`（Protocol v6）与物理隔离边界

将 `ArtifactKind` 扩展为 7 类，新增 **`'motion'`**（`ARTIFACT_KIND_TIER.motion = 4`，`DAEMON_PROTOCOL_VERSION = 6`）：

- 与 `'design'` 同处最高消费层 Tier 4，支持显式按需绑定最多 `1` 个 `design-system` 与 `N` 个 `palette / font / icon / logo`，默认物化离线快照至 `assets/brand/`，上游品牌资产变更仅提示 `brandOutdated` 差异预览，绝不静默篡改已制作镜头。
- **双线零冲突物理隔离**：所有视频工作台代码严格收口于 `packages/shared/src/videoMotionTypes.ts`、`packages/motion-engine/`、`packages/daemon/src/videoMotion/`（路由前缀 `/api/video-motion/*` 与 `/api/projects/:pid/artifacts/:aid/video-motion/*`）、`apps/desktop/src/renderer/src/workbenches/motion/` 与 `plugin/skills/motion-video/`。
- **标准 HyperFrames 目录即事实源**：`artifacts/<id>/` 直接存放 `index.html`、`hyperframes.json`、`compositions/*.html` 与 `assets/`，原生兼容 `npx hyperframes lint | preview | render`，并支持外部 HyperFrames 工程目录与 ZIP 一键导入自动打标 `data-hf-id`。

### 3. Opaque 隔离沙箱预览（`SealedIframePreviewAdapter`）、签名能力令牌（`/preview-s/:token/`）与流式免 FFmpeg 媒体导入

- **单一主控隔离舞台与总画面跨合成点选**：挂载 `<hyperframes-player sandbox-origin="opaque">`（内部 `iframe` 强制 `sandbox="allow-scripts"`，无 `allow-same-origin`，且不传 `src` 属性），由 `createSealedIframePreviewAdapter` 唯一接管加载；Daemon 编译注入带签名能力令牌的 `<base href=".../preview-s/:token/">`，通过专用 `MessagePort` + 一次性 `documentSecret` 完成暂停态 `pickAt(x, y)` 点选、`applyDraft` 拖拽平移与 `ready` + `painted` 后的 `player.seek(savedTime)` 保帧热重载，并由 `resolveStageTargetAcrossOutline` 将总画面（`root`）命中直接解析至真实归属子合成，支持总画面直接双击改字、拖拽、加锁与撤销。
- **短效签名能力鉴权、默认拒绝白名单与 `206 Range` 流式服务**：仅 `/api/video-motion/runtime/hyperframe.runtime.iife.js` 为公开只读脚本；作品预览必须凭桌面会话令牌或绑定 `{ projectId, artifactId, exp }` 的 HMAC-SHA256 `previewToken`（`/preview-s/:token/`）访问，强制校验 `kind === "motion"` 且仅放行预览白名单目录（严格拦截 `comments.json`、`locks.json`、`motion.vibit.json`、`releases/**`、`*.md`、非 `motion` 设计稿与软链，`401/403` 拒绝不附带任何 CORS 响应头），已授权请求支持 `Origin: null` 下的 RFC 9110 `206 Partial Content`。
- **Tier A 大文件流式直传与字幕即导即显**：渲染进程通过零拷贝 `URL.createObjectURL(file)` 探测时长与宽高（`> 32 MiB` 自动跳过 `file.arrayBuffer()` WebAudio 内存解码），经 `POST .../video-motion/media/upload` 64 KiB 恒定缓冲流式落盘（支持 `> 50 MiB` WAV 与 `> 100 MiB` MP4 零 `413` 导入）；导入 `.srt / .vtt / json` 字幕除保存 `transcript.json` 外，自动生成并挂载 `compositions/vibit-captions.html` 叠层子合成（保留自定义字幕合成不覆盖），实现预览与成片即刻上屏。

### 4. 动画可编辑性三档预检（Level A / B / C）、多层锁（`423`）、强制 Agent 版本核对（`409 REVISION_REQUIRED`）与时空双锚定批注

- **诚实三档分级**：基于 `@hyperframes/sdk` `comp.can({ type: 'setTiming' })` 与 `@hyperframes/core/gsap-parser-acorn` AST 预检：
  - **Level A（`direct`）**：独立 Tween 或纯 HTML 时间片段，支持时间轴直拖与文案直改，HTML `data-*` 与 GSAP 时间原子同步；
  - **Level B（`splittable`）**：多选择器共享 Tween（非空 `animationsLeftBehind`），未拆分直改返回 `409 SHARED_TWEEN_SPLIT_REQUIRED`，通过 Acorn AST `locateTween` 拆分为独立单选择器 Tween 后再移动（规避上游 `splitAnimations` 仅面向剃刀切分、不拆逗号选择器的限制）；
  - **Level C（`script-bound`）**：动态循环或 Canvas/Shader 脚本，UI 置灰时间拖拽手柄并提供一键发送改时批注给 Agent。
- **强制 Agent 乐观并发控制**：服务端对 MCP 请求强制 `author = 'agent'`，凡修改既有作品（`PUT` `rev >= 1`、`PATCH`、变更型 `POST .../media`）漏传整数 `expectedRevision` 一律返回 `409 REVISION_REQUIRED`，过期版本返回 `409 VERSION_CONFLICT`（附 `currentRevision` 与 `recentUserPatches`），保护用户手改内容不被静默覆盖。
- **时空双锚定三态解析**：`CommentAnchor` 新增 `kind: 'motion'` 与 `MotionCommentTarget`，按实时合成大纲动态解析为 `resolved-live`（`sceneBaseSec + clip.startSec + localOffsetSec`，前插片头自动跟随漂移）、`element-missing`（保留 `targetLabelSnapshot`）与 `scene-orphaned`（回退 `createdGlobalTimeSec`），并在合成变更时实时重算广播至 `NotesDrawer` 与 MCP `list_comments`。

### 5. 不可变素材、CoW 冻结快照、`releases/` 交付封存与流式大工程 ZIP 归档

- **不可变素材 + 写时复制物理隔离**：所有导入或转码媒体统一写入 `<stem>-<sha256_8>.<ext>` 不可变路径；渲染启动前将源码与素材通过 `COPYFILE_FICLONE`（APFS 零拷贝写时复制，回退物理字节拷贝，严禁硬链接）冻结至 `.render-snapshots/<jobId>/`，彻底免疫原地写入篡改，任务结束自动清理；支持将任意导出版本一键封存至 `releases/<release-id>/` 并随时恢复。
- **流式低内存 ZIP 归档与渲染期互斥**：`MotionStreamArchiveService` 使用 Node Streams + `fflate.Zip`（媒体 `ZipPassThrough` Store 直通 + 文本 `ZipDeflate`，配额提升至 `20 GiB / 20,000 文件`），排除 `.render-snapshots/`、`*.tmp` 与可重算波形缓存；在途渲染期间拦截 `archive` / `move`（`409 RENDER_IN_PROGRESS`），`delete_artifact` 先取消并等待整个渲染子进程树干净退出。

### 6. 外部化 `Resources/motion-engine` 打包、Lanczos 缩放真值校验、Tier B 上游受管工具链与许可证边界

- **外部化不拍扁部署与 `after-pack.mjs` 强校验**：通过 `scripts/materialize-motion-engine.mjs`（`pnpm --filter @antielement/motion-engine deploy --prod --legacy` + 裁剪非运行期文件及 pnpm 自引用环路软链）配合 `apps/desktop/scripts/after-pack.mjs` 在签名前暂存至 `Resources/motion-engine/`（`darwin-arm64` 实测 `4,841` 个文件、`91.33 MiB` 逻辑体积、压缩后约 `33.4 MiB`），当场强校验 `@hyperframes/producer/dist/` 全部 6 个伴生文件完整；由 Electron 二进制以 `ELECTRON_RUN_AS_NODE=1`（`enableBrowserPool: false`）+ 受管 `~/.vibit/toolchains/motion/2026.12.1/`（绑定 `@ffmpeg-installer/*`、`@ffprobe-installer/*` 与 Google Chrome for Testing `159.0.8154.112` `chrome-headless-shell` 真实 64 位 SHA-256 摘要，支持 `VIBIT_MOTION_TOOLCHAIN_MANIFEST_URL` 镜像覆盖）拉起独立子进程导出 `mp4`、`webm-alpha`、`mov-prores4444`、`gif` 与 `png-sequence`，对缩放分辨率请求执行确定性 FFmpeg Lanczos 缩放（保留 VP9/ProRes Alpha）并在落盘后通过 `ffprobe` 真值门禁校验真实输出宽高。
- **合规边界**：完整随附 `@hyperframes/*@0.10.81` 与官方 Skills `0.1.2` 的 `Apache-2.0` 归属声明（`THIRD_PARTY_NOTICES.md`）及受管 FFmpeg 许可证清单；工作台仅对标准 HyperFrames HTML 时间轴属性与已有 Tween 参数做剪辑协同，并在 `motion-video` Skill 中同时提供 100% MIT/Apache-2.0 的纯 WAAPI `FrameAdapter` 动画规范，严守 GSAP Standard License 边界。

## Consequences

- **正向收益**：打通从静态品牌资产（色板、字体、图标、标志、设计系统）到帧级精准多镜头动画短片、透明图层动效与长期可复现正式交付版本（`releases/`）的完整本地工作流；Tier A 零下载即开即编，Tier B 洁净无系统依赖环境下可确定性导出专业视频格式。
- **额外成本**：macOS 与 Windows 打包流程需在对应目标平台执行 `pnpm run motion:materialize` 以包含平台原生 `@img/sharp-libvips` 与 `@esbuild` 二进制（安装包压缩体积增加约 `33 MiB`）。
- **约束**：严禁将 `@hyperframes/producer` 拍扁打包进 `app.asar`；严禁对 `assets/media/*` 执行原地文件覆写；macOS 受管无头浏览器必须保留 `.app` 包目录结构，不得使用裸 Mach-O 软链。
