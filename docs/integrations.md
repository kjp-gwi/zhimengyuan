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
