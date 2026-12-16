# 执梦园 · Zhimengyuan

[中文安装指南](README.zh-CN.md) · [English setup](#start-locally) · [集成配置 / Integrations](docs/integrations.md) · [License](LICENSE)

每次回到 AI 编程会话，我都得翻好几个窗口。上次做到哪了？改了哪些文件？还有什么要我确认？为了少来回切换，我做了**执梦园**，把对话、Git 改动和终端放进同一个浏览器窗口，作为自己的单人本地工作台。

I built **Zhimengyuan** because every time I came back to an AI coding session, I had three questions. Where did we leave off? Which files changed? What still needs my review? This single-user workspace brings the conversation, Git diff and terminal together in one browser window.

![执梦园桌面首页，左侧为会话列表，中间为工作区快捷操作 / Workspace with conversation history and quick actions](docs/images/workspace.webp)

## 在这里能做什么？ · What can I do here?

- **接着上次的工作做。** 按运行中、待处理或已结束筛选会话，在「今日工作」里回顾进度。<br>
  **Pick up where you left off.** Filter conversations by status and look back over the day’s work.
- **并行尝试不同方案。** 接入模型服务后，可以在不同会话里尝试不同模型，用 Git 工作树隔开各自的改动。<br>
  **Try alternatives side by side.** Connect a model service, use different models across conversations and keep changes separate with Git worktrees.
- **自己验收改动。** 查看代码差异（Git diff），去终端跑测试，再决定接受结果还是退回修改。<br>
  **Check the result yourself.** Inspect the diff, run tests in the terminal and decide whether to accept the work or ask for changes.

> 本项目提供本地界面。模型账号、兼容的 Workbench 执行服务和可选的 Hermes 工作流需自行配置，详见[集成指南](docs/integrations.md)。<br>
> The app runs locally. Bring your own model access and a compatible Workbench service. Hermes orchestration is optional. See the [integration guide](docs/integrations.md).

![深色界面中的交付验收与退回修改操作 / Reviewing a result and requesting changes](docs/images/review.webp)

<details>
<summary>手机侧栏 · Mobile sidebar (v2.31.4)</summary>

<img src="docs/images/mobile.webp" width="320" alt="手机上的对话筛选和额度卡片 / Conversation filters and quota cards on mobile">

</details>

桌面截图来自 3.0.0 个人部署，手机截图展示旧版界面。为保护隐私，部分文字、会话和额度已替换为示例。可用功能取决于接入的服务。<br>
Desktop screenshots show a personal 3.0.0 deployment. The mobile view is from an earlier release. Some text, conversations and quotas have been replaced with examples for privacy. Features vary by integration.

## 鸣谢 · Acknowledgements

我从 [Paseo](https://github.com/getpaseo/paseo) 的工作区设计、[T3 Code](https://github.com/pingdotgg/t3code) 的会话交互、[Orca](docs/provenance.md) 的审查和状态展示，以及 [Obsidian](https://obsidian.md/) 的笔记链接方式中学到了很多。感谢这些项目的作者和社区分享他们的思路。

I learned from the way [Paseo](https://github.com/getpaseo/paseo) organizes workspaces, [T3 Code](https://github.com/pingdotgg/t3code) handles conversation threads, [Orca](docs/provenance.md) presents reviews and status, and [Obsidian](https://obsidian.md/) links notes. Thank you to the people behind these projects.

特别感谢 Maksymilian Dendura 的 [Abyssal Garden](https://github.com/Noniv/abyssal-garden) 动态壁纸、[Zhi Mang Xing](https://github.com/google/fonts/tree/main/ofl/zhimangxing) 字体作者，以及 React、Zustand、Lucide 等开源项目的维护者。<br>
Special thanks to Maksymilian Dendura for the [Abyssal Garden](https://github.com/Noniv/abyssal-garden) live wallpaper, the [Zhi Mang Xing](https://github.com/google/fonts/tree/main/ofl/zhimangxing) authors for the typeface and the maintainers of React, Zustand and Lucide. [第三方许可与署名 / Third-party notices](THIRD_PARTY_NOTICES.md)

## 欢迎提意见 · Feedback welcome

我还是个编程小白。执梦园是我自己边学边做，花了一个月慢慢打磨出来的工具。个人能力和条件有限，可能还有不少瑕疵，还请大家多多担待。如果你也试了，欢迎[提个 Issue](https://github.com/kjp-gwi/zhimengyuan/issues) 告诉我哪一步卡住了，或者哪个地方用起来别扭。一句「我以为点这里会……」对我也很有帮助。

I’m new to coding. I spent a month building Zhimengyuan on my own, learning as I went. With my limited experience and resources, some parts may still be rough around the edges. Thanks for bearing with me. I’d love to hear how it works for you. If you get stuck or something feels awkward, [open an issue](https://github.com/kjp-gwi/zhimengyuan/issues). Even a sentence like “I expected this button to…” gives me a useful place to start.

请勿在公开反馈中放入密钥或私人对话。安全问题请参阅 [SECURITY.md](SECURITY.md)。<br>
Please leave credentials and private conversations out of public issues. For security concerns, see [SECURITY.md](SECURITY.md).

## Start locally

Use Linux, Node.js 24+ with npm, Git, Bash and Python 3.10+. Run from the extracted project directory as an unprivileged user.

```sh
npm run setup
npm start
```

Open http://127.0.0.1:3210/zhimengyuan/ and sign in as **garden** with the password generated in the local `.env` file. Do not share this file. The setup command installs both lockfiles, builds Studio and initializes an empty Git workspace under `data/workspace` on first use. Keep the server running. In a second terminal run `npm run cli -- threads` or `npm test`. Stop the server with Ctrl+C.

Review [security assumptions](SECURITY.md) before use. The terminal runs as your OS user. Use a dedicated account and trusted files only. Never expose this service to a network. Back up `data/` before upgrading. Run `npm run build` after Studio changes. To change the workspace, set an absolute Git directory in `DEFAULT_WORKSPACE_PATH` before the first start. Restart after editing .env.

## Source map

- `server.mjs`, `routes/` and `lib/` implement HTTP, storage and application logic.
- `backend/` manages Git, the terminal, document parsing and local access.
- `integrations/` contains the Workbench and Hermes clients.
- `public/` serves the shell. `frontend/src/` builds the lazy-loaded Studio.
- `scripts/` contains the CLI, maintenance utilities and tests.

Original contributions are available under Apache-2.0. Included third-party materials retain their own terms. Product names identify integrations, without affiliation or endorsement.
