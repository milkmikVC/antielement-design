# Desktop 浮层、下拉与弹框点击收起规范

> Status: Current
> Last reviewed: 2026-12-08
> Applies to: Electron desktop renderer popovers, dropdowns, pickers, context menus, and modal dialogs.

## 为什么“点击外部收起”在本项目中反复踩坑

在 `apps/desktop` 中，直接手写 `window.addEventListener('pointerdown', ...)` 或普通无遮罩浮层会触发以下四类平台边界问题：

1. **沙箱化画布 `<iframe>` 隔离（`ArtifactViewport.tsx`）**  
   画布中的点击、右键与键盘焦点位于 `<iframe sandbox="allow-scripts ...">` 内部，不会冒泡到父窗口 `window`。如果没有父窗口透明遮罩（backdrop）接管指针事件，点击画布任意区域都无法触发父窗口的 click-outside 收起；从 iframe 内触发打开的浮层如果未把焦点拉回浮层，`Escape` 键也会继续留在 iframe 内无法响应。
2. **无边框 Electron 顶部拖拽区吞没点击（`.ae-drag-region`）**  
   主窗口顶部 54px `<header className="ae-drag-region">` 使用 `-webkit-app-region: drag`。任何 `fixed inset-0` 全屏遮罩如果缺少 `ae-no-drag`（`-webkit-app-region: no-drag`），点击顶部栏空白处会被系统窗口拖拽拦截，既收不掉浮层又会误拖窗口。
3. **CSS 层叠上下文（Stacking Context）错位（`.ae-view-in`）**  
   `App.tsx` 外层容器带有 `.ae-view-in`（动画保留 `transform: translateY(0)`），会创建独立层叠上下文。**禁止**只把遮罩 `Portal` 到 `document.body` 却把浮层本体留在原 DOM 树内，否则 `body` 下的 `z-40` 遮罩会把局部上下文内的 `z-50` 浮层挡在下面；遮罩与浮层必须同处一个层叠上下文（全部 Portal，或作为同级兄弟节点一起渲染）。
4. **受控输入未失焦导致草稿丢失**  
   在关闭浮层前（如外部点击或按 `Escape`），如果文本框或色值输入尚未触发 `blur` / 防抖提交，应在 `onDismiss` / 关闭回调中主动 flush 未提交的增量更新。

---

## 选型矩阵（新做任何下拉 / 选色 / 选字体 / 弹框先查此表）

| 场景 | 正确实现方式 | 关键要求 |
| --- | --- | --- |
| **父窗口 DOM 按钮触发的下拉/气泡**（工具栏、筛选、语言切换、导出面板等） | 复用 `apps/desktop/src/renderer/src/components/ui/popover.tsx`（`Popover` / `PopoverContent`） | 内置 `ae-no-drag fixed inset-0 z-40` 全屏关闭遮罩 + `onContextMenu` 右键关闭 + Radix 外部点击/Escape 管理 |
| **由画布 iframe 坐标或任意坐标锚定的浮层**（Design System 选色器/排版编辑器、画板导出菜单等） | 复用 `apps/desktop/src/renderer/src/components/ui/floating-layer.tsx`（`FloatingDismissLayer`） | 同层渲染 `ae-no-drag fixed inset-0 z-40` 透明遮罩（处理左/右键点击画布与标题栏）+ `z-50` 浮层 + 挂载时 `focus({ preventScroll: true })` 夺回焦点 + capture 阶段 `Escape` 与 `pointerdown` 兜底；回调存 ref，避免父组件重渲染抢焦点 |
| **全屏模态弹框**（导入、重命名、删除确认、设置、错误提示等） | 外层使用 `ae-no-drag fixed inset-0 z-50` 遮罩 + `onClick` 关闭（内层卡片 `e.stopPropagation()`）+ `Escape` 监听 | 提交中（`submitting` / `isInstalling`）禁用背景/Esc 关闭，其余状态必须支持点击外部与 `Escape` 关闭 |
| **画布右键菜单（允许跨目标 1-click 直接重新右键）** | `CanvasContextMenu.tsx` + `ArtifactViewport.tsx` + `singleCanvasRuntime.ts` 协议桥接 | 保留无全屏遮罩模式，通过父窗口 capture `pointerdown` / `wheel` / `Escape` / `blur` 与 iframe `__studio_dismiss_context_menu` 协同收起 |

---

## 禁止事项与自动化护栏

- **禁止**在普通业务组件中手写 `window.addEventListener('pointerdown' | 'mousedown' | 'click', ...)` 或 `document.addEventListener(...)` 来模拟点击外部收起。
- **禁止**编写不带 `ae-no-drag` 的 `fixed inset-0` 全屏遮罩。
- 仓库已内置静态护栏测试：[floating-layer.test.ts](../../apps/desktop/src/renderer/src/components/ui/floating-layer.test.ts)，会在 `pnpm test` 时扫描 `apps/desktop/src/renderer/src/components/**/*.tsx`，一旦出现违规监听器或缺失 `ae-no-drag` 的遮罩将直接失败。
