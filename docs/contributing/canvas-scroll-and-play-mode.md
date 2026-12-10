# 画布滚动、吸顶（Sticky）与播放模式滚动容器规范

> Status: Current
> Last reviewed: 2026-12-09
> Applies to: `apps/desktop/src/renderer/src/lib/singleCanvasRuntime.ts`, `FullWindowView.tsx`, and interactive HTML Artifacts using `position: sticky` or scroll-driven effects.

## 问题背景：为什么吸顶顶栏、滚轮翻页与滚动动画在桌面端反复失效

在开发带有 `position: sticky`（如悬浮吸顶顶栏、整屏吸附式 Product Showcase）以及滚动驱动动画（如首屏 3D 视图下滑自动合拢）的 HTML 设计稿时，常见表现是**导出到独立浏览器正常，但在 Electron 桌面端画布中全部失效**。

根因同时存在于**桌面端画布运行时（`singleCanvasRuntime.ts`）**与**设计稿脚本的滚动宿主假设**两端：

1. **画布单页视图「填充（Fill）」编辑态并不是原生滚动**  
   在默认单页编辑态（`#ae-canvas-stage[data-view="single"][data-fit="fill"]` 且未进入播放态）下，`html, body` 与 `#ae-canvas-stage` 均为 `overflow: hidden`，画板外层 `.ae-frame-body` 对单页原生 HTML（`data-is-iframe="0"`）取 `height: auto`（整页完整高度）。滚轮事件会被 `stageEl` 拦截并改写 `#ae-canvas-world` 的 `transform: translate3d(x, y, 0)` 做画布平移，因此：
   - `window.scrollY` 与任意元素的 `scrollTop` 恒为 `0`；
   - 原生 `scroll` 事件永不触发；
   - `position: sticky` 无法吸附。
2. **历史缺陷：画布内 `▶ Play` 播放态对单页原生 HTML 未创建滚动容器且造成滚轮死锁**  
   此前 `singleCanvasRuntime.ts` 在 `applySingleLayout()` 中只对子 iframe 画板（`isIframe === true`，如导入的 Claude bundle）锁定 `height = sh + 'px'`，而对普通单页 HTML 画板（`isIframe === false`）即使进入 `data-playing="1"` 仍保持 `height: auto` 且缺少 `overflow-y: auto`。更糟的是，`stageEl` 的 `wheel` 监听见到 `.ae-frame-body[data-playing="1"]` 就直接 `return`（以为内部可原生滚动），导致单页 HTML 在画布内点击 `▶ Play` 后**既不能原生滚动也不能画布平移**，且所有 `position: sticky` 与 `scroll` 交互完全失效。
3. **脚本注入与挂载时序错位**  
   无论是画布模式（`<script data-ae-runtime="1">`）还是全窗口演示模式（`<script data-ae-fullwindow="1">`），运行时脚本都会追加在 `</body>` 之前、**晚于设计稿自身 `<script>` 执行**。因此设计稿在顶层同步执行 `document.getElementById('ae-full-stage')` 或 `document.getElementById('ae-canvas-stage')` 时，目标容器尚未创建；若运行时挂载后未广播 `resize` / 生命周期事件，设计稿就永远停留在错误的初始测量结果上。
4. **仅监听 `window` 或仅硬编码 `#ae-full-stage`**  
   只判断 `#ae-full-stage` 只能覆盖「全窗口打开（`FullWindowView`）」，遗漏了画布内 `▶ Play` 播放容器 `.ae-frame-body[data-playing="1"]`；此外在 `Fit` 缩放模式下直接用 `getBoundingClientRect().top` 算滚动进度会受 `transform: scale(fitZoom)` 影响产生偏差。

---

## 四种浏览环境与滚动宿主矩阵

| 运行环境 | 实际承载 `[data-ae-frame]` 的容器 | 滚动机制 | 原生 `position: sticky` | 设计稿应如何识别 |
| --- | --- | --- | --- | --- |
| **1. 独立浏览器 / 正式部署** | `document.body` / `window` | 原生 `window.scrollY` | 原生生效 | 无 `[data-ae-scroll-host="1"]` 且无 `#ae-canvas-stage` |
| **2. 全窗口演示（`FullWindowView`）** | `#ae-full-stage[data-ae-scroll-host="1"]` | 容器原生 `scrollTop`（`position: fixed; inset: 0; overflow: auto`） | 原生生效 | `frameRoot.closest('[data-ae-scroll-host="1"]')`（兼容回退 `#ae-full-stage`） |
| **3. 画布内 `▶ Play` 播放态（单页 `Fill` / `Fit`）** | `.ae-frame-body[data-playing="1"][data-ae-scroll-host="1"]` | 容器原生 `scrollTop`（锁定视口高度 + `overflow-y: auto`） | 原生生效 | `frameRoot.closest('[data-ae-scroll-host="1"]')` |
| **4. 画布单页编辑态（未点 `▶ Play`）** | `.ae-frame-body`（`height: auto`）位于 `#ae-canvas-world` 内 | `#ae-canvas-world` 的 `translate3d` 画布平移 | 原生不生效（编辑态默认按画布静态排版展示） | 如需在编辑「填充」态也能预览滚动/吸顶，必须在监听 `#ae-canvas-world` `style` 的 `MutationObserver` 微任务中**同步**解析 `translate3d` 并施加反向位移（严禁再套 `requestAnimationFrame`，否则会滞后 1 帧产生“滚动时晃动再被拽回”的橡皮筋抖动） |

---

## 已确立的桌面端运行时契约（`singleCanvasRuntime.ts`）

为彻底消除画布内播放与全窗口播放的割裂，`apps/desktop/src/renderer/src/lib/singleCanvasRuntime.ts` 现强制遵守以下契约：

1. **统一原生滚动宿主标记与视口变量**
   - 在 **FullWindowView**（`buildFullWindowFromParsed`）中，`#ae-full-stage` 固定带有 `data-ae-scroll-host="1"` 与 CSS 变量 `--ae-viewport-h: 100vh`。
   - 在 **画布单页视图 + `▶ Play`**（`canvasViewMode === 'single'`、`!info.isIframe`、`playingFrameId === activeSingleFrameId`）下：
     - `Fill` 模式将 `.ae-frame-body` 锁定为 `height = maxHeight = sh + 'px'`，设置 `overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; contain: style;`，标记 `data-ae-scroll-host="1"` 并写入 `--ae-viewport-h: <sh>px`。
     - `Fit` 模式在画板自然高度超出可用视口高度时，按缩放后真实逻辑视口高度 `fitViewportH = floor((sh - 48) / fitZoom)` 锁定高度并同样标记 `data-ae-scroll-host="1"` 与 `--ae-viewport-h: <fitViewportH>px`。
     - 进入/退出 `▶ Play` 时自动在 `viewport.y`（画布平移偏移）与 `body.scrollTop`（原生滚动位置）之间无缝承接，退出时清理 `data-ae-scroll-host`、`maxHeight`、`--ae-viewport-h` 并归零 `scrollTop`。
2. **滚轮事件防死锁保护**
   - `stageEl` 的 `wheel` 处理器仅在 `playingBody` 为子 iframe（`data-is-iframe="1"`）或**实际存在可滚动溢出**（`scrollHeight > clientHeight + 1` 或 `scrollWidth > clientWidth + 1`）时才交还原生滚动；在总览模式或短画板下自动回落到画布平移，绝不锁死滚轮。
3. **挂载与切换生命周期广播**
   - `buildFullWindowFromParsed` 在插入 `#ae-full-stage` 后，以及 `setPlayingFrame` 在切换播放态后，均会在同步与下一 `requestAnimationFrame` 派发 `window` 的 `resize` 事件与 `antielement:playmode` 自定义事件（`detail: { playing, frameId, fullWindow? }`），确保早于运行时执行的 Artifact 脚本自动重新探测滚动宿主并重算布局。

---

## 编写含吸顶 / 滚动交互 Artifact 的标准规范

1. **禁止在吸顶元素的祖先容器上设置 `overflow: hidden` 或 `overflow-x: hidden`**  
   `[data-ae-frame]` 根节点保持 `overflow: visible`；若某个局部区块（如 3D 展示区、背景光晕）需要裁切横向溢出，只在该局部区块自身设置 `overflow-x: clip` / `overflow: hidden`。
2. **全屏吸附区块优先使用 `var(--ae-viewport-h, 100vh)`**  
   避免写死 `100vh`，这样在画布 `Fit` 缩放播放态与 `Fill` / 独立浏览器下高度均精准贴合可见视口。
3. **统一探测滚动宿主并采用 capture 阶段监听**
   - 原生滚动宿主探测优先级：`frameRoot.closest('[data-ae-scroll-host="1"]')` → `document.getElementById('ae-full-stage')` → 可滚动的 `.ae-frame-body[data-playing="1"]` → `window`。
   - 同时监听 `window.addEventListener('scroll', ...)`、`document.addEventListener('scroll', ..., { capture: true, passive: true })`（因为子容器的 `scroll` 事件不冒泡）、`resize` 与 `antielement:playmode`。
   - 初始化时除了同步执行一次外，还需在 `requestAnimationFrame`、`load` 与 `antielement:playmode` 中再次刷新，避免早于运行时注入脚本执行而漏绑。
4. **滚动进度按布局坐标（`offsetTop`）而非缩放后屏幕像素计算**  
   计算某区块相对滚动宿主的起始位置时，沿 `offsetParent` 累加 `offsetTop` 至 `scrollHost`，再与 `scrollTop`、`offsetHeight - clientHeight` 做比值，天然免疫 `Fit` 缩放误差。

---

## 自动化护栏

- 单元测试护栏位于 [singleCanvasRuntime.test.ts](../../apps/desktop/src/renderer/src/lib/singleCanvasRuntime.test.ts)，会在测试运行时校验：
  - 画布单页播放态样式（`overflow-y: auto !important`）、`data-ae-scroll-host="1"`、`--ae-viewport-h` 与 `antielement:playmode` 事件派发；
  - `wheel` 处理器基于 `canScrollElementInDirection` 依次检查子容器与 `data-ae-scroll-host="1"` 播放体自身的溢出可滚方向；
  - `buildFullWindowHtml` 包含 `data-ae-scroll-host`、`--ae-viewport-h: 100vh` 与挂载后 `notifyFullStageReady` 广播；
  - 注入运行时与全窗口脚本均可经 `new Function(...)` 语法校验通过。
