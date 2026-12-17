# 品牌化说明

本文记录 ApeMind Desktop 相对上游 dsh 做了哪些品牌改动、依据是什么、以及**不能**碰什么。
改动清单以 `overlay/OVERLAY.md` 为准（那份是机器可读的上游校验基准），本文解释**为什么**。

## 命名与商标合规

上游 `BRAND_GUIDELINES.md` 明确要求：

- ✅ **允许**在描述性文字里说明关系，例如 "built on DeepSeek Harness" / "compatible with DeepSeek Harness"。
- ✅ **推荐**用缩写 "DSH" 指代生态。
- ⛔ **避免**在**项目名**里直接使用 "DeepSeek Harness" 全称（它是 DeepSeek 的注册商标，
  擅自用于项目名可能构成商标侵权）。
- ⛔ **避免**使用官方品牌材料造成"官方背书/合作/授权"的误解。

**因此本项目命名为 `ApeMind Desktop`**，并在描述文字中声明 "built on DeepSeek Harness"。
这不是可选的风格问题，是上游商标要求 + 许可合规。

## 改动清单（当前）

| 文件 | 改什么 | 为什么 |
|---|---|---|
| `apps/desktop/electron-builder.config.mjs` | `productName` → `ApeMind Desktop`；`artifactName` → `apemind-desktop-${version}-...` | 产品名与安装包文件名。**`artifactName` 必须同步改**：它与 electron-updater 的 channel 元数据、上传校验耦合，只改 `productName` 会把更新链改断。 |
| `apps/desktop/src/locale.ts` | 5 个 key × en/zh = 10 处文案 | 窗口标题与更新弹窗等用户可见文案。这是**唯一**需要改文案的文件 —— renderer（`plugin-manager.js`）全部走 `api.locale()` 取 messages，HTML/JS 里 0 处品牌字面量。 |
| `apps/desktop/resources/`、`apps/desktop/installer/assets/` | 用 ApeMind 版本替换上游 `icon-macos.png` / `icon-windows.png` / `tray-windows.ico` 与安装器品牌图 | 上游 0.3.0 起自带鲸鱼图标并由 electron-builder 直接引用；不替换就会在 Dock、任务栏、安装器里显示 DeepSeek 图标。 |
| `apps/desktop/renderer/assets/welcome-brand.svg` | 欢迎窗口字标改为 ApeMind | 登录前的独立欢迎窗口，原为 “deepseek HARNESS” 字标。 |
| `packages/client/locale/src/client/index.ts` | 界面文案中的 “DeepSeek Harness” 统一显示为 “ApeMind Desktop” | 各插件字典里的产品名很多，在语言注册表出口统一处理，避免逐个字典漏改。 |
| `apps/desktop/src/main.ts` | 设置包内 CLI 路径与 Agent 的 `PATH` | 设置页和 Agent 使用同一二进制。 |
| `apps/desktop/scripts/package-target.ts`、`apps/desktop/scripts/apemind-cli-runtime.mjs` | 根据版本锁下载并校验 CLI，交给打包配置收录 | 防止产物缺少 CLI 或带入错误平台、错误版本的二进制。 |
| `apps/desktop/resources/apemind-cli.lock.json` | 固定 CLI 版本、源码提交、平台制品与摘要 | 构建不依赖本机偶然存在的 CLI。 |
| `apps/desktop/src/project-manager.ts` | 将 esbuild 加入运行时安装的 allowBuilds | 保证独立临时工作区可以安装原生依赖。 |
| `apps/desktop/src/apemind-update.ts`、`apps/desktop/src/main.ts`、`apps/desktop/src/update-coordinator.ts`、`apps/desktop/scripts/electron-builder-config.mjs` | 「检查更新」改查 ApeMind 服务端 `/api/v2/public/desktop-release`（先当前登录的服务端；它明确未发布时才查 `https://apemind.ai`，出错则报检查失败；可用 `APEMIND_DESKTOP_UPDATE_ORIGIN` 覆盖），按发布 tag（含 `+apemind.N`）比较，「下载更新」在浏览器打开本平台安装包；打包时 `APEMIND_DESKTOP_RELEASE_TAG` 写入 `apemindReleaseTag` | 上游更新器读 DeepSeek 下载源，ApeMind 安装包由服务端发布（APEMIND-1195）。 |

桌面核心运行时随应用一起打包，运行目录由上游的运行时内容标识协调；无需维护 seed 安装和同版本核心包替换补丁。免签名试用包放在 `unsigned-artifacts`，不产生自动更新元数据或正式发布收据。

ApeMind 登录插件及其界面位于 `overlay/add-files/`，通过上游插件与设置导航扩展点接入。
完整的补丁目标、新增文件及资源仍以 `overlay/OVERLAY.md` 为唯一清单。

## 明确**不**动的（已由上游 env 化）

| 项 | 走什么 |
|---|---|
| `appId` | `DSH_DESKTOP_APP_ID`（CI 变量） |
| macOS 签名身份 / Team ID | `DSH_DESKTOP_MACOS_SIGNING_IDENTITY` / `_TEAM_ID` |
| Apple 公证凭据 | `APPLE_API_KEY` 三件套 / Apple ID 三件套 / `APPLE_KEYCHAIN_PROFILE` |
| Windows 签名 | `DSH_DESKTOP_WINDOWS_*` 四项 |
| 上传/发布用的更新源 | `DSH_DESKTOP_AUTO_UPDATE_ENV` + `DOWNLOAD_*_ORIGIN`（客户端检查更新不再读它，见上表 APEMIND-1195） |

## 两个必须守住的边界

### 核 overlay 差异时的正确基准（易错，会得到假阴性）

要断言"overlay 只改了那几处"，必须对**纯净上游**比，**不能对 work tree 比**：

```bash
# HEAD 是锁定的上游 commit；显示全部补丁差异。
git -C work/dsh-desktop diff --stat
# 逐文件核对上游与已应用补丁的内容。
git -C work/dsh-desktop diff -- apps/desktop/electron-builder.config.mjs
```

原因：`sync-upstream.sh` 做的是 `checkout --detach <upstream_commit>`，
所以 work tree 的 HEAD **就是纯净上游**；`git diff`（work tree vs HEAD）恰好等于
上面那个正确基准。而直接 `diff` 两个文件路径会把"已应用 overlay 的副本"
当成上游，得出"没差异"的错误结论。

（仓内的 `verify-overlay.sh` / `sync-upstream.sh` 不受此影响：它们读 `git status`，不读 diff。）

1. **功能优先使用上游扩展点。** 打包、进程环境和运行目录更新等没有合适扩展点的行为，
   可以使用最小补丁，但必须在 `overlay/OVERLAY.md` 声明目标文件、原因与逻辑影响，
   并验证真实构建或运行路径。未登记的文件改动会使校验失败。
2. **图标缺失不阻塞开发。** `electron-builder` 无 `icon` 键时会 fallback 到 Electron 默认图标
   （已实测）。所以图标是**发版门槛**，不是开发门槛 —— 但**可分发正式包必须有正式图标**，
   不要用自造图标冒充品牌资产。

## 图标的处理状态

`overlay/apps/desktop/resources/` 与 `overlay/apps/desktop/installer/assets/` 提供 ApeMind 版本的
应用图标、托盘图标和安装器品牌图，按上游同路径替换；打包配置沿用上游引用。公共发行的签名、
公证和更新源要求见 [本机运行与打包指南](dev-runbook.md)。

## 服务端品牌配置

登录 ApeMind 后，侧栏品牌（mark + 名称）、空白首页的品牌 mark 和「设置 › ApeMind」标题跟随
已连接服务端的品牌配置，规则与 ApeMind Web 一致：

- 来源：服务端 `/settings.js` 的部署默认（Helm `frontend.*`），被管理员在 `/admin/branding`
  保存、经 `GET /api/v2/branding` 公开的值覆盖；两者都是公开数据，不带凭据读取。
- 名称：`title` 为空或为 ApeMind（含 ApeMind 版本名）时显示 ApeMind，否则显示该名称。
- 图形：有 `logo_short`（紧凑 Logo）时显示它；自定义名称但没有紧凑 Logo 时显示名称前两个字；
  否则显示 ApeMind 标。图片由 Host 下载并转成 data URI（同源路径或 HTTPS，≤512 KiB），
  渲染进程不直接访问服务端。
- 未登录或服务端不可达时显示 ApeMind 默认品牌；欢迎窗口出现在登录之前，固定使用 ApeMind 品牌。
