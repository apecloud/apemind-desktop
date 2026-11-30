# ApeMind Desktop — 本机运行与打包指南

使用锁定上游与 ApeMind overlay 构建 Desktop。开发模式与安装包使用相同的 ApeMind CLI。

## GitHub Release 签名配置

`desktop-release` 手动流水线对 macOS Apple Silicon 和 Intel 安装包启用 Developer ID
签名、Apple 公证和票据装订。Windows 继续生成未签名试用包。
macOS 凭据缺失时直接失败，不自动降级成未签名包。

在仓库 Actions Secrets 中配置：

| 名称 | 内容 |
|---|---|
| `MACOS_CERTIFICATE_P12` | 包含 Developer ID Application 证书及私钥的加密 `.p12` 文件，以 Base64 编码 |
| `MACOS_CERTIFICATE_PASSWORD` | `.p12` 导出密码 |
| `APPLE_APP_SPECIFIC_PASSWORD` | Apple 账号生成的 App 专用密码，用于公证 |

在仓库 Actions Variables 中配置 `APPLE_ID`、`APPLE_TEAM_ID` 和
`MACOS_SIGNING_IDENTITY`。签名身份应包含姓名和括号中的团队 ID，
省略 `Developer ID Application:` 前缀。

证书导入到每个 macOS runner 的临时钥匙串；构建结束后删除该钥匙串。
私钥、密码和钥匙串不能加入 Git、构建产物或发布收据。
打包复用上游对签名身份、完整性、公证票据和 Gatekeeper 的检查。

发布标签的基础版本必须与 `upstream.lock` 一致。同一应用版本再次构建时可使用
`v<上游版本>+apemind.<构建标识>` 区分发布，例如
`v0.1.6-alpha.1+apemind.<build-id>`；应用内部版本仍为 `0.1.6-alpha.1`。
分享时使用对应 Release 中的 `.dmg`，并按 Mac 芯片选择 `arm64` 或 `x64`。

## 本机开发

用途：**证明 dsh 桌面版能跑、能看见界面**，且不触碰签名门、不需要任何 Apple 凭据。
出可安装产物是另一条路（需 Apple Developer 凭据），见文末。

## 环境要求

| 项 | 要求 | 实测值 |
|---|---|---|
| OS | macOS（Linux 不是上游受支持的桌面发布目标） | darwin 23.5.0 arm64 |
| Node.js | 仓库 `engines`: `^22.19.0 \|\| >=24.0.0` | v24.15.0 |
| pnpm | **必须匹配仓库 `packageManager` 字段** = `11.7.0` | 11.7.0（corepack 激活） |
| GUI 会话 | 需要 Aqua 图形会话（要弹窗口） | Aqua |

> 用错 pnpm 版本会在 install 或 build 阶段失败，务必用 corepack 激活后再跑。

## 步骤

```bash
# 1. 在 apemind-desktop 仓库应用锁定上游与 overlay
./scripts/sync-upstream.sh
cd work/dsh-desktop

# 2. 激活仓库要求的 pnpm（关键，别用系统 pnpm）
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
corepack prepare pnpm@11.7.0 --activate
pnpm --version   # 应为 11.7.0

# 3. 装依赖
pnpm install --frozen-lockfile

# 4. 构建（dev:desktop 依赖已构建产物）
pnpm run build

# 5. 准备锁定 CLI，使用独立配置目录启动开发环境
export APEMIND_CLI_BIN="$(node --input-type=module -e "import { prepareApeMindCli } from './apps/desktop/scripts/apemind-cli-runtime.mjs'; console.log(await prepareApeMindCli())")"
export APEMIND_CONFIG_DIR="$PWD/apps/desktop/.desktop-build/development/apemind"
pnpm run dev:desktop
```

实测耗时：install **38.5s**、build 产出 **234 个 client artifact**、随后 Electron 窗口拉起。

Electron 二进制（`electron@44.0.0`）**首次调用时按需下载**，不是 install 阶段。

## 预期结果

- 弹出一个 Electron 窗口，窗口标题为 **`ApeMind Desktop`**。
- 渲染页走自定义协议 `dsh-app://app/index.html`（**不是** localhost 端口）。
- 后端 host 进程的 inspect 端口默认 **9230**；主进程 9229、渲染进程 9222。
- 日志会打印一行调试端口信息，形如
  `desktop development: inspectors main=9229, renderer=9222, host=9230`。

### 无害告警（可以忽略）

- `Electron Security Warning (Insecure Content-Security-Policy)` —— 上游标注**打包后自动消失**。
- `[WARN] Failed to create bin ... node_modules/.bin/dsh: ENOENT ... lib/bin.js`
  —— build 之前生成，dev 启动不受影响。

## 状态落点（不污染真实 home）

- Harness state 默认落在仓库内：
  `apps/desktop/.desktop-build/development/home`
  （含 `.credentials.yaml`、`storages/`；实测约 1.9M）
- `DSH_HOME` 控制 Harness 数据目录；`APEMIND_CONFIG_DIR` 独立控制 CLI 连接、凭据命名空间与刷新锁。
- 上述开发命令使用独立 CLI 配置目录。省略 `APEMIND_CONFIG_DIR` 时，CLI 使用当前系统用户的默认连接，与安装版共享登录态。

## 停止

在启动它的终端 Ctrl-C，或结束 Electron 进程。

## 为什么 dev 不需要签名凭据

`apps/desktop/scripts/dev.ts` 用 `require('electron')` 直接拉起**未打包**的壳，
**不 import** `scripts/desktop-release-environment.mjs`，
所以那三个签名/公证硬门槛（`resolveDesktopAppId` / `resolveMacOSSigningEnvironment` /
`resolveMacOSNotarizationEnvironment`）根本不参与。实测印证：全程零凭据提示。

## 本机测试包与正式安装包

> **`.app` 机位**：已构建的未签名 `.app` **只存在于构建它那台开发机上**，在该机可双击运行；
> **其他机器的 `/Applications` 里没有它**（`/Applications` 各机独立）。
> 需要其他机器使用时必须**单独分发**（体量数百 MB，建议对象存储 + URL）。

`pnpm run package:mac:arm64` 需要 Apple Developer 凭据：

- `DSH_DESKTOP_APP_ID`（reverse-DNS）
- `DSH_DESKTOP_MACOS_SIGNING_IDENTITY`（不带 `Developer ID Application:` 前缀）
- `DSH_DESKTOP_MACOS_TEAM_ID`（10 位）
- 一套完整公证凭据（App Store Connect API key / Apple ID / keychain profile 三选一）

当前上游先从 `apps/desktop/.env.macos` 读取并检查配置，再开始准备安装包。
`DSH_DESKTOP_APP_ID`、更新源、策略源和签名配置以该文件为准；同名 shell 环境变量不会补齐或覆盖它。
正式包按 `.env.macos.example` 配置签名、公证和发行服务；`--dir` 只选择输出目录，不能跳过签名要求。

本机功能验收使用 `DSH_DESKTOP_UNSIGNED=1`。在同步后的 `work/dsh-desktop` 中创建以下最小 `.env.macos`；若文件已存在，只编辑必要字段，不覆盖已有签名设置。该文件由上游 Git 忽略，不提交：

```dotenv
DSH_DESKTOP_APP_ID=com.apemind.desktop
DSH_DESKTOP_AUTO_UPDATE_ENV=test
DOWNLOAD_TEST_ORIGIN=https://apemind.ai
DOWNLOAD_TEST_RELEASE_ID=<替换为 openssl rand -hex 16 的输出，同批重试保留>
DSH_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN=https://apemind.ai
DSH_DESKTOP_MANDATORY_UPDATE_CONFIG='{"allowedAuthOrigins":["https://apemind.ai"]}'
```

先检查配置，再打包；执行目录仍为 `work/dsh-desktop`：

```bash
DSH_DESKTOP_UNSIGNED=1 \
pnpm --filter @deepseek-ai/dsh-desktop run package:mac:arm64:dir --check

DSH_DESKTOP_UNSIGNED=1 \
ELECTRON_MIRROR=https://registry.npmmirror.com/-/binary/electron/ \
pnpm --filter @deepseek-ai/dsh-desktop run package:mac:arm64:dir
```

该构建没有 Apple Developer 签名与公证；完成本机测试不等于已具备公共发行安装包。
这些地址让本机包使用 ApeMind 域名；配置校验和打包成功不证明更新 feed、强制更新策略或其认证已经接通。本机验收通过手工启动新构建进行升级，公共发行前还需独立验收这些服务。不要改为上游 DeepSeek 的生产更新源。

## CLI 制品与运行目录更新

`overlay/apps/desktop/resources/apemind-cli.lock.json` 固定 CLI 版本、源码提交与各平台制品的下载地址和 SHA-256。升级 CLI 时，使用已发布制品的真实元数据更新该文件，然后重新同步 overlay 与打包。

## 明文 HTTP 私有部署

自内置 CLI v0.7.59 起，Desktop 支持连接明文 HTTP 的私有部署（例如 `http://<局域网IP>`），遵循 CLI 的 opt-in 合同：

- 未批准时，CLI 以 `invalid_server` 拒绝远程明文地址；设置页把它转成「允许明文连接？」的显式确认，批准后写入本机批准清单（`$APEMIND_CONFIG_DIR` 或 `~/.config/apemind/plaintext-http.json`），并在每次 CLI 调用注入 `APEMIND_INSECURE_HTTP_HOSTS`。
- 本机 loopback（127.0.0.1/localhost）与 CLI 一致，不需要批准。
- 批准后登录期间 CLI 的 stderr `warning: insecure-http ` 前缀行与 stream-json `warning` 事件由宿主按警告处理，不影响退出码判断。
- 连接期间（已登录且当前服务是远程明文 HTTP）：主界面侧栏底部「设置」上方常驻「⚠ 明文连接 · 主机」小标识，点击直达「设置 › ApeMind」；设置页同时显示警示条和连接卡片上的「明文连接」badge。退出或改连 HTTPS / loopback 后标识消失。
- 醒目风险提醒每个服务地址、每个应用会话只弹一次：点「我已了解风险」后由 Host 进程在内存中记下该地址，关闭再打开设置或重载窗口都不再弹；重启应用（新会话）会再弹一次。不做永久静默。
- 该批准清单只影响 Desktop 对 CLI 的调用；Agent 直接使用 CLI 时遵循 CLI 自己的环境变量合同。

打包入口在构建插件前下载对应平台的 CLI，校验缓存与下载内容，并把二进制和发布清单写入安装包的 `apemind/bin` 与 `apemind/release.json`。缺失、平台不匹配或摘要不符会使打包失败。`APEMIND_CLI_BINARY` 可指定已有的制品文件，但仍必须匹配版本锁；开发运行使用的 `APEMIND_CLI_BIN` 不作为打包输入。

启动安装包后，设置页与 Agent 的 `PATH` 都使用包内 CLI。验收时核对包内 `apemind --version` 与 `apemind/release.json`，再从真实 Agent 会话执行命令。

同一上游版本的核心包内容变化也会触发运行目录更新，保留用户插件并支持失败回滚。该判断针对已校验的核心包内容清单；修改构建目录后仍需重新打包、退出旧应用并启动新产物。

## 打包需要外网 —— 国内网络必须配 Electron 镜像（硬阻塞，非偶发）

`package:desktop:*` 全程需要外网，至少三处下载：

1. `prepare:runtime` 下载 **Node 24.17.0**（官方源可达即可）；
2. `prepare:seed` 从 npm 拉依赖；
3. **electron-builder 打包阶段下载 Electron 二进制**（`@electron/get`），
   默认去 **`github.com`**（`electron/electron` releases）。

⚠️ 在 `github.com` 不可达的环境（如部分国内网络），第 3 步会**挂在 0 字节**：
进程不报错、不退出，卡在

```
/tmp/electron-download-XXXX/electron-v<ver>-<os>-<arch>.zip   （大小 0）
```

**解法**：设 `ELECTRON_MIRROR` 指到可达镜像，例如：

```bash
export ELECTRON_MIRROR="https://registry.npmmirror.com/-/binary/electron/"
```

设好后 electron 会 100% 下载、打包通过。**CI 与本地打包都应设置**这条，
否则国内网络下打包会随机卡死（看起来像"构建慢"，实际是网络挂起）。

诊断提示：`lsof -nP -p <electron-builder-pid> | grep TCP` 若看到指向 `github.com` 的
`ESTABLISHED` 且 `%CPU` 为 0，即为本例。
