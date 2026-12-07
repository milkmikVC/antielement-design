# 发布与部署指南（Release & Deployment）

> Status: Current
> Last reviewed: 2026-12-07
> Applies to: macOS build, packaging, GitHub Release publishing, and in-app update artifact requirements.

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
| `*.dmg` | 首次安装（用户拖拽 `Antielement Design.app` 到 `Applications`） | **必须** |
| `*.zip` | 应用内更新器（Plan A2 自动下载、校验并替换 `.app`） | **必须** |
| `checksums.sha256` | 由 `scripts/generate-checksums.mjs` 生成的 `.dmg` / `.zip` SHA-256 校验清单 | **必须** |

## 3. 上传 GitHub Release（确保应用内更新生效）

发布新版本 Tag（例如 `v0.1.2`）并创建 GitHub Release 时，**请务必将上述三类产物一并上传**：

- `apps/desktop/release/*.dmg`
- `apps/desktop/release/*.zip`
- `apps/desktop/release/checksums.sha256`

> [!IMPORTANT]
> 应用内更新器会强制校验 `.zip` 的 SHA-256（优先读取 Release asset `digest`，其次解析 `checksums.sha256`）。如果缺失 `.zip` 或找不到匹配的 SHA-256 校验值，客户端会自动安全降级为提示用户前往 GitHub 手动下载，而不会执行自动替换。

## 4. 升级后的自动联动与本地调试

- **AGY 插件自动同步**：用户通过应用内更新重启进入新版本后，若本机已安装 `~/.gemini/config/plugins/antielement-design` 且非开发期软链接，桌面端会在启动时比对 `plugin.json` 版本号并在落后时自动静默覆盖同步。
- **签名与首次启动说明**：当前 macOS 构建使用 ad-hoc 签名（`identity: "-"`、`notarize: false`）。首次通过 `.dmg` 手动安装打开时可能需在「系统设置 → 隐私与安全性」点击 **仍要打开**；后续通过应用内更新下载 `.zip` 并由更新脚本替换后会自动清理 `com.apple.quarantine`。
- **本地联调更新源环境变量**：
  - `ANTIELEMENT_UPDATE_REPO`：覆盖默认 GitHub 仓库（默认 `milkmikVC/antielement-design`）。
  - `ANTIELEMENT_UPDATE_FEED_URL`：覆盖最新 Release JSON 接口地址（用于本地测试服务联调）。
