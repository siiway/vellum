// Builds a release for the Release workflow (.github/workflows/release.yml) to
// publish, in release/. It has no access to npm or GitHub: the workflow's
// publish job does, and runs none of this repository's code.
//
// - Skips when this version is already published on npm.
// - Runs a clean build + full check + package build, then packs `@siiway/vellum`
//   into release/ (resolving any workspace references).
// - release/packages lists `<name> <version> <file>`.
// - release/notes.md holds this version's section from CHANGELOG.md.
// - In GitHub Actions, writes `pending` and `version` to GITHUB_OUTPUT.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "release");
const PKG_DIR = join(ROOT, "packages", "vellum");

const { name, version } = JSON.parse(readFileSync(join(PKG_DIR, "package.json"), "utf8")) as {
  name: string;
  version: string;
};

function run(cmd: string[], cwd = ROOT) {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) process.exit(result.exitCode ?? 1);
}

function output(values: Record<string, string>) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  for (const [key, value] of Object.entries(values)) appendFileSync(file, `${key}=${value}\n`);
}

function onNpm() {
  const view = Bun.spawnSync(["npm", "view", `${name}@${version}`, "version"], { cwd: ROOT });
  return view.exitCode === 0 && view.stdout.toString().trim() === version;
}

function releaseNotes() {
  const file = join(PKG_DIR, "CHANGELOG.md");
  if (!existsSync(file)) return "Initial release.\n";
  const text = readFileSync(file, "utf8");
  const heading = `\n## ${version}\n`;
  const start = text.indexOf(heading);
  if (start < 0) return "Release notes unavailable.\n";
  const rest = text.slice(start + heading.length);
  const end = rest.search(/\n## /);
  const changes = (end < 0 ? rest : rest.slice(0, end)).trim();
  return `${changes || "Release."}\n`;
}

if (onNpm()) {
  console.log(`${name}@${version} is on npm already: nothing to release`);
  output({ pending: "false", version });
  process.exit(0);
}

run(["bun", "run", "clean"]);
run(["bun", "run", "build:pkg"]);
run(["bun", "run", "check"]);

mkdirSync(OUT, { recursive: true });
const pack = Bun.spawnSync(["bun", "pm", "pack", "--quiet", "--destination", OUT], {
  cwd: PKG_DIR,
  stderr: "inherit",
});
if (pack.exitCode !== 0) process.exit(pack.exitCode ?? 1);
const tarball = basename(pack.stdout.toString().trim().split("\n").pop()!.trim());
writeFileSync(join(OUT, "packages"), `${name} ${version} ${tarball}\n`);
writeFileSync(join(OUT, "notes.md"), releaseNotes());
console.log(`Packed ${name}@${version} into release/${tarball}`);
output({ pending: "true", version });
