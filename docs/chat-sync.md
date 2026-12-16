# 同步聊天记录到知识库

ApeMind Desktop 可以把对话自动同步到用户选择的知识库：每个会话按轮次解析成一篇可检索的对话文档，
上传到知识库的 `{用户名}/apemind-desktop/` 目录，会话变长后上传为同一篇文档的新版本。只上传，不删除。
用户在 设置 › ApeMind 里点选即可，不需要使用命令行。

能力边界与 ApeMind 官网集成页「编码 Agent」一行一致：同一套 `apemind setup` 也能把 Claude Code、Codex、
Cursor 等编码 Agent 的聊天记录同步进知识库；在用户本机由系统定时任务运行，不常驻；OpenCode 与 Muse Code
暂不支持同步聊天记录。

## 设置项

登录后，设置 › ApeMind 中出现「同步聊天记录到知识库」区域：

| 设置 | 作用 | 调用的 CLI 命令 |
| --- | --- | --- |
| 知识库 + 「同步 Desktop 聊天记录」开关 | 打开：保存 Desktop 的同步任务；关闭：删除该任务和下方已勾选的其他 Agent 的同步任务（已上传的文档、用户在终端添加的目录任务保留）；关闭后若系统定时任务仍在，设置页继续显示该开关以便移除 | `apemind setup apemind-desktop --kb ID [--workspace ID]` / `apemind setup remove apemind-desktop` + `apemind kb push-task remove AGENT` |
| 更换知识库 | 先删除旧任务，再按新知识库保存；保存成功后，已开启的其他 Agent 再一起改到新知识库（保存失败时它们保持不变） | `setup remove` 后 `setup` |
| 同步间隔 | Desktop 运行时的定时同步间隔，也是「Desktop 关闭时也同步」的间隔 | — |
| 状态与「立即同步」 | 显示上次同步时间、结果、新增/更新篇数；立即运行一次 | `apemind kb push-task schedule status`、`apemind kb push-task run NAME --log-file …` |
| Desktop 关闭时也同步 | 在系统定时任务里安装或移除（macOS launchd、Windows 任务计划程序、Linux systemd/cron） | `apemind kb push-task schedule install --interval X` / `uninstall` |
| 同时同步本机其他 Agent | 列出本机检测到的编码 Agent，勾选后同步到同一知识库；Desktop **不**给它们安装技能 | `apemind setup AGENT --kb ID --no-skill` / `apemind kb push-task remove AGENT` |

区域里常驻提醒：聊天记录可能包含密钥、内部代码或个人信息，开启前确认知识库的可见范围。

## 运行时自动同步

- Host 监听 Session 的 `turn/end`，对话安静 3 分钟后同步一次；另有按「同步间隔」运行的定时器。
- 同一时间最多一次运行；再次触发会并入正在进行的运行。CLI 自己也有运行锁，定时任务正在上传时返回
  `conflict`，Desktop 视为「正在同步」，不记为失败，设置页短暂提示「系统定时同步正在进行」。
- 每次运行 Desktop 和已勾选 Agent 的同步任务（不运行用户在终端里添加的其他目录任务），并传入
  `--log-file`，运行结果同样写进 CLI 的日志和 `schedule status`。
- 失败（网络、登录失效等）不会打断对话，只显示在设置页状态里，下次触发时自动重试。

## 技能

Desktop 内置的 `apemind` 技能指向随包 CLI 的 `apemind skills`，并补充一句：需要把聊天记录或本地目录同步到
知识库时，使用 `apemind setup` 和 `apemind kb push-task`。CLI 对 `setup apemind-desktop` 的技能步骤报告
`builtin`，不写 `~/.dsh/skills`（那里的文件会覆盖内置技能）。

## 兼容旧 CLI

该区域依赖 `apemind setup` 与 `kb push-task schedule`（aperag-enterprise#9828）。Host 启动时执行一次
`apemind setup list`：CLI 明确拒绝（v0.7.62 及更早的 CLI 没有这个命令）时整个区域隐藏，运行时同步也不启动；
超时或进程无法启动（例如首次启动被杀毒软件拦截）不会被记住，下次打开设置页时重新检测。
随包 CLI 升级到包含该功能的版本后（更新 `overlay/apps/desktop/resources/apemind-cli.lock.json`），
区域自动出现。

## 本地数据

- 同步任务、日志 `kb-push-task.log` 和上次运行记录 `kb-push-task.last-run.json` 都在 CLI 配置目录里，
  由 CLI 管理。
- Desktop 只额外保存同步间隔：CLI 配置目录下的 `desktop-chat-sync.json`（非敏感）。

## 代码位置

- Host：`packages/credentials/apemind-login/src/chat-sync.ts`（`ChatSync`），由 `controller.ts` 以
  `apemindAuth/chatSync*` Remote 方法暴露；Liveshare 分级为 `owner-only`（07 号补丁）。
- 设置页：`packages/client/ui-apemind-login/src/client/chat-sync.tsx`，文案在同目录 `locales.ts`（中英文）。
- 测试：`tests/chat-sync.test.ts`（假 CLI）与 `packages/client/ui-apemind-login/tests/login.spec.tsx`。
