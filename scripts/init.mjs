import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

if (!existsSync(".env")) {
  writeFileSync(".env", "ZHIMENGYUAN_PASSWORD=" + randomBytes(24).toString("hex") + "\n", { flag: "wx", mode: 0o600 });
}
if (!process.env.DEFAULT_WORKSPACE_PATH && !process.env.DATA_DIR && !existsSync("data/workspace")) {
  execFileSync("git", ["init", "-q", "data/workspace"]);
}
console.log("Local login: garden. Your password is in .env. Keep this file private.");
