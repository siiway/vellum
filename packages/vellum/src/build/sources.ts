// Source access for the build. Every repo is a directory on disk:
//
// - github: a partial clone (`--filter=blob:none`) under `.sources/{slug}`,
//   made or updated by `syncRepo`. Partial, so the history needed for "last
//   updated" comes along without every old blob.
// - local:  `local-docs/{slug}` (or the repo's `localPath`), part of this
//   repository.
//
// The rest of the build reads files through here and never branches on the
// source kind itself.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { readFile, readdir, realpath, rm } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { RepoConfig, RepoVersion } from "../shared/types";
import { DEFAULT_APP_ROOT, getBuildContext } from "./context";
import { memo } from "./memo";

// Default repository root (`app/`). Prefer `getBuildContext().rootDir` inside
// build operations so builds from arbitrary project directories work.
export const APP_ROOT = DEFAULT_APP_ROOT;

// Used as the ref of a repo that doesn't declare a branch (typical for local).
export const LOCAL_REF = "local";

export function repoRef(repo: RepoConfig, version?: { branch?: string } | null): string {
  if (version?.branch) return version.branch;
  if (repo.branch) return repo.branch;
  return LOCAL_REF;
}

// The version a repo's pages are built from: the one marked default, else
// the first, else its branch.
export function defaultVersion(repo: RepoConfig): RepoVersion {
  const ref = repoRef(repo);
  const versions = repo.versions ?? [{ label: ref, branch: ref, default: true }];
  return versions.find((v) => v.default) ?? versions[0]!;
}

// Normalises a `docsRoot` value into a path PREFIX suitable for concatenation:
// returns "" when the repo's docs are at the source root, or "<path>/" with
// no leading slash and a single trailing slash otherwise. Tolerates the
// common author shapes — empty / "/" / "docs" / "docs/" / "/docs/" — all
// produce a deterministic prefix without introducing double-slashes.
export function docsRootPrefix(docsRoot: string | undefined): string {
  const trimmed = (docsRoot ?? "").replace(/^\/+|\/+$/g, "");
  return trimmed ? `${trimmed}/` : "";
}

export function isGitHub(repo: RepoConfig): boolean {
  return repo.source !== "local";
}

// The directory holding the repo's files.
export function repoDir(repo: RepoConfig): string {
  const ctx = getBuildContext();
  if (!isGitHub(repo)) return resolve(ctx.rootDir, repo.localPath ?? `local-docs/${repo.slug}`);
  return join(ctx.sourcesDir, repo.slug);
}

// --- Files --------------------------------------------------------------------

// The file's text, or null when it doesn't exist. Paths are relative to the
// repo directory. One that leaves it reads as missing, symlinks included:
// what a docs repo can make the build read ends up on the site, so a link to
// a file of the machine (`/proc/self/environ`, with the CI secrets) must not
// be followed.
export function readSourceFile(repo: RepoConfig, path: string): Promise<string | null> {
  return readSource(repo, path, (full) => readFile(full, "utf8"));
}

// The same, as bytes: an image or a font.
export function readSourceBytes(repo: RepoConfig, path: string): Promise<Uint8Array | null> {
  return readSource(repo, path, (full) => readFile(full));
}

async function readSource<T>(
  repo: RepoConfig,
  path: string,
  read: (full: string) => Promise<T>,
): Promise<T | null> {
  // Reject absolute paths, Windows drive letters, UNC paths, backslashes, and
  // NUL bytes before touching the filesystem so `realpath()` can never initiate
  // outbound SMB/WebDAV requests or stat arbitrary host paths.
  if (
    !path ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    /^[a-zA-Z]:/.test(path)
  ) {
    return null;
  }
  try {
    const root = await realpath(repoDir(repo));
    const candidate = resolve(root, path);
    if (!isInside(root, candidate)) return null;
    const full = await realpath(candidate);
    if (!isInside(root, full)) return null;
    return await read(full);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EISDIR" || code === "ENOTDIR") return null;
    throw e;
  }
}

function isInside(root: string, path: string): boolean {
  const prefix = root.endsWith(sep) ? root : root + sep;
  return path === root || path.startsWith(prefix);
}

// The first of `paths`, in order, that exists and isn't empty.
export async function fetchFirstSourceFile(
  repo: RepoConfig,
  paths: string[],
): Promise<{ path: string; text: string } | null> {
  for (const path of paths) {
    const text = await readSourceFile(repo, path);
    if (text) return { path, text };
  }
  return null;
}

// Every file in the repo, as sorted `/`-separated paths relative to its
// directory. Skips `.git`, `node_modules`, and the active build's own output,
// client, cache, source-clone, and staging directories (important when a
// single-repo site sets `docsRoot: ""` at the project root).
export function listSourceFiles(repo: RepoConfig): Promise<string[]> {
  return memo(`files:${repo.slug}`, async () => {
    const ctx = getBuildContext();
    const root = repoDir(repo);
    const ignoredDirs = new Set(
      [ctx.outDir, ctx.clientDir, ctx.sourcesDir, ctx.cacheDir, ctx.stageDir].map((d) =>
        resolve(d),
      ),
    );
    const out: string[] = [];
    const walk = async (dir: string) => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (e.name === ".git" || e.name === "node_modules") continue;
        const full = join(dir, e.name);
        if (e.isDirectory()) {
          if (ignoredDirs.has(resolve(full))) continue;
          await walk(full);
        } else if (e.isFile()) {
          out.push(relative(root, full).split(sep).join("/"));
        }
      }
    };
    if (existsSync(root)) await walk(root);
    return out.sort();
  });
}

// --- Git ----------------------------------------------------------------------

export interface CommitInfo {
  sha: string;
  iso: string;
  author?: string;
}

function remoteUrl(repo: RepoConfig): string {
  if (!repo.owner || !repo.repo) {
    throw new Error(`Repo "${repo.slug}" is configured as github but is missing owner/repo`);
  }
  return `https://github.com/${repo.owner}/${repo.repo}.git`;
}

// Credentials for github.com passed via GIT_CONFIG_* environment variables
// (supported since git 2.31), never CLI `-c` args or remote URLs, so the
// token cannot appear in process listings (`/proc/<pid>/cmdline`), clone
// configs, or execFile error messages. Appends after any pre-existing
// GIT_CONFIG_* entries (so CI/operator security settings such as
// `protocol.file.allow` or `core.fsmonitor` are never clobbered), clearing any
// earlier extraheader before optionally setting the token.
export function authEnv(baseEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const key = "http.https://github.com/.extraheader";
  const token = baseEnv.VELLUM_GITHUB_TOKEN;
  const parsed = Number.parseInt(baseEnv.GIT_CONFIG_COUNT ?? "", 10);
  const start = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  const env: Record<string, string> = {
    GIT_CONFIG_COUNT: String(start + (token ? 2 : 1)),
    [`GIT_CONFIG_KEY_${start}`]: key,
    [`GIT_CONFIG_VALUE_${start}`]: "",
  };
  if (token) {
    const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
    env[`GIT_CONFIG_KEY_${start + 1}`] = key;
    env[`GIT_CONFIG_VALUE_${start + 1}`] = `AUTHORIZATION: basic ${basic}`;
  }
  return env;
}

// Without `cwd` (clone, ls-remote), git runs outside this repository, so
// nothing in its config applies to the docs repos.
function git(args: string[], cwd = tmpdir(), withAuth = true): Promise<string> {
  return new Promise((done, fail) => {
    execFile(
      "git",
      args,
      {
        cwd,
        maxBuffer: 256 * 1024 * 1024,
        env: { ...process.env, ...(withAuth ? authEnv() : {}), GIT_TERMINAL_PROMPT: "0" },
      },
      (err, stdout, stderr) => {
        if (err) fail(new Error(`git ${args[0]} failed: ${stderr.trim() || err.message}`));
        else done(stdout);
      },
    );
  });
}

// Clones the repo, or brings an existing clone up to the tip of its ref.
export async function syncRepo(repo: RepoConfig): Promise<void> {
  if (!isGitHub(repo)) return;
  const dir = repoDir(repo);
  const ref = safeGitRef(repo, repoRef(repo, defaultVersion(repo)));
  if (await hasClone(repo)) {
    await git(["fetch", "--quiet", "--filter=blob:none", "origin", ref], dir);
    await git(["reset", "--quiet", "--hard", "FETCH_HEAD"], dir);
  } else {
    await rm(dir, { recursive: true, force: true });
    await git([
      "clone",
      "--quiet",
      "--filter=blob:none",
      "--single-branch",
      "--branch",
      ref,
      "--",
      remoteUrl(repo),
      dir,
    ]);
  }
}

function safeGitRef(repo: RepoConfig, ref: string): string {
  if (!ref || ref.startsWith("-")) {
    throw new Error(`Repo "${repo.slug}" has an invalid git ref ${JSON.stringify(ref)}`);
  }
  return ref;
}

// Whether the repo's directory holds a clone git can use, of the repository
// the config names. A broken one (its refs lost, say) isn't one to git, which
// would take the repository above it, Vellum's, for it instead. One of
// another repository is what's left after `owner` or `repo` changed: fetching
// its origin would build the old repository's files.
export async function hasClone(repo: RepoConfig): Promise<boolean> {
  const dir = repoDir(repo);
  if (!existsSync(join(dir, ".git"))) return false;
  try {
    const top = (await git(["rev-parse", "--show-toplevel"], dir)).trim();
    if ((await realpath(top)) !== (await realpath(dir))) return false;
    const origin = (await git(["remote", "get-url", "origin"], dir)).trim();
    return origin === remoteUrl(repo);
  } catch {
    return false;
  }
}

// The commit the clone is at.
export async function headSha(repo: RepoConfig): Promise<string> {
  if (!isGitHub(repo)) return LOCAL_REF;
  return (await git(["rev-parse", "HEAD"], repoDir(repo))).trim();
}

// The commit the ref points at on GitHub, without cloning. For an annotated
// tag that's its peeled `^{}` entry: the tag's own object id never equals
// the commit `headSha` reports.
export async function remoteSha(repo: RepoConfig): Promise<string> {
  const ref = safeGitRef(repo, repoRef(repo, defaultVersion(repo)));
  const names = [`refs/heads/${ref}`, `refs/tags/${ref}^{}`, `refs/tags/${ref}`];
  const out = await git(["ls-remote", "--", remoteUrl(repo), ...names]);
  const refs = new Map<string, string>();
  for (const line of out.split(/\r?\n/)) {
    const [sha, name] = line.split(/\s+/);
    if (sha && name) refs.set(name, sha);
  }
  const sha = names.map((name) => refs.get(name)).find(Boolean);
  if (!sha) throw new Error(`${repo.owner}/${repo.repo} has no branch or tag "${ref}"`);
  return sha;
}

// Most recent commit touching a path, for "last updated". Works for both
// GitHub clones and local docs inside a git repository; returns null outside
// a git repo or when `site.lastUpdated === false`.
export async function lastCommit(repo: RepoConfig, path: string): Promise<CommitInfo | null> {
  if (getBuildContext().config?.site.lastUpdated === false) return null;
  const commits = await memo(`commits:${repo.slug}`, () => loadCommits(repo));
  return commits.get(path) ?? null;
}

// One pass over the history: the newest commit for every path. No rename
// detection, which would need the blobs a partial clone doesn't have, and no
// path quoting, which turns `指南.md` into an escaped string. Scoped to
// `docsRoot` (and the repo directory when nested in a larger git checkout)
// so large monorepos don't walk unrelated commits.
async function loadCommits(repo: RepoConfig): Promise<Map<string, CommitInfo>> {
  const dir = repoDir(repo);
  if (!existsSync(dir)) return new Map();
  let top: string;
  try {
    top = (await git(["rev-parse", "--show-toplevel"], dir, false)).trim();
  } catch {
    return new Map();
  }
  const [realTop, realDir] = await Promise.all([realpath(top), realpath(dir)]);
  if (!isInside(realTop, realDir)) return new Map();
  const relDir = relative(realTop, realDir).split(sep).join("/");
  const docsSub = docsRootPrefix(repo.docsRoot).replace(/\/$/, "");
  const scope = [relDir, docsSub].filter(Boolean).join("/");
  const args = [
    "-c",
    "core.quotePath=false",
    "log",
    "--no-renames",
    "--name-only",
    "--format=%x1e%H%x1f%aI%x1f%an",
    ...(scope ? ["--", scope] : []),
  ];
  let out: string;
  try {
    out = await git(args, realTop, false);
  } catch {
    return new Map();
  }
  const stripPrefix = relDir ? `${relDir}/` : "";
  const map = new Map<string, CommitInfo>();
  for (const record of out.split("\x1e")) {
    const [head, ...files] = record.split(/\r?\n/);
    const [sha, iso, author] = (head ?? "").split("\x1f");
    if (!sha || !iso) continue;
    for (const file of files) {
      if (!file) continue;
      if (stripPrefix && !file.startsWith(stripPrefix)) continue;
      const key = stripPrefix ? file.slice(stripPrefix.length) : file;
      if (key && !map.has(key)) map.set(key, { sha, iso, author: author || undefined });
    }
  }
  return map;
}

// The commit of the project repository, or null outside a git checkout
// (a zip download, say).
export async function appSha(dir = getBuildContext().rootDir): Promise<string | null> {
  try {
    return (await git(["rev-parse", "HEAD"], dir, false)).trim();
  } catch {
    return null;
  }
}

// Whether the project repository's working tree has no uncommitted changes (so
// `appSha()` accurately identifies the config, app code, and local docs).
export async function isWorkingTreeClean(dir = getBuildContext().rootDir): Promise<boolean> {
  try {
    const out = await git(["status", "--porcelain"], dir, false);
    return out.trim() === "";
  } catch {
    return false;
  }
}
