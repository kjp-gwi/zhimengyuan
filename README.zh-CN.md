# 执梦园 · Zhimengyuan 3.0.0

[项目首页与英文说明](README.md) · [第一次使用](#第一次使用) · [鸣谢](README.md#鸣谢--acknowledgements)

每次回到 AI 编程会话，我都得翻好几个窗口。上次做到哪了？改了哪些文件？还有什么要我确认？为了少来回切换，我做了**执梦园**，把对话、Git 改动和终端放进同一个浏览器窗口，作为自己的单人本地工作台。

![执梦园桌面首页，左侧为会话列表，中间为工作区快捷操作 / Workspace with conversation history and quick actions](docs/images/workspace.webp)

[项目首页与英文说明](README.md) · [第一次使用](#第一次使用) · [鸣谢](README.md#鸣谢--acknowledgements)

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


我还是个编程小白，执梦园是我边学边做、每天自己用的工具。如果你也试了，欢迎[提个 Issue](https://github.com/kjp-gwi/zhimengyuan/issues) 告诉我哪一步卡住了，或者哪个地方用起来别扭。一句「我以为点这里会……」对我也很有帮助。


我还是个编程小白。执梦园是我自己边学边做，花了一个月慢慢打磨出来的工具。个人能力和条件有限，可能还有不少瑕疵，还请大家多多担待。如果你也试了，欢迎[提个 Issue](https://github.com/kjp-gwi/zhimengyuan/issues) 告诉我哪一步卡住了，或者哪个地方用起来别扭。一句「我以为点这里会……」对我也很有帮助。
