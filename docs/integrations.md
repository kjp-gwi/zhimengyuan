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

Hermes endpoints are defined in integrations/hermes-client.mjs. Workflow operations, remote review, scheduled dashboards and quota cards depend on compatible services. Some controls remain visible when disconnected. The rollback queue requires a separately managed release process. This distribution includes no production deployment or remote repair scripts.

Review is opt-in. The example worker runs office.py locally. Its independent review step uses a preconfigured SSH host alias review-host and the Claude CLI without tools. Only predefined categories and counts are sent. Review the worker and configure your own account and host before enabling it. Never commit SSH configuration, private data or credentials.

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
