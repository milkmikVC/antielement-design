# 画布四情境、双视图 Play 滚动宿主、主动 Replay 与静态输出收敛规范

> Status: Current
> Last reviewed: 2026-12-31
> Applies to: `apps/desktop/src/renderer/src/lib/singleCanvasRuntime.ts`, `FullWindowView.tsx`, `staticMotionSettle.ts`, `thumbnails.ts`, `exporter.ts`, `@antielement/shared/motionBridge`, and interactive HTML Artifacts (`kind: 'design' | 'design-system'`).

## 问题背景：为什么画布滚动、重播（Replay）与缩略图截图需要统一情境协议

在开发包含 `position: sticky`、滚动驱动叙事、菜单/抽屉交互、卡片过滤重排、异步计数器或动态材质 Shader 的 HTML 设计稿时，画布与导出链路容易遇到四类典型断层：

1. **画布编辑态平移 vs. 双视图（总览 + 单页）`▶ Play` 原生滚动**\
   在默认编辑态（`overview-edit`）下，`html, body` 与 `#ae-canvas-stage` 均为 `overflow: hidden`，原生画板（`data-is-iframe="0"`）取完整自然高度 `height: auto`，滚轮驱动 `#ae-canvas-world` 的 `translate3d(x, y, 0)` 平移。进入 `▶ Play` 后，**单页视图（Single）与总览视图（Overview）都必须为超出名义视口高度的画板建立真实可滚动宿主（`data-ae-scroll-host="1"`）**，否则 `position: sticky` 与 `scroll` 监听会失效或造成滚轮死锁。
2. **普通 CSS 入场动画播放完毕即从 `document.getAnimations()` 消失，盲目重播会误伤活跃控件**\
   普通 `@keyframes` 入场动画结束后即被浏览器移出 `getAnimations()`（数量变为 `0`），同时盲目对存活 `getAnimations()` 调用 `cancel()/play()` 会误触发按钮悬停或已展开下拉菜单的 `CSSTransition`，也无法重播 Motion / GSAP / JS 计数器，更不能靠重载 `srcDoc` 清空用户刚填的表单、筛选条件与 Tweaks。
3. **固定延时截图与全量 `finish()` 会毁坏静态输出（缩略图 / PNG / PDF）**\
   缩略图或导出若直接复用播放态并在固定毫秒后截图，慢速淡入元素可能只处于半透明帧、异步数字计数器仍停在 `0`；而无差别对全部动画调用 `finish()` 既会在 `Infinity` 循环动画上抛出异常，也会把页面内等待触发的 Toast 淡出/关闭退场动画直接推到隐藏终态，还会因 `Number(null) === 0` 把未显式设置 `data-ae-poster-time` 的循环背景误停在 `0%` 空白帧。
4. **脚本执行时序与 `Fit` 缩放坐标偏差**\
   运行时脚本晚于设计稿 `<script>` 挂载，且 `Fit` 模式存在 `transform: scale(fitZoom)`；因此静态情境标记必须在首个 `<script>` 执行前注入，而滚动进度计算必须基于 `offsetTop` 布局坐标而非 `getBoundingClientRect()`。

---

## 六种运行环境与四情境（`AeMotionContext`）矩阵

| 运行环境 | `AeMotionContext` | 承载 `[data-ae-frame]` 的容器与滚动机制 | 原生 `position: sticky` | 动效与重播行为 |
| --- | --- | --- | --- | --- |
| **1. 独立浏览器 / 导出单页 HTML** | `standalone` | `document.body` / `window`（原生 `window.scrollY`） | 原生生效 | 依赖 `_vendor/ae-canvas.js`（单文件导出时内联）完整运行，尊重 `prefers-reduced-motion: reduce` |
| **2. 全窗口演示（`FullWindowView`）** | `playing` | `#ae-full-stage[data-ae-scroll-host="1"]`（`--ae-viewport-h: 100vh`，`overflow: auto`） | 原生生效 | 全量交互、滚动与循环动效开启；顶栏 `↻ Replay` 保留状态重播 |
| **3. 画布单页视图 `▶ Play`（`Fill` / `Fit`）** | `playing` | `.ae-frame-body[data-playing="1"][data-ae-scroll-host="1"]`（锁定视口高度 + `overflow-y: auto`） | 原生生效 | 与画布平移 `viewport.y` 无缝承接；退出 `Play` 自动还原 |
| **4. 画布总览视图 `▶ Play`（`Overview`）** | `playing` | `.ae-frame-body[data-playing="1"][data-ae-scroll-host="1"]`（内容超出名义 `origH` `900`/`844` 时锁定 `height = maxHeight = origH + 'px'` + `overflow-y: auto` + `--ae-viewport-h: <origH>px`） | 原生生效 | 用户无需切单页即可在总览直接滚动演示并对比多个并排方案；退出 `Play` 经 `restoreFrameOrigDimensions` 无损还原 |
| **5. 画布总览与单页编辑默认态** | `overview-edit` | `.ae-frame-body`（`height: auto`）位于 `#ae-canvas-world` 内（`translate3d` 画布平移） | 编辑态静态展开 | 原生画板无待加载图片时下一帧即 `data-loaded="1"`（不加人工 900ms 延时），可预演一次入场后回到稳定态；离屏（`data-ae-in-viewport="0"`）或 Pan/Zoom 时通知 `aeCanvas.onActiveChange` 暂停循环；选中元素采样前防护动画中间帧污染 `styleOverrides` |
| **6. 首页缩略图 / PNG / PDF / 剪贴板截图** | `static-output` | `<head>` 首脚本前置注入 `data-ae-context="static-output"` 与 `window.__AE_STATIC_OUTPUT__ = true` | 完整展开可读排版 | 不派发 `{ playing: true }`；`[data-ae-enter]` / `[data-ae-reveal]` 强制可见；作品直接绘制最终数值与代表画面并通过 `__aeWaitStaticReady` 有界握手后选择性收敛 |

---

## 已确立的桌面端画布与导出运行时契约

### 1. 双视图（Single + Overview）`▶ Play` 滚动宿主与防死锁滚轮

1. **统一滚动宿主标记 `[data-ae-scroll-host="1"]` 与 `--ae-viewport-h`**：
   - **FullWindowView**：`#ae-full-stage` 固定携带 `data-ae-scroll-host="1"` 与 `--ae-viewport-h: 100vh`。
   - **Single `▶ Play`**：`Fill` 锁定 `.ae-frame-body` 为可用高度 `sh`；`Fit` 在自然高度溢出时按 `fitViewportH = floor((sh - 48) / fitZoom)` 锁定高度，均标记 `data-ae-scroll-host="1"` 与 `--ae-viewport-h`。
   - **Overview `▶ Play`**：当 `canvasViewMode === 'overview'` 且原生画板（`data-is-iframe="0"`）进入 `data-playing="1"` 时，若内容高度超出名义高度 `origH`（桌面 `900` / 移动 `844`），将该 `.ae-frame-body` 锁定为 `height: <origH>px; max-height: <origH>px; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain`，设置 `data-ae-scroll-host="1"` 与 `--ae-viewport-h: <origH>px`；退出 `Play` 时调用 `restoreFrameOrigDimensions` 无损还原。
2. **滚轮防死锁与生命周期广播**：
   - `stageEl` 的 `wheel` 监听仅在目标播放容器为子 `iframe` 或在当前滚动方向上**实际存在可滚溢出**时才交还原生滚动，短画板或已滚到底部时平滑回退，绝不锁死滚轮。
   - 挂载 `#ae-full-stage` 与切换 `setPlayingFrame` 时在同步及下一 `requestAnimationFrame` 广播 `resize` 与 `antielement:playmode`（`detail: { playing, frameId, fullWindow? }`）；调节 Tweaks 时同步将 `__studio_apply_tweaks` 转发给所有 `childIframes`。
3. **`readComputedStyles` 防动画中间帧污染**：
   - 在编辑态点选元素采样计算样式前，若该元素存在正在 `running` 的入场/循环动画，仅在同步采样块内临时取定稿终态（或循环基准态）读取 `opacity / transform`，采样后恢复并在选中期间暂停位移动画，杜绝把半透明中间帧误存入 `<style data-ae-overrides="1">`。

### 2. 以主动声明为核心的 `↻ Replay` 分级重播机制

点击画板顶栏、`FullWindowView` 顶栏或 `TweaksPanel` 顶部的 `↻ Replay` 时，严格不重载 `srcDoc`，按两级路径执行：

1. **路径 A — 作品主动托管（`[data-ae-replay-managed="1"]` 或存在 `[data-ae-enter]` 元素，所有新作品标准路径）**：
   - 若当前画板为滚动宿主，将 `scrollHost.scrollTop` 复位到 `0`（完整保留 `<input>` / `<textarea>` / `<select>` 输入、筛选状态与当前 `tweakState`）；
   - 对画板内 `[data-ae-enter]` 元素执行 `aeCanvas.replayCss`（临时置 `animation: none` + 强制 `void el.offsetWidth` reflow + 恢复动画），即使首次 CSS `@keyframes` 早已结束从 `getAnimations()` 消失也能 100% 重播；
   - 派发 `CustomEvent('antielement:replay', { detail: { frameId, preserveState: true } })`，执行作品通过 `aeCanvas.onReplay(frameEl, cb)` 注册的 Motion / GSAP / 计数器 / 图表入场回调；**宿主绝不触碰其他 `document.getAnimations()`**，彻底避免误触发按钮悬停或已打开菜单。
2. **路径 B — 未接入 `aeCanvas` 的旧稿/导入稿受限兼容兜底**：
   - 严格排除所有 `CSSTransition` 实例（`typeof CSSTransition !== 'undefined' && anim instanceof CSSTransition`）、不可见/闭合浮层子树及 `iterations === Infinity` 循环动画，仅对仍存活的显式有限次数 `CSSAnimation` 尝试重播。

### 3. 静态输出（`static-output`）前置注入、异步就绪握手与选择性收敛

1. **`<head>` 首脚本前置注入**：
   - `buildThumbnailHtml` 与 PNG/PDF 导出（`motionContext: 'static-output'`）在 `<head>` 最顶端注入 `<script data-ae-static-flag="1">document.documentElement.setAttribute('data-ae-context','static-output');window.__AE_STATIC_OUTPUT__=true;</script>`，确保作品首行脚本执行时 `aeCanvas.isStaticOutput()` 即为 `true`。
2. **异步绘制有界就绪等待（`__aeWaitStaticReady`）**：
   - 作品中的异步图表、计数器或 WebGL Shader 可通过 `aeCanvas.registerPendingTask(label)` / `aeCanvas.readyAfter(promise)` 登记待完成绘制；计数归零且字体就绪后置 `window.__aeStaticReady = true` 并派发 `antielement:static-ready`。
   - `thumbnails.ts` 与 `exporter.ts` 通过 `settleForStaticCapture(win, { readyTimeoutMs: 1200 })` 做有界等待后再截图。
3. **严控 WAAPI 选择性收敛（保护退场动画 + 修复 `Number(null)` 循环归零缺陷）**：
   - 仅处理 `anim.playState === 'running'` 的活跃动画（**严禁触碰 `paused` / `idle` 等等待触发的淡出 Toast 或关闭退场动画**，保持原本关闭的弹窗/下拉菜单隐藏）：
     - **有限次数动画（`Number.isFinite(iters)`）**：仅当目标带 `[data-ae-enter]` 或关键帧判定为正向入场揭示（末帧 `opacity >= 0.9` 且不低于首帧）时才调用 `anim.finish()`；
     - **无限循环动画（`iters === Infinity`）**：绝不调用 `finish()`；严格校验 `data-ae-poster-time` 为非空字符串后再 `Number(...)` 解析（修复 `Number(null) === 0` 导致误停在 `0%` 的缺陷），未指定时准确停在 `Math.round(duration * 0.35)`（`35%` 周期代表帧）并 `pause()`。

---

### 预览隔离与恢复

- 主进程启动时设置 `IsolateSandboxedIframes:grouping/per-document`，预览 iframe 保持沙箱且不授予 `allow-same-origin`。默认按来源分组时，新预览可能复用仍在死循环的进程。升级 Electron 后须复测进程分离、立即重开和旧进程退出。
- 编辑器与全窗口演示在工作台可见时每 1.5 秒通过 `MessageChannel` 探测外层画布。探测从挂载开始，覆盖加载脚本卡住的情况。连续三个周期收不到回应才提示，恢复响应会自动收起提示。隐藏期间暂停计数。静态输出和独立 HTML 导出不注入探测脚本。
- 继续等待保留当前文档。停止预览会卸载 iframe，直到用户主动重新加载。重新加载使用最新画布内容，编辑器保留最近的视口和未提交的评论草稿，退出播放。预览内部的临时表单输入会丢失。检测超时本身不会反复重启脚本，也不会改写源文件。

## 编写交互动效 Artifact 的标准清单（`window.aeCanvas`）

1. **禁止在 `position: sticky` 祖先上设置 `overflow: hidden`**，全屏吸附区高度统一使用 `var(--ae-viewport-h, 100vh)`。
2. **优先通过 `window.aeCanvas` 接入滚动、重播、静态输出与离屏节能**（无需声明任何第三方库，Daemon 检测到 `aeCanvas` 或 `data-ae-enter` 即自动独立落盘 `_vendor/ae-canvas.js`）：
   - 静态判断与异步握手：`if (window.aeCanvas?.isStaticOutput()) { /* 直接填最终数字如 88、渲染完整图表与单帧材质 */ }`，异步绘制使用 `aeCanvas.readyAfter(promise)`；
   - 入场与重播：纯 CSS 入场元素加 `data-ae-enter`，脚本/库编排使用 `aeCanvas.onEntranceReady(frame, fn)` 与 `aeCanvas.onReplay(frame, () => { aeCanvas.replayCss(frame); ... })`；
   - 滚动宿主与无缩放偏差进度：使用 `aeCanvas.getScrollHost(frame)` 与 `aeCanvas.observeScrollProgress(section, cb)`（内部基于 `offsetTop` 累加与 capture 阶段监听，自动兼容 Overview Play、Single Play、`Fit` 缩放与独立浏览器）；
   - 离屏节能：将持续 `requestAnimationFrame` / WebGL 渲染包裹在 `aeCanvas.onActiveChange(frame, (active) => ...)` 中。
3. **按需离线声明动效与材质库**：简单控件过渡优先用 CSS（菜单 `~160ms` 锚定触发器 `transform-origin`，抽屉 `~220ms`）；弹簧布局/手势用 `<script data-ae-lib="motion"></script>`（`window.Motion`），复杂时间线用 `<script data-ae-lib="gsap"></script>`（`window.gsap`），动态材质用 `<script data-ae-lib="paper-shaders"></script>`（`window.PaperShaders`），3D 场景按需用 `<script data-ae-lib="three"></script>`（`window.THREE`，做好未点击安装前的优雅降级）。

---

## 自动化护栏

- 运行 `pnpm test` 覆盖[预览响应检测](../../apps/desktop/src/renderer/src/lib/previewHealth.test.ts)。安装桌面端 Electron 后，可在仓库根目录运行 [`node scripts/check-preview-isolation.mjs`](../../scripts/check-preview-isolation.mjs)，在临时配置和隐藏窗口中验证真实死循环及进程回收。旧进程退出可能需要数秒。
- 共享桥与目录单测：[motionBridge.test.ts](../../packages/shared/src/motionBridge.test.ts)、[tweaksState.test.ts](../../packages/shared/src/tweaksState.test.ts)
- 画布运行时与静态收敛单测：`apps/desktop/src/renderer/src/lib/singleCanvasRuntime.test.ts`、`apps/desktop/src/main/staticMotionSettle.test.ts`
- MCP 零脚本泄露与契约单测：[motionMetadataFormatter.test.ts](../../plugin/mcp-server/src/motionMetadataFormatter.test.ts)、[server.test.ts](../../plugin/mcp-server/src/server.test.ts)
