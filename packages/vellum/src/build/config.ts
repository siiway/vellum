// Config discovery, loading, and single-repo normalization.
//
// Looks for `vellum.config.{ts,mts,mjs,js,json}` in `rootDir`. TypeScript
// configs are bundled with esbuild so they run identically under Node 22+ and
// Bun without requiring a TS loader. When no config file exists (or `repos`
// is omitted), Vellum runs in zero-config single-repo mode with clean root
// URLs (`/` and `/getting-started`).

import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build, type Plugin } from "esbuild";
import type { LocaleConfig, RepoConfig, VellumConfig, VellumUserConfig } from "../shared/types";
import { normalizeBase } from "../shared/paths";

export const CONFIG_FILENAMES = [
  "vellum.config.ts",
  "vellum.config.mts",
  "vellum.config.mjs",
  "vellum.config.js",
  "vellum.config.json",
] as const;

export interface LoadedConfig {
  config: VellumConfig;
  configPath: string | null;
}

// Finds the first `vellum.config.*` file in `rootDir`, or null when running
// zero-config.
export function findConfigFile(rootDir: string): string | null {
  const root = resolve(rootDir);
  for (const name of CONFIG_FILENAMES) {
    const candidate = join(root, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

// Loads and resolves the Vellum config for `rootDir`. When `explicitPath` is
// passed, fails if it does not exist; otherwise falls back to zero-config
// single-repo defaults when no config file is present.
export async function loadConfig(rootDir: string, explicitPath?: string): Promise<LoadedConfig> {
  const root = resolve(rootDir);
  const configPath = explicitPath ? resolve(root, explicitPath) : findConfigFile(root);
  if (explicitPath && (!configPath || !existsSync(configPath))) {
    throw new Error(`Config file not found: ${configPath}`);
  }
  if (!configPath) {
    return { config: await resolveConfig({}, root), configPath: null };
  }
  const raw = await importConfigFile(configPath);
  const userConfig = typeof raw === "function" ? await raw() : raw;
  if (!userConfig || typeof userConfig !== "object" || Array.isArray(userConfig)) {
    throw new Error(`Config file ${configPath} must export an object (or defineConfig({...}))`);
  }
  return {
    config: await resolveConfig(userConfig as VellumUserConfig, root),
    configPath,
  };
}

// Bundles `.ts`/`.mts`/`.mjs`/`.js` configs with esbuild into a temporary ESM
// file and imports it. Shims `@siiway/vellum` / `vellum` so `defineConfig()`
// works even when invoked via `npx`/`bunx` without a local `node_modules`.
async function importConfigFile(filePath: string): Promise<unknown> {
  if (extname(filePath).toLowerCase() === ".json") {
    return JSON.parse(await readFile(filePath, "utf8")) as unknown;
  }
  const shimPlugin: Plugin = {
    name: "vellum-config-shim",
    setup(b) {
      b.onResolve({ filter: /^(?:@siiway\/)?vellum$/ }, (args) => ({
        path: args.path,
        namespace: "vellum-config-shim",
      }));
      b.onLoad({ filter: /.*/, namespace: "vellum-config-shim" }, () => ({
        contents: "export function defineConfig(c) { return c; }\n",
        loader: "js",
      }));
    },
  };
  const result = await build({
    entryPoints: [filePath],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "node22",
    packages: "external",
    plugins: [shimPlugin],
    logLevel: "silent",
  });
  const code = result.outputFiles[0]?.text;
  if (!code) throw new Error(`Failed to bundle config file ${filePath}`);
  const tempName = `.vellum-config-${randomBytes(8).toString("hex")}.mjs`;
  // Write beside `filePath` so external package imports resolve from the
  // project's `node_modules` and `import.meta.dirname` matches the config dir;
  // fall back to `tmpdir()` only if the project directory is not writable.
  let tempFile = join(dirname(filePath), tempName);
  try {
    await writeFile(tempFile, code, "utf8");
  } catch {
    tempFile = join(tmpdir(), tempName);
    await writeFile(tempFile, code, "utf8");
  }
  try {
    const mod = (await import(pathToFileURL(tempFile).href)) as { default?: unknown };
    return mod.default ?? mod;
  } finally {
    await rm(tempFile, { force: true });
  }
}

// Normalizes a `VellumUserConfig` (zero-config, single-repo, or multi-repo)
// into a complete `VellumConfig`.
export async function resolveConfig(
  user: VellumUserConfig,
  rootDir: string,
): Promise<VellumConfig> {
  const root = resolve(rootDir);
  const { base: rawBase, ...restSite } = user.site ?? {};

  // Validate and normalize `site.base` (throws on invalid values).
  const normalizedBase = normalizeBase(rawBase);
  const base = normalizedBase ? `${normalizedBase}/` : undefined;

  const title = restSite.title?.trim() || (await inferSiteTitle(root));

  const locales: LocaleConfig[] =
    restSite.locales && restSite.locales.length > 0
      ? restSite.locales.map((l) => ({
          code: l.code,
          label: l.label || l.code,
          prefix: (l.prefix ?? "").replace(/^\/+|\/+$/g, ""),
        }))
      : [{ code: "en", label: "English", prefix: "" }];

  const defaultLocale =
    restSite.defaultLocale && locales.some((l) => l.code === restSite.defaultLocale)
      ? restSite.defaultLocale
      : locales[0]!.code;

  const hasExplicitRepos = Array.isArray(user.repos) && user.repos.length > 0;
  let repos: RepoConfig[];
  let homepageRepo: string;

  if (hasExplicitRepos) {
    repos = user.repos!.map((r) => ({ ...r }));
    homepageRepo = restSite.homepageRepo ?? repos[0]!.slug;
  } else {
    // Single-repo mode: infer `docs/` if present, otherwise project root.
    const docsRoot = user.docsRoot !== undefined ? user.docsRoot : detectDocsRoot(root);
    const singleRepo: RepoConfig = {
      slug: "docs",
      source: "local",
      localPath: ".",
      docsRoot,
      displayName: title,
      description: restSite.tagline,
      logo: restSite.logo,
      editLinkPattern: user.editLinkPattern,
      localeDirs: user.localeDirs,
      landingPage: user.landingPage,
      hideInBrand: true,
      mountAtRoot: true,
      sidebar: user.sidebar,
      nav: user.nav,
    };
    repos = [singleRepo];
    homepageRepo = restSite.homepageRepo ?? singleRepo.slug;
  }

  // Multi-repo sites keep the historical Cloudflare preset by default;
  // single-repo sites default to host-agnostic static output.
  const host = user.host ?? (hasExplicitRepos ? "cloudflare" : "static");

  return {
    site: {
      ...restSite,
      title,
      ...(base ? { base } : {}),
      homepageRepo,
      defaultLocale,
      locales,
    },
    repos,
    ...(user.nav ? { nav: user.nav } : {}),
    host,
    ...(user.diagrams ? { diagrams: user.diagrams } : {}),
  };
}

function detectDocsRoot(rootDir: string): string {
  const docsDir = join(rootDir, "docs");
  try {
    if (existsSync(docsDir) && statSync(docsDir).isDirectory()) return "docs";
  } catch {
    // Fall back to root.
  }
  return "";
}

async function inferSiteTitle(rootDir: string): Promise<string> {
  try {
    const pkg = JSON.parse(await readFile(join(rootDir, "package.json"), "utf8")) as {
      name?: unknown;
    };
    if (typeof pkg.name === "string" && pkg.name.trim()) {
      return pkg.name.trim();
    }
  } catch {
    // No package.json.
  }
  return basename(rootDir) || "Documentation";
}
