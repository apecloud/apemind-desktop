# ApeMind Desktop — overlay 说明
#
# 本目录是**品牌 overlay**：在 checkout 上游 dsh 的锁定 commit 之后，
# 按顺序把 `patches/*.patch` 用 `git apply` 打到上游工作树上，再按上游脚本构建。
#
# 设计原则（不可协商）：
#   1. **overlay 里绝不出现上游文件副本** —— 只有 diff 补丁。任何"整文件覆盖"
#      都会让副本在上游升版时静默落后（构建照过、逻辑已旧），这是最难发现的 bug。
#   2. 补丁 **apply 失败即结构性报错**（上下文不匹配 → exit 1），
#      不存在"靠人记得核对"的软校验。这条是防止 overlay 悄悄退化成 fork 的关键。
#   3. 文件数量有意保持极少；新增一项必须在本文件登记理由。
#
# 变更清单（与 docs/branding.md 一致，改这里必须同步改那边）：

patches:
  - file: patches/29-apemind-server-update.patch
    targets:
      - target: apps/desktop/src/main.ts
      - target: apps/desktop/src/update-coordinator.ts
      - target: apps/desktop/src/locale.ts
      - target: apps/desktop/scripts/electron-builder-config.mjs
      - target: apps/desktop/tests/main-startup.spec.ts
    reason: >
      「检查更新」必须查 ApeMind 服务端发布的下载地址（APEMIND-1195）。上游更新器读 DeepSeek 下载源
      （download.deepseek.com）上的 electron-updater feed；ApeMind 安装包由服务端
      `GET /api/v2/public/desktop-release` 按平台发布。本补丁把上游更新协调器的 updater 换成
      add-files 里的 ApeMindReleaseUpdater（先查当前登录的服务端，它明确未发布时才查 https://apemind.ai，出错则报检查失败；开发态需配置 APEMIND_DESKTOP_UPDATE_ORIGIN 才检查），
      新增 isNewer 参数按发布 tag（含 +apemind.N 构建号，semver 会忽略它）排序；「下载更新」改为在浏览器中
      打开本平台安装包地址，由用户运行安装包完成更新，因此不再进入上游的就地安装流程；
      更新说明文案同步改为浏览器下载；打包时把发布 tag 写入 package.json 的 apemindReleaseTag。
      main-startup 测试中断言就地下载/安装的用例改为断言浏览器打开安装包地址。
    upstream_logic_changed: true
  - file: patches/24-settings-open-section.patch
    targets:
      - target: packages/client/ui-settings/src/client/contract/slots.ts
      - target: packages/client/ui-settings-general/src/client/index.ts
    reason: >
      明文 HTTP 连接要在主界面常驻提示（APEMIND-570/638）：侧栏底部的「明文连接」标识点击后需直达
      「设置 › ApeMind」。上游设置壳只把 openSettings 交给自己的 launcher/notice 席位，没有对外的打开分区入口；
      本补丁仅新增一个 cordis 事件 `settings/open-section`（类型声明在设置契约里），由设置壳调用既有的
      openSection 动作，不改变任何上游已有行为。
    upstream_logic_changed: false
  - file: patches/23-desktop-release-speed.patch
    targets:
      - target: apps/desktop/scripts/package-target.ts
    reason: >
      发布打包矩阵同时运行 macOS arm64、macOS Intel 与 Windows x64。允许通过显式环境变量
      DSH_DESKTOP_BUILD_SCOPE=artifacts 跳过各平台重复的 test/script aggregate typecheck（改由并行
      Linux 作业统一校验并门禁发布），artifacts 作用域内仍显式传入 --stage-dsh-docs（上游 0.2.3-alpha.4
      起 docs staging 仅在完整构建默认开启，release:pack 会校验 apps/cli/docs），并通过
      DSH_DESKTOP_PARALLEL_PREPARE=1 在 macOS 上与 Windows 一样并行执行本地包打包与运行时准备；
      未设置环境变量时保持上游默认行为与全部单测兼容。
    upstream_logic_changed: true
  - file: patches/22-branded-cli-launcher.patch
    targets:
      - target: apps/desktop/cli/dsh
      - target: apps/desktop/cli/dsh.cmd
      - target: apps/desktop/tests/cli-launcher.spec.ts
    reason: 品牌化后原生应用名称是 ApeMind Desktop；随包 dsh 启动器和回归 fixture 必须使用同一个名称，否则安装包中的 CLI 入口无法启动。
  - file: patches/21-packaged-runtime-test-fixture.patch
    targets:
      - target: apps/desktop/tests/packaged-runtime-verification.spec.ts
    reason: 打包运行时单元测试只验证版本传递，使用确定的 CLI 资源映射 fixture，避免在本机测试 Windows 目标时下载或伪造跨平台二进制。
  - file: patches/20-brand-about-panel.patch
    targets:
      - target: apps/desktop/src/main.ts
    reason: 原生 About 面板的 applicationName 也属于用户可见品牌，必须与菜单文案和应用名保持一致。
  - file: patches/19-pi-ai-export-test.patch
    targets:
      - target: packages/llm/llm-pi-ai/tests/adapter.spec.ts
    reason: 登录插件复用上游模型 profile 解析器的公开导出（15 号补丁）；同步调整上游“包根不导出辅助函数”的测试断言，避免把必要的导出当成回归。
    upstream_logic_changed: false
  - file: patches/18-brand-test-expectations.patch
    targets:
      - target: apps/desktop/tests/main-startup.spec.ts
      - target: apps/desktop/tests/expected/about-panel.json
      - target: apps/desktop/tests/expected/application-menu-en-US.json
      - target: apps/desktop/tests/expected/application-menu-zh-CN.json
    reason: 品牌化会改变原生 About、菜单和 Windows 弹窗中的产品名；测试快照必须验证 ApeMind Desktop，避免旧品牌断言掩盖真实行为。
  - file: patches/15-pi-ai-profile-resolver.patch
    targets:
      - target: packages/llm/llm-pi-ai/src/index.ts
    reason: >
      导出已存在的 profile 解析器 resolveProfiles，让 ApeMind 插件用上游原生 PiAiAdapter 注册
      ApeMind 模型路由（APEMIND-1194）。插件自己持有 profile 与 CLI 临时凭据，不写入用户 llm-pi-ai 设置，
      也不经过共享凭据存储；上游 piAiProviders.register 只能通过 apiKeyEnv 引用凭据，不适合只存在于 Host 内存的临时凭据。
    upstream_logic_changed: false
  - file: patches/11-apemind-macos-artifact-name.patch
    targets:
      - target: apps/desktop/scripts/package-macos.ts
    reason: >
      上游 macOS 公证编排生成 DeepSeek Harness 文件名，而发布页需要 ApeMind Desktop
      资产名。补丁保留上游中间产物名用于构建，验证通过后再统一重命名并提升到发布目录，
      避免把内部 staging 名称误当作最终资产名。
    upstream_logic_changed: true
  - file: patches/14-native-runtime-smoke.patch
    targets:
      - target: apps/desktop/tests/fixtures/runtime-payload-smoke.mjs
    reason: 运行时自检应验证会话存储实际使用的原生文件锁，包括互斥与释放后重获；fs-ext 已不在上游生产依赖图中。
    upstream_logic_changed: false
  - file: patches/17-windows-office-smoke.patch
    targets:
      - target: apps/desktop/scripts/smoke-runtime.ts
    reason: >
      Windows Hosted runner 上 bundled LibreOffice Kit 的 XLSX fixture 在打包 smoke 中会返回空文档引用，
      阻断与前端改动无关的发布产物。发布 workflow 只在 Windows 设置显式开关，保留 Host、前端和插件路由
      smoke；Office 转换覆盖继续在 macOS runner 执行。
    upstream_logic_changed: true
  - file: patches/10-apemind-cli-runtime.patch
    targets:
      - target: apps/desktop/src/main.ts
      - target: apps/desktop/scripts/electron-builder-config.mjs
      - target: apps/desktop/electron-builder.config.d.mts
      - target: apps/desktop/scripts/package-target.ts
      - target: apps/desktop/tests/macos-signature.spec.ts
      - target: apps/desktop/tests/main-startup.spec.ts
    reason: Desktop 与 Agent 使用同一份随包 apemind CLI；打包前下载锁定版本并校验摘要，缺失或错误的二进制不能进入产物。
    upstream_logic_changed: true
  # ── 05-brand-mark.patch：对话中间 hero 的回退图形（用户可见）──────
  - file: patches/05-brand-mark.patch
    kind: brand-occupant
    targets:
      - target: packages/client/ui-conversation/src/client/skeleton/EmptyHero.tsx
    upstream_logic_changed: true
    reason: >
      对话中间 hero 的回退图形是上游鲸鱼（用户可见）。换成 ApeMind 方标
      （内联 data-URI：**web 客户端 bundle 读不到 apps/desktop/resources/**，
      那是桌面壳的资源）。正常运行时 hero 品牌位由 ApeMind 登录插件占位
      （跟随服务端品牌配置），这里只是插件就绪前的回退。
    guardrail: >
      只改 hero 的回退图形；静态图替换后，随之失效的 HeroFish / swim 路径 /
      hovering 状态一并删除（否则 TS 报 unused）。
    note: 副作用：hero 原有的 hover 游泳动画随静态图消失（owner 未要求保留）。

  # ── 06-authorization-roster.patch：挂上 authorization 缝 ──────────────
  - file: patches/06-authorization-roster.patch
    kind: seam-mount
    targets:
      - target: packages/bundle/base/cordis.patch.yml
      - target: packages/bundle/base/package.json
      - target: tsconfig.host.json
    upstream_logic_changed: false   # 只新增一个 roster 条目，不改任何现有行
    reason: >
      注册 ApeMind Host 插件及其 workspace 包依赖，提供账户连接与凭据操作。
    note: 登录包同时提供 OAuth 2.0 Authorization Code + PKCE、设备码兼容路径和高级 API Key 入口；不会在后台创建隐藏 API Key，也不把浏览器 Cookie 带回桌面端。

  # ── 07-apemind-login-wiring.patch：把登录控制器/UI 接到两端 ─────────────
  #    06 挂了 authorization 缝（host roster）。本补丁把**同一个命名空间**
  #    暴露给浏览器（api/remotes 挂 remote contribution），并把前端设置分区
  #    注册进 web-app roster。缺任一条，UI 就会卡在
  #    `pending (waiting for service: remote.apemindAuth)`。
  - file: patches/07-apemind-login-wiring.patch
    kind: login-wiring
    targets:
      - target: packages/api/remotes/package.json
      - target: packages/api/remotes/src/client/index.ts
      - target: packages/bundle/web-app/cordis.patch.yml
      - target: packages/bundle/web-app/package.json
      - target: packages/experimental/liveshare/src/endpoint-classification.ts
      - target: tsconfig.client.json
    upstream_logic_changed: false   # 只新增依赖、roster 行、挂载项与 tsconfig 引用
    reason: >
      host 侧 typert 已自动生成 `ctx.remote.apemindAuth`，但浏览器侧要显式
      `$mount` 该 remote contribution（`api/remotes/src/client/index.ts` 的清单），
      否则前端拿不到 `remote.apemindAuth`；同理 web-app roster 要注册设置分区。
      上游 liveshare 对全部 RemoteEndpoint 做穷举分级，apemindAuth/* 为账号会话
      操作一律 `owner-only`（与 account/* 同级，分享页永不可见；含读取已连接服务端
      品牌的 apemindAuth/branding 与聊天记录同步 apemindAuth/chatSync*），
      tsconfig.client 要引用新前端包。三条缺一即白屏/卡 pending。
    note: 全部是"新增行"，未修改任何上游既有行。

  # ── 08-seed-build-policy.patch：保证干净环境可生成桌面运行时 ─────────────
  - file: patches/08-seed-build-policy.patch
    kind: build-policy
    targets:
      - target: apps/desktop/src/project-manager.ts
    upstream_logic_changed: true
    reason: >
      桌面运行时 会在独立临时 workspace 执行 pnpm install。pnpm 11 默认拒绝
      esbuild 的原生安装脚本；若只在上游根 workspace 允许，干净打包仍会失败。
      将 esbuild 明确加入运行时的 allowBuilds，确保从零构建与本地增量构建一致。
    guardrail: 默认只允许 esbuild 这个已审核的原生构建脚本，不放宽其他依赖。

  # ── 04-title.patch：窗口/标签页标题 ────────────────────────────────
  - file: patches/04-title.patch
    kind: branding
    targets:
      - target: scripts/client-build-environment.ts
    upstream_logic_changed: false   # 只改一个品牌常量值
    reason: >
      窗口/标签页标题来自 DSH_CLIENT_TITLE（apps/web/vite.config.ts:21 读取），
      **用户可见**。按 owner 口径"用户不可见的可以不改"，此处要改。
    note: 由 @乔布斯 提供并在纯净上游实测 apply 通过（一行改动）。

  # ── 03-brand-occupant.patch：停用上游官方品牌 occupant ─────────────────
  - file: patches/03-brand-occupant.patch
    kind: brand-occupant
    targets:
      - target: packages/client/ui-brand-official/src/client/index.ts
    upstream_logic_changed: true
    reason: >
      上游 ui-brand-official 在 official profile 下把 DeepSeek 鲸鱼与字标注册进侧栏品牌位，
      并给空白首页注册 conversation.hero.frame（PixelWhale）。ApeMind Desktop 的品牌位
      （侧栏 mark / name、首页 hero mark）由 ApeMind 登录插件统一占位，跟随已连接服务端的
      品牌配置（APEMIND-1187）；single 槽位不能有两个占位者，所以官方插件不再注册任何 occupant。
    guardrail: >
      只把 index.ts 的 apply 改为空实现（保留 inject 声明与插件加载顺序）；
      Brand.tsx / PixelWhale 等上游文件不改，仅不再被注册。

  # ── 01-branding.patch：品牌（不涉及上游逻辑改动）────────────────────
  - file: patches/01-branding.patch
    kind: branding
    # 本补丁会改动的上游路径（授权清单的**单一事实源**，脚本从这里读）
    targets:
      - target: apps/desktop/scripts/electron-builder-config.mjs
      - target: apps/desktop/src/locale.ts
    touches:
      - "apps/desktop/scripts/electron-builder-config.mjs：productName"
      - "apps/desktop/src/locale.ts：品牌文案 key × en/zh"
    upstream_logic_changed: false
    note: >
      上游 0.2.1-alpha.2 把 electron-builder.config.mjs 重构为薄入口，
      配置工厂移到 scripts/electron-builder-config.mjs，productName 随之落在此补丁。
      artifactName 保留上游中间名（package-macos.ts 在验收后统一改成 apemind-desktop-*，
      见 11-apemind-macos-artifact-name.patch）。
      locale.ts 是**唯一**需要改文案的文件：renderer（plugin-manager.js）全部走
      api.locale() 取 messages，HTML/JS 里 0 处品牌字面量，故不用碰 renderer。

  # ── 02-desktop-unsigned.patch：未签名本机构建开关 ────────────────────
  #     ⚠️ 这是**唯一**碰上游逻辑的补丁，登记理由如下。
  - file: patches/02-desktop-unsigned.patch
    kind: build-switch
    targets:
      - target: apps/desktop/scripts/package-target.ts
      - target: apps/desktop/tests/package-target-stages.spec.ts
    upstream_logic_changed: true
    reason: >
      上游 0.2.1-alpha.2 已自带 --unsigned（Windows+macOS）：跳过证书签名、公证和
      发布收据，产物走 unsigned-artifacts。本补丁只保留两点 overlay 差异：
      发布 workflow 用 DSH_DESKTOP_UNSIGNED=1 环境变量（而非 --unsigned 脚本变体）
      驱动 Windows 免签名构建，因此 unsigned 参数默认读取该环境变量；
      package-target-stages 测试需 mock overlay 新增的 apemind-cli-runtime。
      正式签名路径保持上游行为。
    guardrail: 默认关闭；未签名包仅供内部试用，不视为签名、公证完成的正式分发包。

# ── 12-release-cross-platform.patch：发布脚本跨平台归档 ───────────────
- file: patches/12-release-cross-platform.patch
  kind: release-tooling
  targets:
    - target: scripts/release/process.ts
    - target: scripts/release/tarball.ts
    - target: apps/desktop/scripts/prepare-package-set.ts
  touches:
    - "scripts/release/process.ts：Windows 明确使用原生 tar.exe，避免 POSIX tar 将盘符路径解析成远端归档"
    - "scripts/release/tarball.ts：统一使用平台归档工具读取 npm tarball"
    - "apps/desktop/scripts/prepare-package-set.ts：读取桌面包清单时使用同一平台归档工具"
  upstream_logic_changed: true
  reason: >
    Windows 发布 runner 的 PATH 中可能优先出现 Git Bash tar；它无法正确处理
    D:\ 路径，导致打包在 tarball 校验阶段失败。显式选择系统 tar.exe 后，Windows
    与 macOS/Linux 使用各自可工作的归档实现。


# ── 25-windows-msvc-coroutine.patch：Windows 新版 MSVC 工具链兼容 ─────
- file: patches/25-windows-msvc-coroutine.patch
  kind: build-switch
  targets:
    - target: packages/computer-use/app-cast/native/build.mjs
  upstream_logic_changed: true
  reason: >
    windows-latest runner 的 MSVC 18（14.52+）把 <experimental/coroutine> 的弃用
    从警告升级为 static_assert 硬错误（STL1011），上游 app-cast helper 的 cl 编译
    因此在 0.3.0-rc.1 发布打包时失败。按 MSVC 错误文本指引补
    /D_SILENCE_EXPERIMENTAL_COROUTINE_DEPRECATION_WARNINGS 抑制，属纯编译兼容开关，
    不改变产物行为；待上游迁移到 C++20 <coroutine> 后此补丁可随上下文失效被移除。
    上游 0.3.0-rc.4 把 app-cast 从 packages/experimental 迁到 packages/computer-use，
    补丁随路径迁移，内容不变。

# ── 26-welcome-brand.patch：欢迎窗口品牌字标与文案 ─────────────────────
- file: patches/26-welcome-brand.patch
  kind: branding
  targets:
    - target: apps/desktop/renderer/assets/welcome-brand.svg
    - target: apps/desktop/src/locale.ts
  upstream_logic_changed: false
  reason: >
    上游 0.3.0 新增的独立欢迎窗口（WelcomePage）顶部加载 welcome-brand.svg，内容是
    “deepseek HARNESS” 字标（APEMIND-1187 截图）。替换为 ApeMind 标 + Montserrat Medium
    轮廓化的 “ApeMind” 字样，保留上游的 472×40 画布与浅/深色 prefers-color-scheme 配色。
    欢迎窗口在登录 ApeMind 之前出现，此时没有可读取品牌的服务端，因此用 ApeMind 默认品牌。
    locale.ts 只把 welcomeKeyDescription 中残留的 “Harness” 产品名换成 ApeMind Desktop。

# ── 27-native-brand-copy.patch：安装器与系统权限文案 ───────────────────
- file: patches/27-native-brand-copy.patch
  kind: branding
  targets:
    - target: apps/desktop/scripts/electron-builder-config.mjs
    - target: apps/desktop/installer/locales/de_DE.json
    - target: apps/desktop/installer/locales/en_US.json
    - target: apps/desktop/installer/locales/es_ES.json
    - target: apps/desktop/installer/locales/fr_FR.json
    - target: apps/desktop/installer/locales/ja_JP.json
    - target: apps/desktop/installer/locales/pt_BR.json
    - target: apps/desktop/installer/locales/ru_RU.json
    - target: apps/desktop/installer/locales/zh_CN.json
  upstream_logic_changed: false
  reason: >
    macOS 麦克风授权弹窗（NSMicrophoneUsageDescription）、dsh:// 协议显示名和 Windows
    安装器/卸载器提示里写死了 DeepSeek Harness，全部是用户可见文案，统一改为 ApeMind Desktop。

# ── 28-client-product-name.patch：界面文案中的产品名 ───────────────────
- file: patches/28-client-product-name.patch
  kind: branding
  targets:
    - target: packages/client/locale/src/client/index.ts
  upstream_logic_changed: true
  reason: >
    上游各客户端插件的语言字典（远程连接、Office 预览、首次引导、插件管理、设置等）
    有大量 “DeepSeek Harness” 产品名。逐个字典打补丁会随上游新增文案不断漏改；改为在
    语言注册表的 translate / resolveText 出口统一把 “DeepSeek Harness” 显示为
    “ApeMind Desktop”，覆盖现有和未来的字典与插件包描述。
  guardrail: 只替换完整短语 “DeepSeek Harness”；dsh 命令名、DeepSeek 模型名等其他文本不变。

# ── 16-macos-unsigned-smoke.patch：品牌 macOS unsigned 包的本地 smoke ─────
- file: patches/16-macos-unsigned-smoke.patch
  kind: build-switch
  targets:
    - target: apps/desktop/scripts/desktop-build-paths.mjs
  upstream_logic_changed: true
  reason: >
    上游 0.3.0-rc.1 把打包产物路径集中到 desktop-build-paths.mjs 的
    unpackedDesktopPaths（macOS 硬编码 DeepSeek Harness.app / DeepSeek Harness，
    Windows 硬编码 DeepSeek Harness.exe）；品牌化后产物是 ApeMind Desktop.app /
    ApeMind Desktop.exe，原路径无法验收。补丁只改这两个品牌名称，
    Linux 目标沿用上游 deepseek-harness 可执行名（我们不在 Desktop 发布 Linux 包）。

# ── 非补丁类资源（新增文件，非上游逻辑）──────────────────────────────
# 注意：即使是资源也**逐文件**列出（不用目录），与脚本 ALLOWED 一致。
# ── add-files：我们自己的源码包（新增文件，非改动上游）──────────────────
# 与 patches/ 的分界：patches 改上游已有文件；add-files 只放**我们新增**的文件。
# 每个文件都必须在此登记（未登记则不拷且报错，见 scripts/sync-upstream.sh 3c 段）。
#
# ⚠️ 同步上游时的固定动作：add-files 里的 workspace 包 version 必须改成与上游
#    一致——上游 release 的 DshFamily.verifyVersions 要求全部成员同版本，
#    version 落后会在打包阶段直接失败（已在 alpha.2 同步时实际遇到）。
#
# 当前用途：ApeMind 账户连接插件。登录态使用短期 Access Token + 可轮换 Refresh Token；设置页展示登录状态、ApeMind 模型可用状态并提供 ApeMind Web 快捷入口；除「同步聊天记录到知识库」的知识库选择（APEMIND-1210）外，不读取或展示工作空间和知识库。Host 为当前 CLI 账户注册 ApeMind 模型路由（APEMIND-1194）：已选当前工作空间时只提供该空间，否则每个可用工作空间一组。Agent 的数据操作由随桌面提供的 `apemind` CLI 独立完成。线上新账户默认没有个人空间，个人空间存在性由 CLI 与服务端合同决定，插件不能根据用户 ID 合成 `personal:<user_id>`。
# ── 派生文件：sync 时由脚本重新生成，不是我们手写的补丁 ────────────────
# pnpm-lock.yaml 需随 add-files 的 workspace 包一起变化；
# 我们存的是"派生规则"而不是 lock 内容本身（见 sync-upstream.sh 5 段）。
derived:
  - target: pnpm-lock.yaml

add-files:
  - target: apps/desktop/scripts/apemind-cli-runtime.mjs
  - target: apps/desktop/scripts/apemind-cli-runtime.d.mts
  # 从 ApeMind 服务端读取桌面端发布信息并给出本平台安装包地址（APEMIND-1195，见 29 号补丁）。
  - target: apps/desktop/src/apemind-update.ts
  - target: .agents/notes/implemented/ui/2026-09-14-apemind-login-ui.md
  # ApeMind 账户连接，凭据记录使用 apemind/connections。
  # 作为 workspace 包分发，因此 pnpm-lock.yaml 需在 sync 时**派生**（见 sync-upstream.sh 5 段）。
  - target: packages/credentials/apemind-login/package.json
  - target: packages/credentials/apemind-login/tsconfig.json
  - target: packages/credentials/apemind-login/src/index.ts
  - target: packages/credentials/apemind-login/src/controller.ts
  - target: packages/credentials/apemind-login/src/cli-process.ts
  # Host 读取已连接服务端的公开品牌（无凭据、只读、图片转 data URI），供 apemindAuth/branding。
  - target: packages/credentials/apemind-login/src/branding.ts
  # Desktop 启动与 Agent 相同的 apemind CLI；不在插件内复制认证或业务 API。
  # 设置页提供登录状态、模型可用状态、凭据恢复、退出/重连和 ApeMind Web 快捷入口，
  # 不复制知识库或 workspace 浏览能力。
  # 明文 HTTP 批准清单与 CLI 白名单传递：Desktop 自己的明文 opt-in 存储（非敏感），
  # 随每次 CLI 调用注入 APEMIND_INSECURE_HTTP_HOSTS；不回改 CLI 配置。
  - target: packages/credentials/apemind-login/src/plaintext.ts
  - target: packages/credentials/apemind-login/src/types.ts
  # ApeMind 模型桥接（APEMIND-1194）：Host 为当前 CLI 账户启动隐藏命令
  # `apemind model serve --account ID --workspace ID --format stream-json`（仅监听 127.0.0.1 的临时
  # OpenAI 兼容入口），用 15 号补丁导出的 resolveProfiles + 上游 PiAiAdapter 注册 `apemind-<账户>-<空间>` 路由。
  # CLI 已选当前工作空间时只提供该空间；未选时（多组织账户登录后的常见状态，Desktop 无空间选择器）
  # 每个可用工作空间各一组、各一个桥接进程。临时凭据只留在 Host 内存，不经 Typert 返回、不落盘；
  # 退出、切换账户或工作空间时撤销或重建路由。
  # Desktop 登录额外申请 model.invoke（CLI 默认授权不含）；旧登录缺此授权时设置页提示重新授权。
  - target: packages/credentials/apemind-login/src/model-bridge.ts
  - target: packages/credentials/apemind-login/src/models.ts
  # 聊天记录同步到知识库（APEMIND-1210）：Host 只调用随包 CLI——`apemind setup apemind-desktop --kb`
  # 保存 push 任务、`kb push-task run` 上传、`kb push-task schedule install|uninstall` 安装系统定时任务
  # （Desktop 关闭时也同步）。Desktop 运行时监听 Session 的 turn/end，防抖几分钟后同步，并按用户选择的
  # 间隔定时同步；同一时间最多一次运行，CLI 运行锁返回 conflict 视为"正在同步"。失败不打断对话，只显示在
  # 设置页。CLI 没有 `setup list`（v0.7.62 及更早）时整个区域隐藏。同步间隔存于 CLI 配置目录的
  # desktop-chat-sync.json（非敏感）。
  - target: packages/credentials/apemind-login/src/chat-sync.ts
  # ApeMind 设置分区，通过 remote.apemindAuth 操作 Host。
  - target: packages/client/ui-apemind-login/package.json
  - target: packages/client/ui-apemind-login/tsconfig.json
  - target: packages/client/ui-apemind-login/tsdown.config.ts
  - target: packages/client/ui-apemind-login/src/css.d.ts
  - target: packages/client/ui-apemind-login/src/index.ts
  - target: packages/client/ui-apemind-login/src/client/index.tsx
  # 明文 HTTP 连接的主界面常驻标识：注册到侧栏底部 sidebar.footer.action，点击经 24 号补丁的
  # settings/open-section 事件直达「设置 › ApeMind」。
  - target: packages/client/ui-apemind-login/src/client/plaintext-status.tsx
  - target: packages/client/ui-apemind-login/src/client/brand-mark.ts
  - target: packages/client/ui-apemind-login/src/client/locales.ts
  # 设置 › ApeMind 的「同步聊天记录到知识库」区域（APEMIND-1210），仅登录且 CLI 支持时显示。
  - target: packages/client/ui-apemind-login/src/client/chat-sync.tsx
  # 服务端品牌：侧栏 mark / name 与首页 hero mark 跟随已连接服务端的 /admin/branding
  #（settings.js 部署默认 + /api/v2/branding 保存值），未登录或服务端未定制时显示 ApeMind。
  - target: packages/client/ui-apemind-login/src/client/branding.tsx
  - target: packages/client/ui-apemind-login/src/client/style.css
  - target: packages/client/ui-apemind-login/tests/login.spec.tsx
  # 真实组件覆盖账号选择、凭据读取失败恢复、重新登录、Web 快捷入口和内置 CLI 状态展示。

resources:
  - source: apps/desktop/resources/apemind-cli.lock.json
    target: apps/desktop/resources/apemind-cli.lock.json
    kind: release-lock
    note: 内置 CLI v0.7.69（de2190183aaf953ccc04688bdbcb42a427eba72b）；三个平台的 SHA-256 与公开发布产物实测一致。此版本起 CLI 支持私有部署明文 HTTP 白名单 opt-in（APEMIND-570），Desktop 侧批准清单位于 packages/credentials/apemind-login/src/plaintext.ts。
    upstream_logic_changed: false

  - source: apps/desktop/resources/README.md
    target: apps/desktop/resources/README.md
    kind: add-files
    touches:
      - "ApeMind 品牌资源说明"
    upstream_logic_changed: false
    status: PROVIDED

  # 应用图标：上游 0.3.0 起 electron-builder 用 icon-macos.png（macOS / Dock）与
  # icon-windows.png（Windows 程序、安装器、About 面板），托盘用 tray-windows.ico。
  # 这些是上游同路径文件的 ApeMind 版本：沿用上游圆角底板、渐变与阴影，只把鲸鱼换成
  # ApeMind 矢量标（APEMIND-1187；此前的 icon.icns / icon.ico 已不再被打包配置引用）。
  - source: apps/desktop/resources/icon-macos.png
    target: apps/desktop/resources/icon-macos.png
    kind: brand-asset
    upstream_logic_changed: false
  - source: apps/desktop/resources/icon-macos.svg
    target: apps/desktop/resources/icon-macos.svg
    kind: brand-asset
    upstream_logic_changed: false
  - source: apps/desktop/resources/icon-windows.png
    target: apps/desktop/resources/icon-windows.png
    kind: brand-asset
    upstream_logic_changed: false
  - source: apps/desktop/resources/icon-windows.svg
    target: apps/desktop/resources/icon-windows.svg
    kind: brand-asset
    upstream_logic_changed: false
    note: 保留上游 tray-glyph 分组 id，render:tray-icon 仍可从它生成托盘图标。
  - source: apps/desktop/resources/tray-windows.ico
    target: apps/desktop/resources/tray-windows.ico
    kind: brand-asset
    upstream_logic_changed: false
    note: 16/20/24/32/40/48/64 px，与上游 TRAY_ICON_SIZES 一致。

  # Windows 安装器 / 卸载器品牌图（上游为 DeepSeek 鲸鱼 + 字标）。
  - source: apps/desktop/installer/assets/brand.png
    target: apps/desktop/installer/assets/brand.png
    kind: brand-asset
    upstream_logic_changed: false
  - source: apps/desktop/installer/assets/brand-2x.png
    target: apps/desktop/installer/assets/brand-2x.png
    kind: brand-asset
    upstream_logic_changed: false
  - source: apps/desktop/installer/assets/brand-dark.png
    target: apps/desktop/installer/assets/brand-dark.png
    kind: brand-asset
    upstream_logic_changed: false
  - source: apps/desktop/installer/assets/brand-dark-2x.png
    target: apps/desktop/installer/assets/brand-dark-2x.png
    kind: brand-asset
    upstream_logic_changed: false
  - source: apps/desktop/installer/assets/uninstaller-sidebar.png
    target: apps/desktop/installer/assets/uninstaller-sidebar.png
    kind: brand-asset
    upstream_logic_changed: false

  - source: apps/desktop/resources/mark-24.png
    target: apps/desktop/resources/mark-24.png
    kind: add-files        # 侧栏 mark（1x）
    upstream_logic_changed: false
    status: PROVIDED

  - source: apps/desktop/resources/mark-48.png
    target: apps/desktop/resources/mark-48.png
    kind: add-files        # 侧栏 mark（2x）
    upstream_logic_changed: false
    status: PROVIDED

  - note: >
      这些是 overlay 注入的 ApeMind 品牌资源；构建配置已引用桌面图标，UI 使用同一方形标。

# ── 新增 overlay 内容的登记规则 ────────────────────────────────────
#
# 本目录逐文件授权，不用目录前缀放行。新增或修改补丁时，在本文件列出每个目标路径，
# 写明原因与是否改变上游逻辑；新增文件与资源也登记在对应清单中。
#
# scripts/allowed-paths.sh 从本文件生成允许路径，校验与同步脚本共用该清单，
# 不在脚本里维护第二份文件白名单。
#
# 另：图标即使进了白名单，**还必须**给 builder 配 `icon` 键，否则不会生效——
# 且要注意让品牌断言能覆盖到图标存在性，避免「加了图标但没生效」静默通过。

# 明确**不在** overlay 里的东西（已被上游 env 化，走 CI 变量即可）：
not_in_overlay:
  - appId            # DSH_DESKTOP_APP_ID
  - 签名身份          # DSH_DESKTOP_MACOS_SIGNING_IDENTITY / _TEAM_ID / Windows 四项
  - 更新源            # DSH_DESKTOP_AUTO_UPDATE_ENV + DOWNLOAD_*_ORIGIN
