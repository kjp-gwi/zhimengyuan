import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "zhimengyuan-studio") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

test("public/js modules do not interpolate dynamic expressions into innerHTML", () => {
  const jsDir = path.join(ROOT, "public", "js");
  const violations = [];
  for (const file of walk(jsDir).filter((f) => f.endsWith(".js"))) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    lines.forEach((line, idx) => {
      if (/\binnerHTML\s*=\s*`[^`]*\$\{/.test(line)) {
        violations.push(`${path.relative(ROOT, file)}:${idx + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(violations, [], `Unescaped innerHTML interpolation found:\n${violations.join("\n")}`);
});

test("docs/changelog.md documents the current package.json version", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const changelog = fs.readFileSync(path.join(ROOT, "docs", "changelog.md"), "utf8");
  assert.match(changelog, new RegExp(`^##\\s+${pkg.version.replace(/\./g, "\\.")}\\b`, "m"),
    `docs/changelog.md is missing a heading for version ${pkg.version}`);
});

test("public repository contains no hardcoded secrets or host-specific paths", () => {
  const leakPattern = /(?:sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{35}|\/data\/(?:codex-workbench|multi-agent)\/)/;
  const selfPath = fileURLToPath(import.meta.url);
  const violations = [];
  for (const file of walk(ROOT)) {
    if (file === selfPath || !/\.(?:mjs|js|ts|tsx|css|html|md|json|py|sh)$/.test(file)) continue;
    if (file.endsWith("package-lock.json")) continue;
    const text = fs.readFileSync(file, "utf8");
    const match = text.match(leakPattern);
    if (match) violations.push(`${path.relative(ROOT, file)}: ${match[0]}`);
  }
  assert.deepEqual(violations, [], `Potential secret or host path leak:\n${violations.join("\n")}`);
});
