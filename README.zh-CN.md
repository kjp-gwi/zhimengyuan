# 执梦园 · Zhimengyuan 3.0.0

[项目首页与英文说明](README.md) · [第一次使用](#第一次使用) · [鸣谢](README.md#鸣谢--acknowledgements)

每次回到 AI 编程会话，我都得翻好几个窗口。上次做到哪了？改了哪些文件？还有什么要我确认？为了少来回切换，我做了**执梦园**，把对话、Git 改动和终端放进同一个浏览器窗口，作为自己的单人本地工作台。

![执梦园桌面首页，左侧为会话列表，中间为工作区快捷操作 / Workspace with conversation history and quick actions](docs/images/workspace.webp)

## 功能一览

**三家模型接入**　通过 Workbench 在 **Anthropic Claude Code、OpenAI Codex CLI、Google Antigravity** 之间切换。按服务返回的目录选择模型和推理强度，查看运行图标、剩余额度与重置时间。

**工作流与目标模式**　小问题用普通对话。遇到多步骤任务，点「转为工作流」，把已有上下文交给 Hermes 拆分、分配和跟踪。目标模式可设定完成条件和最大轮次。

**并行对比与验收**　在 Git 仓库里让 Claude 和 Codex 分别在独立工作树里处理同一任务。切换查看代码差异，在终端跑测试，在交付卡片上确认收件或退回修改。

**自我进化**　打开「今日工作 → 改进」，找出反复做的步骤。例如每周都在整理相同格式的报告，就可以起草一份模板或脚本提案。你决定是否采用，记录决定不会自动改写代码。

**自我修复**　连接中断后，检查没有活跃任务的旧会话锁，符合条件时释放锁并标记中断。WebUI 重启后会重新跟踪未结束的 Hermes 工作流，避免盲目重复提交。

**版本回退**　点侧栏版本号，查看当前版本、历史版本和在途任务提示。选择目标并确认后提交回退请求。回退针对 WebUI 版本，会话和附件需要单独备份。

**应急救援**　主界面白屏但服务仍可访问时，打开独立的 [救援页](docs/integrations.md#recovery)，它不依赖主界面的脚本和样式。服务离线时，可用[命令行工具](scripts/rescue/zhimengyuan-rescue.sh)核对当前版本与可用历史目录。

**个性化与移动端**　轻点壁纸按钮换一张，长按打开选择器，可筛选静态或动态背景、清除壁纸。试试极光流星雨或黑洞吸积盘。浏览器会记住选择，还可切换明暗主题、中英文界面，在手机侧栏筛选会话。

模型执行需要兼容的 Workbench 和你自己的账号。Hermes 编排、额度数据、在线壁纸及回退执行器按需配置。 [接入与恢复指南](docs/integrations.md)

## 第一次使用

在 Linux 上准备 Node.js 24 或更高版本、npm、Git、Bash、Python 3.10 或更高版本。用普通账号进入解压后的目录，执行以下命令。

```sh
npm run setup
npm start
```

打开 http://127.0.0.1:3210/zhimengyuan/ 。用户名为 **garden**，密码是项目目录隐藏文件 `.env` 中的 `ZHIMENGYUAN_PASSWORD` 值。首次安装自动生成，不要把密码发给别人。安装会从 npm 下载依赖、构建 Studio 并初始化空的 Git 工作区。

保持服务运行，另开终端可执行 `npm run cli -- threads` 查看对话列表。用 Ctrl+C 停止服务。修改 Studio 后运行 `npm run build`，执行 `npm test` 可运行测试。

## 工作区与数据

首次启动前可在 .env 中添加 `DEFAULT_WORKSPACE_PATH`，指向已有 Git 仓库的绝对路径。默认位置为 `data/workspace`。会话和上传文件保存在 data 下，升级前请备份整个目录。配置变更后重启服务。自定义端口时同步设置 CLI 的 ZHIMENGYUAN_URL。

浏览器终端可以执行当前系统账号的命令。请使用独立低权限账号，仅在本机访问，不要向公网开放端口。登录凭据由浏览器缓存，公用电脑请关闭整个隐私窗口。

[集成配置](docs/integrations.md) · [安全说明](SECURITY.md) · [第三方许可](THIRD_PARTY_NOTICES.md) · [来源核对范围](docs/provenance.md)

## 版本与部署

3.0.0 已合入 2.31.4 的手机操作菜单、紧凑布局和快捷键调整，以及 2.31.5 的网页名称和订阅额度英文翻译修复。默认安装继续使用本机登录。其他部署可单独提供 backend/deployment.mjs 适配采集数据，以及 public/js/deployment.js 配置浏览器可访问的入口。公开目录只存非敏感信息。

## 欢迎提意见

我还是个编程小白。执梦园是我自己边学边做，花了一个月慢慢打磨出来的工具。个人能力和条件有限，可能还有不少瑕疵，还请大家多多担待。如果你也试了，欢迎[提个 Issue](https://github.com/kjp-gwi/zhimengyuan/issues) 告诉我哪一步卡住了，或者哪个地方用起来别扭。一句「我以为点这里会……」对我也很有帮助。
