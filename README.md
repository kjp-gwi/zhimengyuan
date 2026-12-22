# 执梦园 · Zhimengyuan

[主分支源码 · Main ZIP](https://github.com/kjp-gwi/zhimengyuan/archive/refs/heads/main.zip) · [更新日志 · Changelog](docs/changelog.md) · [正式发布版 · Releases](https://github.com/kjp-gwi/zhimengyuan/releases/latest) · [中文安装指南](README.zh-CN.md) · [English setup](#start-locally) · [集成配置 / Integrations](docs/integrations.md) · [License](LICENSE)

Linux · Node.js 24+ · 模型服务需自行接入 / Bring your own model service

**执梦园**是我为自己做的 AI 编程工作台。你可以让 Claude Code 排查问题，再让 Codex CLI 或 Antigravity 接着做，在同一个浏览器窗口里看 Git 改动、运行测试、检查交付文件。换到手机上，也能通过飞书通知回到原对话。

**Zhimengyuan** is a self-hosted AI coding workspace for one person. Start an investigation with Claude Code, then let Codex CLI or Antigravity pick it up in the same conversation. Review Git diffs, run tests and open files in one browser window. With Feishu configured, you can return to the conversation from your phone.

**主分支 3.4.0 新增聊天附件。** 例如，让助手生成一份季报和封面，你可以直接在回复里点开大图、预览 PDF、保存原件。音视频也能在对话里播放。[查看本次更新](docs/changelog.md)

**New on main in 3.4.0** · Ask for a report and a cover image, then open the image, preview the PDF or save the originals right in the reply. You can also play audio and video in chat. [See what changed](docs/changelog.md)

![执梦园桌面首页，左侧为会话列表，中间为工作区快捷操作 / Workspace with conversation history and quick actions](docs/images/workspace.webp)

## 第一次试用 · Try it out

**试试让两个模型接力修一个问题。** 接入两个模型后，先请 Claude Code 找出一个偶发故障的复现步骤，再在同一会话切换到 Codex，让它根据这些步骤补一个回归测试。执梦园会把最初的要求和近期对话整理成长度有限的交接上下文。要强调某条结论，可以直接引用原消息。

**Try fixing a bug with two agents.** With both providers connected, ask Claude Code to find steps to reproduce an intermittent failure. Switch to Codex in the same thread and ask it to write a regression test from those steps. Zhimengyuan passes along a bounded selection of the original requirements and recent messages. Quote a specific reply when the exact wording matters.

**把对话变成项目笔记。** 按标题或正文找回旧讨论，在输入框键入 `[[` 引用同一工作区的会话。按 `Alt+K` 查看标签、引用和反向链接，或导出为 Obsidian 可读的 Markdown。也可以把当前会话导出为 JSON，方便迁移。

**Turn conversations into project notes.** Search titles and messages, then type `[[` to reference a thread in the same workspace. Press `Alt+K` to see tags, links and backlinks or export Obsidian-compatible Markdown. You can also export the current thread as JSON for migration.

## 让助手复用项目经验 · Shared project knowledge

这些是我的个人部署里用到的协作方式。公共版内置会话交接和知识引用，跨助手共享需要另行配置执行端。 [配置示例](docs/integrations.md#shared-project-knowledge)

I use these patterns in my personal setup. Thread handoff and knowledge links are built in. Sharing across agents requires separate configuration on the executor side. [Setup example](docs/integrations.md#shared-project-knowledge)

| 中文 | English |
|---|---|
| **共享技能**<br>把复现故障、补测试、核对结果的步骤写成一份技能。接入同一技能库的助手可以复用这套流程。 | **Shared skills**<br>Write one procedure for reproducing a bug, adding a test and checking the result. Agents connected to the same skill library can reuse it. |
| **共享记忆**<br>把确认过的项目决定和偏好留给后续任务，例如「导出的日期统一用北京时间」。只共享选定的信息，各助手的私人记录可以分开保留。 | **Shared memory**<br>Save a decision such as “Use China Standard Time in exported reports” for future tasks. Share selected facts while keeping each agent’s private notes separate. |
| **共享规则**<br>让不同助手遵循同一份项目约定，例如「修复前先复现，提交时附上测试结果」。工具权限和发布审批仍由各端控制。 | **Shared rules**<br>Give agents the same project instructions, such as “Reproduce the bug first and include test results with the fix.” Each host still controls tool access and deployment approvals. |

## 功能一览 · Features

以下介绍以主分支为准，发布版可能尚未包含部分功能。<br>
These features describe the main branch. The latest release may not include all of them.

| 中文 | English |
|---|---|
| **先看待处理，再看未读**<br>打开手机或电脑侧栏，点「待处理」找出等你回复、需要核验或意外中断的任务。点「未读」只看还没读过的回复。同一条交付可以同时出现在两处。打开对话后，未读标记会消失，待核验的交付仍留在「待处理」里。 | **Find tasks that need your attention**<br>On desktop or mobile, choose **Attention** to find tasks waiting for input, interrupted runs and deliveries awaiting review. Choose **Unread** to catch up on new replies. A delivery can appear in both. Opening it clears the unread mark and keeps it in Attention until you review it. |
| **找回长对话**<br>打开会话先看最近的消息。想核对最初的要求时，在对话顶部点「加载更早的历史消息」，分批往前翻。 | **Read earlier messages**<br>Long threads open at the most recent messages. To check the original request, use the button at the top of the conversation to load earlier messages in batches. |
| **多端接力**<br>在电脑上发起任务，用手机侧栏查看进度，再到平板打开同一会话继续追问。各端需安全连接到同一实例。会话和「今日工作」提醒时段随实例共享，主题和壁纸留在各自的浏览器。 | **Across devices**<br>Start a task on your computer, check progress in the mobile drawer and follow up on a tablet. Connect each browser securely to the same instance. Conversations and Today reminder schedules are shared. Themes and wallpapers stay in each browser. |
| **飞书消息联动**<br>通过 Hermes 把飞书任务同步到工作台，按话题整理后续消息。配置机器人后，飞书卡片可显示回复摘要、交付待核验或失败原因。配置会话链接后，点卡片即可回到原对话查看详情。 | **Feishu messages**<br>Sync tasks from Feishu through Hermes and group follow-ups by topic. Bot cards can show a reply excerpt, items awaiting review or a failure summary. Configure a workspace link to jump back to the original conversation. |
| **三家模型接入**<br>通过 Workbench 在 **Anthropic Claude Code、OpenAI Codex CLI、Google Antigravity** 之间切换。按服务返回的目录选择模型和推理强度，查看运行图标、剩余额度与重置时间。 | **Three integrations**<br>Switch between **Anthropic Claude Code, OpenAI Codex CLI and Google Antigravity** through Workbench. Choose a model and reasoning effort where supported. See which agent is running and check available quota and reset times. |
| **[普通对话自动分工](docs/execution-recovery.md#普通对话自动分工)**<br>选好主模型，打开「自动分工」。复杂文字任务可由主模型安排同厂助手，结果回到本对话。会增加模型用量。 | **[Delegate in chat](docs/execution-recovery.md#普通对话自动分工)**<br>Choose a lead model and enable Auto-delegate. For multi-step text requests, assistants from the same vendor can draft and review work. The lead answers in this thread. Additional model usage applies. |
| **聊天附件**<br>点开图片看大图，直接预览 PDF，播放音视频或保存文件。[交付目录说明](README.zh-CN.md#功能一览) | **Chat attachments**<br>Open images, preview PDFs, play media or save files directly in the reply. Link to files under `artifacts/` in the current workspace. |
| **工作流与目标模式**<br>小问题用普通对话。遇到多步骤任务，点「转为工作流」，把已有上下文交给 Hermes 拆分、分配和跟踪。目标模式可设定完成条件和最大轮次。 | **Workflow and goal modes**<br>Start in chat. For a larger task, hand the conversation to Hermes so it can split and assign the work and report progress. In goal mode, set a finish condition and a round limit. |
| **并行对比与验收**<br>对比前从同一提交创建工作树，逐一核实 Claude 和 Codex 会话的工作目录。固定目录或无法核实时停止提交，可手动逐个发送。工作树不隔离数据库、端口或外部操作。切换查看代码差异，在终端跑测试，在交付卡片上确认收件或退回修改。 | **Compare and review**<br>Compare in worktrees from one commit after checking each native session’s directory. If a check fails, send individually instead. Worktrees do not isolate databases, ports or external actions. Switch between diffs, run tests in the terminal, then accept the delivery or request changes. |
| **个人部署示例 · 双引擎补丁对比**<br>我给自己的工作台另接了一个扩展。比如模型信息缺失时，让 Codex 和 Claude 各写一份修复和测试。检查通过后，可以分别下载两份补丁，比较它们怎样处理空值，再决定采用哪一份。这个扩展只支持指定的公开代码和修复场景，不随公共版分发，也不会自动合并。 | **Personal setup · Compare two patches**<br>In my own deployment, an extra integration asks Codex and Claude to fix the same issue and write tests. For example, I can download both patches after checks pass and compare how they handle missing model metadata. The integration supports a specific public code snapshot and repair task. It is separate from the public distribution and never merges changes automatically. |
| **自我进化**<br>打开「今日工作 → 改进」，找出反复做的步骤。例如每周都在整理相同格式的报告，就可以起草一份模板或脚本提案。你决定是否采用，记录决定不会自动改写代码。 | **Learning from repeated work**<br>Open the improvements view in Today to spot recurring tasks. If you reformat the same report each week, draft a proposal for a template or script. You choose what to adopt. Recording a decision leaves your code untouched. |
| **自我修复**<br>断线后重新打开会话，工作台会补齐错过的消息。如果 Codex 或 Claude 任务看似中断，工作台会先向原执行端核对状态。结果不明时保留会话锁，避免重复执行。重启后，工作台也会继续跟踪未结束的 Hermes 工作流。 | **Session recovery**<br>Reopen a thread after a disconnect to catch up on missed messages. If a Codex or Claude run appears interrupted, the workspace checks with the original executor before unlocking the thread. An uncertain result keeps the lock in place to prevent duplicate runs. Monitoring of unfinished Hermes workflows resumes after a restart. |
| **版本回退**<br>点侧栏版本号，查看当前版本、历史版本和在途任务提示。选择目标并确认后提交回退请求。回退针对 WebUI 版本，会话和附件需要单独备份。 | **Version rollback**<br>Click the version in the sidebar to review releases and check for active work. Select a release and confirm the rollback request. This changes the WebUI version. Back up conversations and attachments separately. |
| **应急救援**<br>主界面白屏但服务仍可访问时，打开独立的 [救援页](docs/integrations.md#recovery)，它不依赖主界面的脚本和样式。服务离线时，可用[命令行工具](scripts/rescue/zhimengyuan-rescue.sh)核对当前版本与可用历史目录。 | **Emergency recovery**<br>If the main UI goes blank but the server still responds, use the [recovery page](docs/integrations.md#recovery). It loads independently of the main scripts and styles. If the server is offline, the [CLI helper](scripts/rescue/zhimengyuan-rescue.sh) can still list releases on disk. |
| **个性化设置**<br>轻点壁纸按钮换一张，长按打开选择器，可筛选静态或动态背景、清除壁纸。试试极光流星雨或黑洞吸积盘。浏览器会记住选择，还可切换明暗主题、中英文界面，在手机侧栏筛选会话。 | **Personalization**<br>Tap to cycle wallpapers or press and hold to browse live and static choices or clear the background. Try an aurora or a black hole. Your browser remembers your choice. Switch themes and languages or filter chats in the mobile drawer. |

模型执行需要兼容的 Workbench 和你自己的账号。Hermes 编排、额度数据、在线壁纸及回退执行器按需配置。 [接入与恢复指南](docs/integrations.md)

Model execution requires a compatible Workbench and your own accounts. Configure Hermes, quota reporting, online wallpapers and a rollback worker as needed. [Integration and recovery guide](docs/integrations.md)

**从飞书回到工作台**　例如，你在电脑上发起代码审查，在手机飞书里收到「交付待核验」卡片后，点「打开工作台查看详情」，就能在原会话核对差异，再决定接受还是退回。默认安装仅限本机，详见[多端与飞书配置](docs/integrations.md#devices-and-feishu)。

**From Feishu to the workspace**　Start a code review on your computer. When a Feishu card on your phone says the result needs verification, follow its link to inspect the diff in the original thread and decide whether to accept it or request changes. The default setup is local only. See [device access and Feishu setup](docs/integrations.md#devices-and-feishu).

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
