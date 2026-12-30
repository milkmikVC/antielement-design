# 发布与部署指南（Release & Deployment）

> Status: Current
> Last reviewed: 2026-12-30
> Applies to: Dual-platform CI/CD (`ci.yml` + `release.yml`), motion library licensing checks, macOS & Windows packaging (including externalized `Resources/motion-engine` and pinned Tier B managed toolchain manifest), GitHub Release publishing, and in-app update artifact requirements.

## 1. 日常开发 CI 与发版流程

1. **分支与并行开发 CI（[`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)）**：
   - 日常功能从 `dev` 开 worktree / 功能分支开发，合并到 `dev`（以及 `dev` 合入 `main`）均通过 PR 完成；纯文档变更（`docs/**`、`README*.md`、`LICENSE`）自动跳过 CI。
   - 每次向 `dev` 或 `main` 发起 PR 或推送时，CI 会在 **`macos-latest`** 与 **`windows-latest`** 上并行执行轻量校验（`pnpm version:check`、`pnpm build`、`pnpm typecheck`、`pnpm test`），不执行安装包打包，确保跨平台问题在合入 `dev` 前暴露。
   - Windows 的 CI 和发版任务使用 `pnpm test --no-file-parallelism` 逐个运行测试文件，减少并发启动浏览器和 Git 进程引起的超时。macOS 保持默认并行配置。
2. **集中编写更新日志与升级版本号（发版前在 `dev` 执行）**：
   - 功能 PR 合入 `dev` 时无需修改 `CHANGELOG.md`（避免多 worktree 冲突）。
   - 准备发版时，先在 `dev` 的 `CHANGELOG.md` `## [Unreleased]` 区块下汇总面向用户的中英双语更新说明，再运行：

     ```bash
     pnpm release:prepare <version>
     ```

   - 该命令由 `scripts/version-manager.mjs` 同步更新根 `package.json`、各 workspace 包清单、`plugin/plugin.json`、`packages/shared/src/version.ts` 与 `CHANGELOG.md`（将 `[Unreleased]` 晋升为目标版本）。
   - **更新日志编写规范**：每个版本在 `CHANGELOG.md` 中统一提供 `### 中文` 与 `### English` 双语区块（内部分别使用 `#### 新增 / 变更 / 修复` 与 `#### Added / Changed / Fixed`），仅从**用户感知的功能与修复**角度简明描述（例如新增了什么能力、修复了什么问题），避免写入包名、配置项或代码实现细节。
3. **发版 PR 与打 Tag 全自动发布（[`.github/workflows/release.yml`](../../.github/workflows/release.yml)）**：
   - 将已完成 `release:prepare` 的 `dev` 分支通过 PR 合入 `main`（确认双端 CI 通过）。
   - 在 `main` 上创建并推送 `v<version>` Tag（例如 `git tag v0.1.5 && git push origin v0.1.5`），自动触发 `Release (macOS & Windows)`：
     1. `prepare` 任务校验 `v<version>` 与 `package.json` 一致及 `pnpm version:check`；
     2. 并行在 **`macos-latest`** 打包 `.dmg` + `.zip` + `checksums.sha256`，在 **`windows-latest`** 打包 `vibit-Setup-<version>-x64.exe` + `checksums-win.sha256`；
     3. `publish` 任务通过 `node scripts/version-manager.mjs notes <version>` 提取当前版本双语更新日志，自动创建或更新对应的 GitHub Release 并挂载双端所有产物。
   - 也可在 GitHub Actions 页面手动触发 `workflow_dispatch`（选择 `all` / `windows` / `macos`），若留空 `publish_release_tag` 则仅产出构建产物用于试装验证，不创建 Release。
4. **本地发布前校验**：

   ```bash
   pnpm version:check
   pnpm build
   pnpm typecheck
   pnpm test
   ```

### 1.1 发版前第三方动效与材质库许可证合规门禁（Pre-Release Motion Library Licensing Gate）

每次向公众正式发布包含离线动效与材质库的安装包或 Release Tag 前，**必须**逐项核查并确认以下第三方许可证合规要求（定义于 `packages/shared/src/motionBridge.ts` 的 `VENDOR_LIB_CATALOG`）：

> [!WARNING]
> **GSAP Standard "No-Charge" License 公开发版前竞争性工具授权确认门禁**
> 开发阶段 Tier 1 随包内置了 `gsap`（GSAP Core `window.gsap`，受官方 [GSAP Standard "No-Charge" License](https://gsap.com/standard-license/) 约束）。由于该许可证对“与 Webflow 可视化动画构建能力形成竞争的工具（competing visual animation building tools）”设有专门限制条款，**在向公众正式分发含内置 `gsap.js` 的桌面安装包之前，必须完成官方授权范围确认与法务签核**。代码层已将 `VENDOR_LIB_CATALOG` 中每个库的 `tier`（`'bundled' | 'downloadable'`）解耦为纯声明式配置，如发版前法务核查需调整分发形态，直接切换配置项即可，无需重构业务或画布代码。

- **第三方开源许可证与版权声明随包核查清单（`Apache-2.0` & `MIT`）**：
  - **`@paper-design/shaders`（`paper-shaders`，`window.PaperShaders`，Tier 1 `bundled`）**：许可证为 **`Apache-2.0`**（**严禁误标为 MIT**）。发版前确认桌面安装包内置资源及作品导出生成的 `_vendor/THIRD_PARTY_NOTICES.txt` 均完整附带 Apache License 2.0 正文与上游版权/NOTICE 声明。
  - **`motion`（`window.Motion`，Tier 1 `bundled`，`MIT`）**：确认随包及导出 `_vendor/THIRD_PARTY_NOTICES.txt` 保留完整 `MIT` 版权与许可声明。
  - **`three`（`window.THREE`，Tier 2 `downloadable`，`three@0.160.0`，`MIT`）**：确认默认**不打入**桌面安装包体积，保持用户点击触发下载、强制校验锁定 `SHA-256`（`170c6789f43217c96b3170f4b42fafe135de7f7cd48497a4218f9757ee1d49fa`）并在落盘 `_vendor/three.js` 时同步写入 `MIT` 版权声明。
  - **`ae-canvas.js`（`window.aeCanvas` 独立画布适配桥）**：属本仓库自有画布桥接脚本，与第三方库完全解耦，纯 CSS + 原生 JS 作品无需附带第三方动效库即可独立运行与导出。

## 2. 打包 macOS 发布产物

在仓库根目录执行（或先完成依赖包构建后在桌面端执行）：

```bash
pnpm dist:mac
# 或（需确保 @antielement/shared / @antielement/daemon / @antielement/mcp-server 已构建）
pnpm --filter @antielement/desktop dist:mac
```

构建完成后，会在 `apps/desktop/release/` 下产出以下产物（按当前版本号命名）：

| 产物 | 用途 | 是否必须上传 |
| --- | --- | --- |
| `*.dmg` | macOS 首次安装（拖拽 `vibit.app` 到 `Applications`） | **必须** |
| `*.zip` | macOS 应用内更新器（自动下载、校验并替换 `.app`） | **必须** |
| `checksums.sha256` | 由 `scripts/generate-checksums.mjs` 生成的 macOS `.dmg` / `.zip` SHA-256 校验清单 | **必须** |

### 2.1 外部化 `Resources/motion-engine` 打包、体积与受管 Tier B 工具链说明

`dist:mac`、`dist:mac:dir`、`dist:win` 与 `dist:win:dir` 均已自动串联 `pnpm run motion:materialize`（执行 [`scripts/materialize-motion-engine.mjs`](../../scripts/materialize-motion-engine.mjs)）并在 [`apps/desktop/scripts/after-pack.mjs`](../../apps/desktop/scripts/after-pack.mjs) 中完成包内暂存与强校验：

- **外部化部署与 `after-pack.mjs` 强校验**：`@hyperframes/producer@0.10.81` 运行时需从同级磁盘目录加载 `hyperframe.manifest.json`、`hyperframe.runtime.iife.js` 及 4 个 `worker_threads` 脚本（`compileWorker.js`、`hyperframeLintWorker.js`、`healthWorkerThread.js`、`shaderTransitionWorker.js`），不可拍扁进 `app.asar`；同时 `electron-builder` 默认 `FileMatcher` 会过滤 `extraResources` 内的 `node_modules` 与隐藏目录 `.pnpm`。因此：
  1. `materialize-motion-engine.mjs` 执行 `pnpm --filter @antielement/motion-engine deploy --prod --legacy packages/motion-engine/.deploy-runtime` 物化生产依赖。引擎包通过 `files` 仅收录编译目录 `dist`，排除工作区源码与测试。脚本随后剔除非运行期 `.d.ts` / `.map` / `__test_utils__` 以及会导致 `@electron/osx-sign` 递归死循环（`ENAMETOOLONG`）的 pnpm 自引用环路软链，并随附 [`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md)；
  2. `after-pack.mjs` 在代码签名（macOS）或 NSIS 封装（Windows，自动解引用软链为普通目录）前将 `.deploy-runtime` 完整拷入 `Contents/Resources/motion-engine`（macOS）或 `resources/motion-engine`（Windows/Linux），并当场校验 `dist/index.js`、`dist/motionWorkerEntry.js` 及全部 6 个 `@hyperframes/producer/dist/` 伴生文件均真实存在于包内（缺失任一文件即中断构建）。
- **跨平台原生依赖注意事项**：`motion-engine` 传递依赖平台原生二进制（`@img/sharp-libvips-<os>-<arch>` 与 `@esbuild/<os>-<arch>`），因此 **macOS 与 Windows 安装包必须各自在对应目标操作系统与架构上执行 `motion:materialize`**，严禁跨平台直接复用 `.deploy-runtime/` 目录（该目录已加入 `.gitignore`）。
- **实测体积与 Tier B 上游按需工具链清单（`DEFAULT_MOTION_TOOLCHAIN_MANIFEST` `2026.12.1`）**：
  - `darwin-arm64` 下裁剪后的 `Resources/motion-engine` 实测为 `4,841` 个文件、`91.33 MiB` 逻辑体积（裁剪掉 `4,060` 个非运行期文件 / `34.81 MiB`），安装包压缩体积增量约 `28.2 MiB`（`.tar.gz`）/ `33.4 MiB`（`.zip`）。
  - 重度无头浏览器与 FFmpeg（Tier B）**不打入桌面安装包（`0 B` 预捆绑）**，默认按需从固定不可变上游 CDN 下载三组件并逐个强制校验 64 位 SHA-256 摘要，原子落盘至 `~/.vibit/toolchains/motion/2026.12.1/`（首次 `darwin-arm64` 下载总计 `129,978,430 B` / `129.98 MB`，二次调用 `0` 网络请求复用本地缓存）：
    - **FFmpeg（`GPL-3.0-or-later`）**：`@ffmpeg-installer/darwin-arm64@4.1.5`、`@ffmpeg-installer/{darwin-x64,win32-x64,linux-x64}@4.1.0`（对应源码归档 `https://ffmpeg.org/releases/ffmpeg-4.4.1.tar.xz`）；
    - **FFprobe（`GPL-3.0-or-later`）**：`@ffprobe-installer/darwin-arm64@5.0.1`、`@ffprobe-installer/{darwin-x64,win32-x64}@5.1.0`、`@ffprobe-installer/linux-x64@5.2.0`；
    - **Headless Browser（`BSD-3-Clause`）**：Google Chrome for Testing **`159.0.8154.112`** `chrome-headless-shell`（`mac-arm64` / `mac-x64` / `win64` / `linux64`）。
  - **许可证自动持久化与镜像源配置**：安装完成时自动在 `~/.vibit/toolchains/motion/<version>/LICENSES/` 与 `~/.vibit/toolchains/motion/LICENSES/` 写入 `FFMPEG-LICENSE.txt`、`ffmpeg-buildconf.txt`、`CHROMIUM-LICENSE.txt`（自归档提取 `LICENSE.headless_shell`）及 `SOURCES.json`（连同 `receipt.json`）。离线或企业内网环境可通过环境变量 **`VIBIT_MOTION_TOOLCHAIN_MANIFEST_URL`** 指向自托管镜像清单 JSON（仍强制执行 64 位十六进制 SHA-256 摘要校验，绝不允许全零或占位校验值）。

## 3. 打包 Windows 发布产物（`.exe`）

Windows 安装包（`x64` NSIS）默认由 [`.github/workflows/release.yml`](../../.github/workflows/release.yml) 在 `windows-latest` 上自动构建，也支持在 Windows 本地手动打包：

1. **GitHub Actions 自动构建（推荐）**：
   - 推送 `v*` Tag 时与 macOS 产物并行自动构建并发布到 GitHub Release。
   - 也可在 GitHub Actions 页面手动触发 `workflow_dispatch` 选择 `windows` 进行试装构建（可选填写 `publish_release_tag` 追加上传到指定 Release）。
2. **Windows 本地打包命令**：

   ```bash
   ANTIELEMENT_CHECKSUMS_FILE=checksums-win.sha256 pnpm dist:win
   ```

   会在 `apps/desktop/release/` 下产出 `vibit-Setup-<version>-x64.exe` 与 `checksums-win.sha256`。

## 4. GitHub Release 产物清单（确保双端应用内更新生效）

每次发版（由 `release.yml` 自动上传，或本地补传），GitHub Release 应包含以下双端产物：

- macOS：`apps/desktop/release/*.dmg`、`apps/desktop/release/*.zip`、`apps/desktop/release/checksums.sha256`
- Windows：`apps/desktop/release/*-x64.exe`、`apps/desktop/release/checksums-win.sha256`

> [!IMPORTANT]
> 应用内更新器会强制校验更新包的 SHA-256（优先读取 Release asset `digest`，其次按平台查找 `<asset>.sha256`、`checksums-win.sha256` / `checksums-mac.sha256` 或 `checksums.sha256`）。如果缺失对应包或找不到匹配的 SHA-256 校验值，客户端会自动安全降级为提示用户前往 GitHub 手动下载，而不会执行自动安装。

## 5. 升级后的自动联动与平台说明

- **AGY 插件自动同步**：用户通过应用内更新重启进入新版本后，若本机已安装 `~/.gemini/config/plugins/antielement-design`（Windows 下为 `%USERPROFILE%\.gemini\config\plugins\antielement-design`）且非开发期软链接，桌面端会在启动时比对 `plugin.json` 版本号并在落后时自动静默覆盖同步（Windows 下自动生成调用 `bin\start-mcp.cmd` 的 `mcp_config.json`）。
- **macOS 签名与首次启动说明**：当前 macOS 构建使用 ad-hoc 签名（`identity: "-"`、`notarize: false`）。首次通过 `.dmg` 手动安装打开时可能需在「系统设置 → 隐私与安全性」点击 **仍要打开**；后续通过应用内更新下载 `.zip` 并由更新脚本替换后会自动清理 `com.apple.quarantine`。
- **Windows SmartScreen 与安装目录**：当前 Windows 构建暂未配置代码签名证书，首次运行 `.exe` 安装包时 Windows Defender SmartScreen 可能提示未知发布者，点击「更多信息 → 仍要运行」即可。安装包采用 `perMachine: true`（触发 UAC 提权）并配置了 `InstallDir "$PROGRAMFILES64\${APP_FILENAME}"`，默认安装到 `C:\Program Files\vibit`，用户在浏览目录界面选择任意路径时会自动补全 `\vibit` 子目录；应用内一键更新会在退出前于前台发起系统 UAC 提权（用户取消 UAC 时保持应用打开并保留已校验安装包，再次点击无需重新下载），提权后静默执行 `/S --updated --force-run` 覆盖安装并以普通用户权限重启新版本。
- **本地联调更新源环境变量**：
  - `ANTIELEMENT_UPDATE_REPO`：覆盖默认 GitHub 仓库（默认 `milkmikVC/antielement-design`）。
  - `ANTIELEMENT_UPDATE_FEED_URL`：覆盖最新 Release JSON 接口地址（用于本地测试服务联调）。

## 6. 官网自动部署（Vercel CI/CD）

官网位于 `apps/website/`，由 [Deploy Website (Vercel)](../../.github/workflows/deploy-website.yml) 发布到 [vibit.design](https://vibit.design/)。`www.vibit.design` 跳转到主域名，原有 `.com` 和 `.cn` 域名继续可用。

- **自动发布** — 合入 `main` 的变更涉及 `apps/website/**` 或工作流本身时，先检查必需文件、本地资源引用和内联脚本语法，再从官网目录执行 `vercel deploy --prod`。官网是纯静态站点，无需运行 `vercel pull` 或 `vercel build`。
- **手动验证** — 在 GitHub Actions 选择该工作流并点击 **Run workflow**。选择功能分支或 `dev` 时仅执行试跑（`--dry`），检查项目访问和待上传文件。选择 `main` 会实际发布到生产环境。
- **访问权限** — 在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 配置 `VERCEL_ORG_ID`（团队 ID）、`VERCEL_PROJECT_ID`（官网项目 ID）和 `VERCEL_TOKEN`（仅限官网项目的 [Vercel 令牌](https://vercel.com/account/tokens)）。工作流通过两个 ID 关联已有项目。请保留[支持项目级令牌的部署命令](https://github.com/vercel/vercel/pull/16999)，避免用需要额外账号或团队权限的 `--scope` 或 `vercel pull`。
