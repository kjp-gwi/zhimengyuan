# Optional integrations

Set values in the local .env file and restart. Only configure trusted services. Leave missing settings unset. The local UI password is independent of service credentials.

| Feature | Configuration | Behavior |
|---|---|---|
| Model catalog and execution | WORKBENCH_URL and WORKBENCH_ACCESS_TOKEN | Sends prompts and attachment context to the configured executor. Requires the RPC protocol below. |
| Workflow orchestration | HERMES_API_URL and HERMES_API_TOKEN | Sends workflow requests and subscribes to run events. Without a URL no subscription is opened. |
| Notifications | FEISHU_NOTIFY_WEBHOOK and optional PUBLIC_BASE_URL | Enabling the webhook sends task events externally. Leave unset for local use. |
| Workday summaries | WORKDAY_SUMMARY and WORKDAY_EXAMPLES | Optional paths to local JSON inputs. Unavailable evidence is shown as unknown. |
| Online wallpaper catalog | ONLINE_WALLPAPERS=1 | Queries Bing and 360. Remote images are subject to their owners’ terms. No rights to redistribute them are implied. |
| Role review | GARDEN_ROLES_SOCK | Optional Unix socket. The bundled systemd examples assume an account named zhimengyuan and an installation under /srv/zhimengyuan/zhimengyuan-current. They are never installed by setup. |

Workbench accepts Bearer-authenticated POST requests to /api/rpc with JSON fields id, method and params, returning a JSON envelope such as `{"type":"rpc/result","result":{"data":[{"id":"example","isDefault":true}]}}` for a model list. A missing type or empty catalog prevents new model sessions. The client calls model/list, thread/start, turn/start, thread/read and optionally turn/steer or turn/interrupt. Claude and Antigravity use an agent/ prefix. See integrations/workbench-client.mjs and the runnable mock in scripts/integration.test.mjs. A generic chat completion URL will not implement this contract.

WebUI 重启后，后台按原会话和任务编号继续查询运行中的任务，不重发指令。即使页面已关闭，完成的回复仍会保存，已排队的下一条任务按原规则执行。

After a WebUI restart, the server watches bound running turns without resubmitting them or waiting for a browser. For Codex, an optional thread/turns/list request checks the newest turn before using matching host/thread/live progress. Missing or incompatible projections and all final replies use thread/read. Idle checks do not rewrite unchanged progress.

### Claude execution slots

Claude 的并发数量和超时规则由接入的执行器决定。执行器不设固定并发上限时，独立对话可同时启动。可用内存不足或多个任务要写同一文件时，任务仍可能显示「排队中」，等待期间可取消。若执行器分别计算排队和执行时间，排队不会占用 CLI 的执行时间。同一会话的后续消息仍按顺序处理。

The connected executor sets the concurrency limit and timeout policy. An executor without a fixed task limit can start independent conversations concurrently. Low available memory or competing writes to the same file can still cause a wait. When the executor uses separate queue and execution deadlines, the execution clock starts when it launches the CLI. Follow-up messages in the same conversation remain sequential.

To report a wait, emit an `AcquireExecutionSlot` operation through the existing stream-json tool lifecycle. Use a unique ID of `runner-slot:job-` followed by 12 lowercase hex digits. Open the operation before waiting and close it before starting the CLI. The adapter projects it as a `dynamicToolCall` with `nativeToolCallId`. Only `inProgress` pauses the WebUI stall timer. Acquiring a slot starts a fresh stall window. Users can cancel while waiting. Report acquisition failures as a failed operation with `queue_timeout`, `cancelled` or `worker_error`. Executors without this signal retain ordinary stall protection.

### Steering queued messages

删除后，输入框只显示仍在排队的任务。要找回误删的内容，在原对话打开「快速跳转」→「恢复排队任务」，搜索并确认恢复。对话空闲时，普通任务会立即执行。待核对的引导仍会暂停。

To recover a deleted item, open Quick jump → Restore queued task in the original conversation. Select the item and confirm. Restoring to an idle conversation can start execution immediately. Unverified steering stays on hold.

Codex 可尝试实时引导。Claude 和 AGY 的追加任务保留在本地队列，可用「优先执行」调整顺序。旧版已交给执行器的消息不会重发。原任务完成后 24 小时内，仅在同一会话能按原任务、顺序和完整纯文本核对时补回后续状态与回复。

Claude and AGY use the persistent local queue. Run next changes ordering without sending an extra request. For legacy receipts, reconciliation requires the same session, parent turn, order and exact plain text within a 24-hour window. It never resubmits work.

On Codex, Steer targets the current turn. A matching turn ID or an explicit steering acknowledgement confirms live delivery. An executor that returns `queued: true` owns the follow-up. When live steering is unavailable or explicitly rejected, the message stays first in the local queue. The browser checks conversation history after a lost response without repeating the submission.

When the executor outcome is unknown the local queue holds that item, including after a restart. Check the conversation before removing an already received item or editing and sending it again. Removing a held item allows subsequent queued work to continue.

### Processing speed

On desktop, choose a speed beside reasoning effort. On mobile, open the model picker. The two choices are Standard for normal processing and Fast to request priority, which may cost more. A Fast label records the request only. Availability and delivered speed depend on the account and upstream service. Switching models or starting a new conversation resets the selection to Standard. Queued messages keep their individual settings. Steering an active turn does not change its speed.

The Codex and Claude adapters must advertise `{"serviceTiers":[{"id":"priority"}]}` per eligible model and accept `serviceTier` on `turn/start` or `agent/turn/start`. The values are `priority` for Fast, `default` for Standard and `null` for older clients that clear an earlier override. A Claude bridge must honor this via per-process fast mode settings and check usage credits before advertising support. Antigravity effort remains independent.

Hermes endpoints are defined in integrations/hermes-client.mjs. Workflow operations, remote review, scheduled dashboards and quota cards depend on compatible services. Some controls remain visible when disconnected. The rollback queue requires a separately managed release process. This distribution includes no production deployment or remote repair scripts.

Review is opt-in. The example worker runs office.py locally. Its independent review step uses a preconfigured SSH host alias review-host and the Claude CLI without tools. Only predefined categories and counts are sent. Review the worker and configure your own account and host before enabling it. Never commit SSH configuration, private data or credentials.

## Shared project knowledge

### 同一会话交接与跨会话共享 · Two ways to carry context forward

同一会话切换模型时，工作台会选取原始需求、近期消息等内容交给接手的模型。长对话会截短。需要参考旧项目结论时，可以用 `[[` 选择同一工作区的会话。发送前请检查引用内容是否适合交给目标模型。

When you switch providers mid-thread, the workspace passes selected requirements and recent messages to the next model. Long histories are shortened. Type `[[` to reference another thread in the same workspace. Check what you are sharing with the destination model before sending.

跨会话复用需要在各个执行端配置。下面用一个报表项目举例。公共源码不包含个人技能库、记忆数据库或私有规则，也不会自动合并各家模型的历史。

For reuse across sessions, configure each participating executor. The example below uses a reporting project. The public source excludes personal skill libraries, memory databases and private rules. It does not merge provider histories automatically.

| 共享内容 / Resource | 报表项目示例 / Reporting example |
|---|---|
| 技能 / Skill | 把「检查缺失列 → 按订单号去重 → 核对合计」写进一个可复用流程。让各端通过自己的技能加载方式读取同一份版本。<br>Document how to check for missing columns, deduplicate order IDs and reconcile totals. Point each agent’s skill loader at the same version. |
| 记忆 / Memory | 在经授权的项目记忆中记录「按北京时间划分自然日」，附上决定来源。只让需要它的助手访问该项目范围。<br>Record the agreed reporting time zone and its source in a project-scoped memory store. Grant access only to the agents that need it. |
| 规则 / Rules | 在各端的项目指令中引用同一份约定，例如「保留原文件，差额非零时先报告」。规则说明预期行为，实际文件权限单独配置。<br>Reference one shared instruction from each agent’s project configuration. For example, preserve the original file and report discrepancies. Enforce file permissions separately. |

**怎样验证**　用两条模拟订单分别在两个助手的新会话中试跑。核对它们是否采用同一时区、执行相同的去重流程、保留原文件，并确认另一个未授权项目读不到这条记忆。不要把密钥或完整私人对话放进共享资料。

**How to check**　Give two agents the same sample orders in fresh sessions. Compare the time zone, deduplication steps and original files. Check that an unrelated project without access cannot retrieve the saved decision. Keep secrets and private transcripts out of shared resources.

## Devices and Feishu

### 电脑、平板和手机 · Desktop, tablet and phone

手机新打开或刷新页面时先显示对话列表。点击新飞书消息里的「打开工作台查看详情」会直接进入指定对话，随后页面会清除网址里的对话编号。旧卡片和旧收藏都只有 `?thread=…`，在手机上会打开列表。切回仍在运行的页面会保留当前对话。电脑端保留原有对话链接，默认选择最近更新的对话。

On mobile, opening or reloading the page shows the conversation list. New Feishu notifications open the specified conversation and clear the target from the address bar. Older cards and bookmarks with only `?thread=…` open the list. Returning to a running tab keeps your place. Desktop links still open the specified conversation and the desktop home page shows the most recently updated one.

执梦园使用浏览器界面。电脑适合并排检查代码和终端输出，手机可从侧栏筛选运行中或待处理的任务，平板可以打开原会话继续提问。请让各端连接同一个工作台实例。分别安装的实例各自保存数据，不会自动合并。

The browser UI adapts to the screen. Review diffs and terminal output on a desktop, filter running tasks on a phone, or continue the same thread on a tablet. Use one shared instance. Separate installations keep separate data stores.

默认地址 `127.0.0.1` 只指向当前设备。远程使用需要自行配置受保护的访问方式，例如从自己的设备通过 SSH 本地端口转发连接工作台。保留登录验证，切勿把带终端功能的服务端口直接暴露到公网。

The default address `127.0.0.1` points to the device you are using. For access from another device, use a protected connection such as local SSH port forwarding. Keep authentication enabled and never expose the terminal-enabled service directly to the internet.

### 飞书任务与结果卡片 · Feishu tasks and result cards

| 方向 / Direction | 配置与行为 / Setup and behavior |
|---|---|
| 飞书 → 执梦园 | 在兼容的 Hermes 服务上配置飞书接入，再设置 `HERMES_API_URL` 和 `HERMES_API_TOKEN`。工作台可读取来自飞书的工作流，按话题标识关联后续任务。<br>Connect Feishu to a compatible Hermes service and configure the two Hermes variables. The workspace reads Feishu workflows and uses topic identifiers to associate follow-ups. |
| 执梦园 → 飞书 | 将目标群机器人的 Webhook 地址填入本地 `.env` 的 `FEISHU_NOTIFY_WEBHOOK`。卡片区分单轮回复结束、交付待核验、已核验、失败和中断。<br>Set the destination bot webhook in your local `.env`. Cards distinguish a finished reply from a pending or verified delivery, a failure or an interruption. |
| 卡片 → 原会话 | 可选的 `PUBLIC_BASE_URL` 应指向接收者可安全访问的工作台根地址，包含应用路径。留空时卡片省略跳转按钮。<br>Set the optional base URL to the protected workspace address reachable by the recipient, including the app path. Leave it blank to omit the button. |

修改环境配置后重启工作台。两个方向可以分别启用。仅配置 Webhook 可发送通知，不能接收飞书消息。飞书同步面向相关任务，不会导入整个聊天记录。

Restart the workspace after changing its environment. Either direction can be enabled independently. A webhook alone sends notifications. Receiving tasks requires the Feishu integration on Hermes. Task sync does not import the entire chat history.

**隐私提示**　卡片可能包含会话编号、最近回复的前 2,000 个字符、交付摘要和待核验项。请使用可信的群，先用无敏感信息的任务测试。Webhook 地址和令牌应保留在本地。

**Privacy**　Cards can include the thread ID, up to 2,000 characters of the latest reply, a delivery summary and outstanding checks. Use a trusted chat and test with a non-sensitive task. Keep webhook URLs and tokens private.

## Recovery

### 版本回退与救援

- **主界面可用**时，点侧栏版本号，查看历史版本和正在运行的任务。切换前先备份数据目录，确认目标版本能读取现有数据。
- **主界面白屏**时，如果本地服务仍在运行，打开 `http://127.0.0.1:3210/zhimengyuan/rollback`。更改过端口的用户请替换端口号。此页仍需登录。
- **服务离线**时，在项目根目录运行下面的只读命令，核对当前版本及具备入口文件的候选目录。缺少当前链接时会报错。它不会重启服务。

### Choosing a recovery path

- **UI working** — click the version in the sidebar to check releases and active tasks. Back up the data directory and check data compatibility before switching.
- **Blank screen** — if the server is still running, open `http://127.0.0.1:3210/zhimengyuan/rollback` and sign in. Adjust the port if needed. This page does not load the main app bundle.
- **Server offline** — run this read-only check from the project root. It lists the current release and candidate directories with the required entry files. It reports a missing current link and does not restart services.

```sh
bash scripts/rescue/zhimengyuan-rescue.sh releases
```

| 配置 / Setting | 用途 / Purpose |
|---|---|
| `RELEASE_ROOT` | 历史版本目录。Each `release-*` directory needs `server.mjs` and `package.json`. |
| `CURRENT_LINK` | 指向当前版本的符号链接。Symlink to the active release. |
| `ROLLBACK_REQUEST_DIR` | 回退请求队列。Directory where the WebUI writes `.rollback-request.json`. |

普通源码安装不会自动建立历史版本。命令行工具默认使用 `data/releases` 和 `data/current`。自定义部署请将前两项路径传给命令行工具，并与服务配置保持一致。网页收到 HTTP 202 仅表示请求已排队。实际切换、重启和健康检查需要独立部署服务。个人部署中的主机巡检和自动修复脚本未随公共源码分发。

A source checkout starts without a release history. The CLI defaults to `data/releases` and `data/current`. For a custom layout, export the first two variables in your shell to match the server. HTTP 202 means the request is queued. A separate deployment worker must perform the switch, restart and health check. Host monitoring and repair scripts from the personal deployment are not included.

## Conversation decisions and recovery

The sidebar keeps unread replies separate from actions that still require attention. A conversation can be both unread and awaiting review. Today shows the number of distinct conversations requiring decisions. It displays three first and reveals the rest in batches. Archived conversations are excluded.

POST /api/threads/{id}/delivery takes the current delivery id and action confirm or reject. Repeating the same human decision returns the saved thread with replayed=true and does not write or broadcast again. Stale IDs or opposing decisions return 409. Confirmation records receipt only. After an ambiguous response, the UI checks the original thread once without repeating the POST.

POST /api/threads/{id}/resume requires expectedRun from recoveryKey in public/js/recovery.js. Only an identified failed or interrupted attempt with no pending work can be reset. A bound native session also requires a live read confirming the exact last turn failed or was interrupted. Without a native turn ID, only a definitive start rejection or a matched failed workflow is eligible. A missing confirmation, stale key, unresolved workflow or missing key returns 409. Refresh older clients before trying again. Restored text remains an unsent draft.

SQLite summary views use the same revision snapshot as the expanded active thread. The database schema and the JSON fallback are unchanged.

### Optional Claude account scheduling

Set `CLAUDE_POOL_SOCKET` to a private Unix socket served by your executor. Leave it unset to hide the account panel. The owner-only, same-origin endpoint accepts GET for status or POST with a mode (`auto` or an account ID) and integer weights from 1 to 10. The server resolves the native Claude session from the selected thread. The UI sends no authentication material to the scheduler.

The socket uses one JSON line per request and response. Requests carry `session` (nullable) and, for updates, `mode` and `weights`. Reply with `mode`, `owner` (nullable account ID), and `accounts`. Each account has `id`, `ready`, `running`, `weight` and `limits`. Each reported window contains `left` (remaining percent or null), `reset` (Unix seconds or zero), and `blocked`. Return only public status fields. Use the official CLI to sign in on the executor. Keep existing sessions on their original account and apply policy changes to new conversations only.

### AGY account settings

The account panel also supports AGY through the authenticated Workbench endpoint `POST /api/agy-pool`. The WebUI resolves the native AGY session for each thread. Reads carry only the session, while updates include an explicit mode and integer weights. The executor owns the account mapping and retains existing conversations. A fresh quota snapshot indicates availability. Missing usage data is shown as unknown. Interactive Google verification stays on the executor. No login credentials enter the panel.
