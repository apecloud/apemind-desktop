# ApeMind 品牌资源

本目录保存 ApeMind Desktop 使用的品牌资产，由 `sync-upstream.sh` 按 `overlay/OVERLAY.md` 的 resources 清单复制到上游同路径（新增或替换上游文件）。

| 文件 | 用途 |
|---|---|
| `icon-macos.png` / `icon-macos.svg` | macOS 应用图标（Finder、Dock），electron-builder `mac.icon` |
| `icon-windows.png` / `icon-windows.svg` | Windows 程序、安装器与 About 面板图标，electron-builder `win.icon` |
| `tray-windows.ico` | Windows 托盘图标（16–64 px） |
| `mark-24.png` / `mark-48.png` | ApeMind 方形标位图（1x/2x） |

`../installer/assets/` 下是 Windows 安装器/卸载器的品牌图。图标沿用上游的圆角底板、渐变与阴影，只把图形换成 ApeMind 矢量标；客户端界面（侧栏、首页、设置页）使用同一矢量标，并在登录后跟随服务端品牌配置。
