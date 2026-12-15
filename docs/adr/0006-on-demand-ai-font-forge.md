# ADR 0006: 按需 AI 定制展示字体工坊（`packages/font-forge`）与多宿主解耦协议

> Status: Current (Implemented across font-forge, daemon, MCP, custom-font skill, and desktop FontPicker)
> Last reviewed: 2026-12-14
> Applies to: On-demand AI custom display font generation, copyright guardrails, pure-TS/WASM compilation, and multi-host (Antigravity + Codex) workflow integration.

## Status

Accepted（遵循 [ADR-0003](./0003-antigravity-as-sole-ai-brain.md) 与多宿主扩展 ADR-0005）

## Context

设计师在 Antielement Design 中制作 Hero 标题、品牌展示卡片与海报原型时，常遇到两类痛点：

1. **商用字体版权风险**：直接套用商业付费字库存在授权风险；即使将商业 `.ttf` 喂给生图模型微调，若输入端受商业字库 EULA 约束或输出与商业字体实质性相似，仍存在侵权隐患。
2. **生图位图不可排版复用**：Nano Banana 3 等新一代图像编辑模型已具备极高的中英文字形重构能力（实测 7×4 英文与 4×4 中文 16 字对齐网格的定位误差均 `< 0.8 px`，复杂汉字 16/16 笔画准确），但直接输出位图无法在 HTML/CSS 画布里自由调字号、换颜色、改文案或交付前端使用。

同时，Antielement Design 坚持两项长期架构边界：

- **Electron 独立桌面端与 Local Daemon 不内置 LLM / 生图 API 调用或模型密钥管理**，AI 能力统一由外部平级宿主（Antigravity、Codex）驱动；
- 工程为跨平台（macOS arm64 / Windows x64）纯 TypeScript + Electron Monorepo，不能要求终端用户本机安装 Python、`fontTools` 或原生编译工具链。

## Decision

### 1. 架构解耦：确定性本地编译引擎 vs 宿主无关 AI 编排

将「定制字体生成」拆为完全解耦的两半，不把任何外部生图 API 写进 Daemon 或 Electron：

- **确定性字体工坊引擎（`packages/font-forge`，纯 TypeScript + WASM）**：
  1. `prepareFontGrid`（骨架网格渲染与版权审查）：默认基于内置 **SIL OFL 开源字体骨架**（支持中英展示字：英文 `7×4` `A–Z & !` / 可选补跑 `a–z 0–9`，中文 `4×4` `8–16` 字按需 Hero 子集），输出带浅青分格线与浅粉基线/字面框的高清 PNG 网格图、`gridSpec` 坐标契约与标准排印 Prompt 模板；
  2. `auditFontLicense`（外部字体版权护栏）：允许用户主动指定自定义本地字体作为骨架，但强制解析其 `name` 表版权/许可字段——对非 SIL OFL / Apache-2.0 / MIT 等开源许可的商业字体返回明确 `commercial-risk` 警告并引导切回开源骨架；
  3. `compileFontFromGrid`（寻线切格 + 矢量化 + 打包）：自动检测青/粉定位线（缺失时自动回退行列投影切格，兼容不同宿主的生图模型差异），以 `max(R, G, B)` 通道无损消线，经 2× 超分平滑 + **亚像素 Marching Squares 与保角 Schneider 三次贝塞尔拟合** 矢量化，自动校验内外孔缠绕、归一化字高/字面框、计算比例侧边距与展示字距表（`kern`），编译为标准二进制 `.ttf`（`0x00010000`）与 `.woff2`（`wOF2`），无缝对接现有 `inject_fonts` 与 `FontPicker`。
- **多宿主中立 Skill 编排（后续合入 `plugin/skills/custom-font/SKILL.md`）**：
  - **Tier 1（Antigravity）**：自动调用内置 `image-generator`（Nano Banana 3）串行生成网格图，肉眼校验后直接编译并热注入画布；
  - **Tier 2（带图像编辑工具的 Codex）**：调用当前会话可用参考图编辑工具，依赖 `compileFontFromGrid` 的强鲁棒网格校验与回退切格完成编译；
  - **Tier 3（纯编码、无生图工具的 Codex）**：支持两路优雅协作——(a) 跨宿主共享：直接通过 `list_fonts` 复用 Antigravity 在同一项目已注入的定制字体；(b) 外部生图接力：`prepare_font_grid` 输出网格图与可复制 Prompt，用户于外部生图工具生成后交回路径给 `compile_font_from_grid` 编译注入。

### 2. 版权与合规护栏（产品内建）

1. **开源骨架默认锁死**：内置骨架仅收录 SIL OFL / Apache-2.0 等明确允许修改衍生的开源字体，编译产物元数据与导出包默认附带衍生溯源说明（`LICENSE-OFL-DERIVED.txt`）。
2. **风格语义抽象转译**：Skill 明确禁止抓取商业官网字体文件或商业字体截图作 1:1 复刻，也禁止在生图 Prompt 中点名照抄特定商业品牌字体；当用户提出参照某种知名风格时，自动将其抽象为纯排印学流派特征描述，并叠加原创差异化字形细节与独立命名。

### 3. 交互模式与 MVP 范围

- **字符集 MVP**：首版同时支持 **英文展示字**（`A–Z & !`，可选扩展 `a–z + 0–9` 批次，并默认将小写映射为大写避免豆腐块）与 **中文按需 Hero 子集**（自动从标题文案去重提取 `8–16` 字按 `4×4` 网格编译，`WOFF2` 体积 ~`15–20 KB`）。
- **双路径体验**：常规原型制作时直接编译并热注入当前画布；专项品牌字体探索时可像 `design-options` 一样先输出 2–3 套实时可编辑标本帧供比选，选定后再写入 Design System。
- **不以全量中文字库为目标**：6,763 字全量中文字库不在本工坊范围内，正文继续复用 Antielement 预置中英免费商用字体。

### 4. 纯 JS / WASM 跨平台技术栈

为保证 `electron-builder` 在 macOS arm64 与 Windows x64 下零原生编译（不依赖 Python 或 `node-gyp`），`packages/font-forge` 采用纯 JS / WASM 技术栈：

- `fontkit`（MIT）：读取 `.ttf`/`.otf`/`.woff`/`.woff2`/`.ttc`、实例化可变字体、提取 `name` 表版权信息与字符 SVG 轮廓；
- `@resvg/resvg-wasm`（MPL-2.0）：将矢量网格 SVG 精确栅格化为 PNG；
- `jpeg-js`（BSD-3-Clause）+ `pngjs`（MIT）：纯 JS 解码/编码网格位图；
- 自研纯 TS 亚像素 Marching Squares + 保角 Schneider 三次贝塞尔拟合器：无 GPL-2.0 许可冲突，保留锐利衬线尖角；
- `svg2ttf`（MIT）+ `wawoff2`（MIT）：纯 JS/WASM 编译标准 `.ttf` 与 `.woff2`。

## Consequences

- **正向收益**：彻底打通「开源骨架 → AI 原创字形 → 真实 `.ttf`/`.woff2` → Antielement 画布实时排版 & 可导出商用」闭环；完全兼容 ADR-0005 多宿主平级架构；`packages/font-forge` 作为独立包开发，与正在进行中的 `integrate_chatgpt_codex` 分支零文件冲突。
- **额外成本**：引入 `@resvg/resvg-wasm` 与 `wawoff2` 两个 WASM 包（约数 MB），需要针对 Daemon 打包路径做好静态资源加载测试；亚像素矢量化参数需通过真实英文与复杂汉字回归测试持续守护。
- **落地状态**：已完成全链路落地——`packages/font-forge` 核心引擎、Daemon Protocol v3（`prepare`/`compile`/`export`）、MCP 工具 `prepare_font_grid` & `compile_font_from_grid`、宿主中立 `plugin/skills/custom-font/SKILL.md` 及 Electron `FontPicker` 徽章与一键导出字体包均已合入并通过端到端集成测试。
