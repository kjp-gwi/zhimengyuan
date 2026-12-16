# Security

Use a dedicated, unprivileged local OS account. This is a single-user tool with shell, Git, filesystem and optional model access. The terminal has the permissions of the server process. It is not a sandbox. Open only trusted projects and attachments.

The standard entry point binds to 127.0.0.1 and uses HTTP Basic authentication on loopback. Do not forward it, expose it through a reverse proxy or share a browser profile. Keep .env and data private. To rotate the password, replace ZHIMENGYUAN_PASSWORD with a fresh random value of at least 20 characters and restart. The scripts/fixture-server.mjs entry point is for isolated tests only and has no interactive login.

Report suspected vulnerabilities privately to the repository owner through GitHub private vulnerability reporting when available. Never post credentials, conversation exports or private logs in public issues.
