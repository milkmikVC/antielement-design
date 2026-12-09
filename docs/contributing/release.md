# 发布与部署指南（Release & Deployment）

> Status: Current
> Last reviewed: 2026-12-08
> Applies to: macOS & Windows build, packaging, GitHub Release publishing, and in-app update artifact requirements.

## 1. 版本号与发布准备

1. **分支规范**：日常开发在 `dev` 或功能分支完成，合入 `main` 必须通过 Pull Request（PR）。
2. **统一升级版本与变更日志**：

   ```bash
   pnpm release:prepare <version>
   ```

   该命令由 `scripts/version-manager.mjs` 同步更新根 `package.json`、各 workspace 包清单、`plugin/plugin.json`、`packages/shared/src/version.ts` 与 `CHANGELOG.md`。

   **更新日志编写规范**：每个版本在 `CHANGELOG.md` 中统一提供 `### 中文` 与 `### English` 双语区块（内部分别使用 `#### 新增 / 变更 / 修复` 与 `#### Added / Changed / Fixed`），仅从**用户感知的功能与修复**角度简明描述（例如新增了什么能力、修复了什么问题），避免写入包名、配置项或代码实现细节。
3. **发布前校验**：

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

## 3. 打包 Windows 发布产物（`.exe` + GitHub Actions）

Windows 安装包（`x64` NSIS）支持在 Windows 环境本地构建，或通过 GitHub Actions 在 `windows-latest` 上自动构建：

1. **GitHub Actions 自动构建（推荐）**：
   - 工作流文件位于 [`.github/workflows/release-windows.yml`](../../.github/workflows/release-windows.yml)。
   - 推送 `v*` Tag 时自动触发构建，并在对应 GitHub Release 中上传 `Antielement-Design-Setup-<version>-x64.exe` 与 `checksums-win.sha256`（若该 Tag 尚未创建 Release，会先创建草稿 Release 避免与 macOS 手动上传冲突）。
   - 也可在 GitHub Actions 页面手动触发 `workflow_dispatch`（可选填写 `release_tag` 直接追加上传到指定 Release）。
2. **Windows 本地打包命令**：

   ```bash
   ANTIELEMENT_CHECKSUMS_FILE=checksums-win.sha256 pnpm dist:win
   ```

   会在 `apps/desktop/release/` 下产出 `Antielement-Design-Setup-<version>-x64.exe` 与 `checksums-win.sha256`。

## 4. 上传 GitHub Release（确保双端应用内更新生效）

发布新版本 Tag（例如 `v0.1.4`）并创建 GitHub Release 时，**请务必确保 macOS 与 Windows 产物均已上传**：

- macOS：`apps/desktop/release/*.dmg`、`apps/desktop/release/*.zip`、`apps/desktop/release/checksums.sha256`
- Windows：`apps/desktop/release/*-x64.exe`、`apps/desktop/release/checksums-win.sha256`

> [!IMPORTANT]
> 应用内更新器会强制校验更新包的 SHA-256（优先读取 Release asset `digest`，其次按平台查找 `<asset>.sha256`、`checksums-win.sha256` / `checksums-mac.sha256` 或 `checksums.sha256`）。如果缺失对应包或找不到匹配的 SHA-256 校验值，客户端会自动安全降级为提示用户前往 GitHub 手动下载，而不会执行自动安装。

## 5. 升级后的自动联动与平台说明

- **AGY 插件自动同步**：用户通过应用内更新重启进入新版本后，若本机已安装 `~/.gemini/config/plugins/antielement-design`（Windows 下为 `%USERPROFILE%\.gemini\config\plugins\antielement-design`）且非开发期软链接，桌面端会在启动时比对 `plugin.json` 版本号并在落后时自动静默覆盖同步（Windows 下自动生成调用 `bin\start-mcp.cmd` 的 `mcp_config.json`）。
- **macOS 签名与首次启动说明**：当前 macOS 构建使用 ad-hoc 签名（`identity: "-"`、`notarize: false`）。首次通过 `.dmg` 手动安装打开时可能需在「系统设置 → 隐私与安全性」点击 **仍要打开**；后续通过应用内更新下载 `.zip` 并由更新脚本替换后会自动清理 `com.apple.quarantine`。
- **Windows SmartScreen 与安装目录**：当前 Windows 构建暂未配置代码签名证书，首次运行 `.exe` 安装包时 Windows Defender SmartScreen 可能提示未知发布者，点击「更多信息 → 仍要运行」即可。安装包采用 `perMachine: true`（触发 UAC 提权）并配置了 `InstallDir "$PROGRAMFILES64\${APP_FILENAME}"`，默认安装到 `C:\Program Files\Antielement Design`，用户在浏览目录界面选择任意路径时会自动补全 `\Antielement Design` 子目录；应用内一键更新在重启后也会通过系统 UAC 提权执行静默覆盖安装。
- **本地联调更新源环境变量**：
  - `ANTIELEMENT_UPDATE_REPO`：覆盖默认 GitHub 仓库（默认 `milkmikVC/antielement-design`）。
  - `ANTIELEMENT_UPDATE_FEED_URL`：覆盖最新 Release JSON 接口地址（用于本地测试服务联调）。
