# 发布与部署指南（Release & Deployment）

> Status: Current
> Last reviewed: 2026-12-16
> Applies to: Dual-platform CI/CD (`ci.yml` + `release.yml`), macOS & Windows packaging, GitHub Release publishing, and in-app update artifact requirements.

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
     2. 并行在 **`macos-latest`** 打包 `.dmg` + `.zip` + `checksums.sha256`，在 **`windows-latest`** 打包 `Antielement-Design-Setup-<version>-x64.exe` + `checksums-win.sha256`；
     3. `publish` 任务通过 `node scripts/version-manager.mjs notes <version>` 提取当前版本双语更新日志，自动创建或更新对应的 GitHub Release 并挂载双端所有产物。
   - 也可在 GitHub Actions 页面手动触发 `workflow_dispatch`（选择 `all` / `windows` / `macos`），若留空 `publish_release_tag` 则仅产出构建产物用于试装验证，不创建 Release。
4. **本地发布前校验**：

   ```bash
   pnpm version:check
   pnpm build
   pnpm typecheck
   pnpm test
   ```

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
| `*.dmg` | macOS 首次安装（拖拽 `Antielement Design.app` 到 `Applications`） | **必须** |
| `*.zip` | macOS 应用内更新器（自动下载、校验并替换 `.app`） | **必须** |
| `checksums.sha256` | 由 `scripts/generate-checksums.mjs` 生成的 macOS `.dmg` / `.zip` SHA-256 校验清单 | **必须** |

## 3. 打包 Windows 发布产物（`.exe`）

Windows 安装包（`x64` NSIS）默认由 [`.github/workflows/release.yml`](../../.github/workflows/release.yml) 在 `windows-latest` 上自动构建，也支持在 Windows 本地手动打包：

1. **GitHub Actions 自动构建（推荐）**：
   - 推送 `v*` Tag 时与 macOS 产物并行自动构建并发布到 GitHub Release。
   - 也可在 GitHub Actions 页面手动触发 `workflow_dispatch` 选择 `windows` 进行试装构建（可选填写 `publish_release_tag` 追加上传到指定 Release）。
2. **Windows 本地打包命令**：

   ```bash
   ANTIELEMENT_CHECKSUMS_FILE=checksums-win.sha256 pnpm dist:win
   ```

   会在 `apps/desktop/release/` 下产出 `Antielement-Design-Setup-<version>-x64.exe` 与 `checksums-win.sha256`。

## 4. GitHub Release 产物清单（确保双端应用内更新生效）

每次发版（由 `release.yml` 自动上传，或本地补传），GitHub Release 应包含以下双端产物：

- macOS：`apps/desktop/release/*.dmg`、`apps/desktop/release/*.zip`、`apps/desktop/release/checksums.sha256`
- Windows：`apps/desktop/release/*-x64.exe`、`apps/desktop/release/checksums-win.sha256`

> [!IMPORTANT]
> 应用内更新器会强制校验更新包的 SHA-256（优先读取 Release asset `digest`，其次按平台查找 `<asset>.sha256`、`checksums-win.sha256` / `checksums-mac.sha256` 或 `checksums.sha256`）。如果缺失对应包或找不到匹配的 SHA-256 校验值，客户端会自动安全降级为提示用户前往 GitHub 手动下载，而不会执行自动安装。

## 5. 升级后的自动联动与平台说明

- **AGY 插件自动同步**：用户通过应用内更新重启进入新版本后，若本机已安装 `~/.gemini/config/plugins/antielement-design`（Windows 下为 `%USERPROFILE%\.gemini\config\plugins\antielement-design`）且非开发期软链接，桌面端会在启动时比对 `plugin.json` 版本号并在落后时自动静默覆盖同步（Windows 下自动生成调用 `bin\start-mcp.cmd` 的 `mcp_config.json`）。
- **macOS 签名与首次启动说明**：当前 macOS 构建使用 ad-hoc 签名（`identity: "-"`、`notarize: false`）。首次通过 `.dmg` 手动安装打开时可能需在「系统设置 → 隐私与安全性」点击 **仍要打开**；后续通过应用内更新下载 `.zip` 并由更新脚本替换后会自动清理 `com.apple.quarantine`。
- **Windows SmartScreen 与安装目录**：当前 Windows 构建暂未配置代码签名证书，首次运行 `.exe` 安装包时 Windows Defender SmartScreen 可能提示未知发布者，点击「更多信息 → 仍要运行」即可。安装包采用 `perMachine: true`（触发 UAC 提权）并配置了 `InstallDir "$PROGRAMFILES64\${APP_FILENAME}"`，默认安装到 `C:\Program Files\Antielement Design`，用户在浏览目录界面选择任意路径时会自动补全 `\Antielement Design` 子目录；应用内一键更新会在退出前于前台发起系统 UAC 提权（用户取消 UAC 时保持应用打开并保留已校验安装包，再次点击无需重新下载），提权后静默执行 `/S --updated --force-run` 覆盖安装并以普通用户权限重启新版本。
- **本地联调更新源环境变量**：
  - `ANTIELEMENT_UPDATE_REPO`：覆盖默认 GitHub 仓库（默认 `milkmikVC/antielement-design`）。
  - `ANTIELEMENT_UPDATE_FEED_URL`：覆盖最新 Release JSON 接口地址（用于本地测试服务联调）。

## 6. 官网自动部署（Vercel CI/CD）

官网静态站点位于 `apps/website/`，由 [`.github/workflows/deploy-website.yml`](../../.github/workflows/deploy-website.yml) 自动发布至 Vercel 生产环境（绑定域名 `https://antielement-design.com` 与 `https://antielement-design.cn`）：

- **触发条件**：仅当 `main` 分支产生变更且路径命中 `apps/website/**` 或 `.github/workflows/deploy-website.yml` 时自动运行；也支持在 GitHub Actions 页面通过 `workflow_dispatch` 手动触发。
- **部署前校验**：自动检查 `index.html`、`favicon.svg`、`robots.txt`、`vercel.json` 及全部 `./assets/*` 静态文件完整性，并对内联 `<script>` 执行 `node --check` 语法校验，通过后再执行 `vercel pull` → `vercel build --prod` → `vercel deploy --prebuilt --prod`。
- **所需 GitHub Repository Secrets**（`Settings → Secrets and variables → Actions`）：
  - `VERCEL_ORG_ID`（Vercel Team ID）
  - `VERCEL_PROJECT_ID`（Vercel Project ID）
  - `VERCEL_TOKEN`（在 [Vercel Account Tokens](https://vercel.com/account/tokens) 创建的 Personal/Team Access Token）
