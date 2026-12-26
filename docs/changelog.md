# 执梦园更新日志 · Changelog

这里按功能记录主分支的变化。可下载的正式版本见 [GitHub Releases](https://github.com/kjp-gwi/zhimengyuan/releases)。

This log covers changes on `main`. See [GitHub Releases](https://github.com/kjp-gwi/zhimengyuan/releases) for tagged versions.

## 3.4.5 · 2026-12-26 · 收据排序与检查命令界面 / Receipt priority and check command UI

- **今日工作排序**：`lib/insights.mjs` 将带 `delivery.checks` 的代码收据按 `failed > tainted > unproven/unknown > proven` 排序并展示具体原因。
- **工作区检查命令设置**：在「今日工作 → 接手现场」增加折叠配置入口，可直接保存或清空当前工作区的检查命令与红绿对照开关。

Code change receipts in Today are now prioritized by verdict (`failed > tainted > unproven/unknown > proven`), and the workspace check command can be configured directly from Today's handoff view.

## 3.4.4 · 2026-12-26 · 代码改动收据 / Code change receipts

- **代码改动收据（`lib/proof.mjs`）**：普通回合发指令前记录工作区 Git 树快照（不触碰暂存区与工作区），回合完成后在临时工作树中异步执行工作区配置的检查命令，按 `proven / unproven / failed / tainted / unknown` 五态生成收据并挂载到 `delivery.checks`，状态保持 `pending` 交由人工复核确认。
- **工作区检查配置**：新增 `PATCH /api/workspaces/:id/check-command` 接口，仅从用户显式配置读取检查命令与红绿对照开关，隔离服务进程敏感环境变量。
- **今日工作提示**：交付列表展示代码改动收据与改测试警示；待拍板数量达到 5 件时提示优先清理验收。

Ordinary turns now snapshot the Git tree before dispatch and asynchronously verify code changes in an isolated temporary worktree using the workspace's configured check command, attaching structured receipts (`delivery.checks`) while keeping delivery status `pending` for human review. Today shows receipt verdicts and a non-blocking WIP reminder once five decisions are pending.

## 3.4.3 · 2026-12-22 · 后台与审核提醒 / Background and review reminders

- **持续提醒**：后台任务与待审核事项在解决前保持可见提醒，并在执行器进程异常退出时主动回报状态。
- **静默任务巡检（3.4.2）**：跨会话每 3 分钟检查一次静默任务并回报进展，避免长任务无声卡死。

Background and review reminders stay visible until resolved, and worker exits are reported explicitly. Silent tasks are checked every three minutes across conversations (3.4.2).

## 3.4.0 · 2026-12-22 · 聊天附件 / Chat attachments

- **图片**　回复里直接显示缩略图。点开看大图，在预览界面就能保存原图。
- **文件**　卡片显示文件名和大小。点 PDF 文件名预览，点「保存」下载。Word、Excel、PPT 和压缩包也可以直接保存。
- **音视频**　浏览器支持的格式可以在对话里播放。点播放后才加载媒体内容。
- **手机**　打开对话时优先显示最新回复的第一张附件卡片，方便先看结果再看核验记录。

例如，让助手把季报和封面放进工作区的 `artifacts/` 目录，在回复中引用 `[季报](artifacts/report.pdf)` 和 `![封面](artifacts/cover.png)`。服务账号需要能够读取原件。外部网址保留为链接，原件被移动或替换后，旧下载地址可能失效。

Open an image in the reply to save the original. File cards show the name and size. Select a PDF to preview it or save other documents and archives directly. Supported audio and video play in the conversation. On phones, the first attachment in the latest reply stays in view above the verification details.

Ask the assistant to save files under `artifacts/` in the workspace and link them in its reply. The server needs read access to the originals. External links stay as links. Moving or replacing a file can invalidate the old download.

[查看聊天附件的代码变更 · View changes](https://github.com/kjp-gwi/zhimengyuan/compare/bf60ebc4af9a4adf04d14ea685adda39a9495777...a68214fa18b590b42c154a447fbd6dfb972c61dd)

## 2026-12-21 · 节点监控 / Node monitoring

点击侧栏的「监控」，可以查看节点在线状态、CPU、内存、磁盘用量和近期趋势。默认显示本机，其他节点需要单独配置。

Open the monitor from the sidebar to check availability, CPU, memory, disk usage and recent trends. The default view covers the local machine. Additional nodes require configuration.

## 3.3.0 · 2026-12-21 · 固定决定与接手 / Decisions and handoffs

在消息中选中一句话，把它固定为项目决定。其他会话可以引用这条决定，要求变化时也能查到哪些任务引用过旧版。打开「今日工作 → 接手」可查看队列和最近交付。

Pin a decision from a message and reference it in another conversation in the same workspace. When a decision changes, trace tasks that used the earlier version. The handoff view in Today shows queued work and recent deliveries.
