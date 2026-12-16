# 执梦园 · Zhimengyuan

[中文说明](README.zh-CN.md) · [Integration contracts](docs/integrations.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

Zhimengyuan is a single-user workspace for agent conversations, Git reviews, worktrees and a local terminal. Version 3.0.0 runs on loopback. Model execution requires a compatible Workbench service. No model account, inference server or hosted service is included.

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
