// Installs the prek git hooks from prek.toml (pre-commit and pre-push).
// Runs from `prepare`, so `bun install` sets them up. Skipped in CI and
// outside a git checkout, and never fails the install.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const repo = join(import.meta.dirname, "..");

if (!process.env.CI && existsSync(join(repo, ".git"))) {
  const result = spawnSync("bunx", ["prek", "install", "-f", "-c", join(repo, "prek.toml")], {
    cwd: repo,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    console.warn("could not install the git hooks; run `bun scripts/hooks.ts` to retry");
  }
}
