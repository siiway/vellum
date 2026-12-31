// Per-run build context. Replaces process-global paths (`APP_ROOT`, `DIST`,
// `.sources`, `.cache`) and module-global memoization so multiple builds,
// tests, or dev server reloads stay isolated and work from any project root.

import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { VellumConfig } from "../shared/types";

// Default project root when none is passed explicitly.
export const DEFAULT_APP_ROOT = process.cwd();

// Resolves the pre-built client shell directory shipped with `@siiway/vellum`:
//   1. `<this-dir>/client` when running from compiled `dist/index.js` / `dist/cli.js`
//   2. `<pkg>/dist/client` when running directly from source in the monorepo
//   3. `<rootDir>/dist/client` as a last fallback
export function defaultClientDir(rootDir: string): string {
  const candidates = [
    resolve(import.meta.dirname, "client"),
    resolve(import.meta.dirname, "../../dist/client"),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, ".vite", "manifest.json"))) return dir;
  }
  return join(resolve(rootDir), "dist", "client");
}

export interface BuildContext {
  // Project root where `vellum.config.*` and relative `localPath` dirs live.
  rootDir: string;
  // Output directory for the rendered static site (default: `<rootDir>/dist/site`).
  outDir: string;
  // Directory containing the pre-built client bundle (`.vite/manifest.json`
  // and `.vite/engine.json`).
  clientDir: string;
  // Directory holding partial clones of GitHub docs repos.
  sourcesDir: string;
  // Cache directory for isolated repo React package installs and Kroki SVGs.
  cacheDir: string;
  // Build state file for incremental updates.
  stateFile: string;
  // Staging directory for atomic incremental repo updates.
  stageDir: string;
  // Resolved site config, when available.
  config?: VellumConfig;
  // Run-scoped memo store (isolated per BuildContext).
  memo: Map<string, Promise<unknown>>;
  // Per-build server-side React component registry (isolated per BuildContext
  // so concurrent builds never overwrite each other's SSR components). Typed
  // opaquely so Node-only consumers of `@siiway/vellum` don't need `@types/react`.
  serverComponents: Map<string, unknown>;
}

export interface BuildContextOptions {
  rootDir: string;
  config?: VellumConfig;
  outDir?: string;
  clientDir?: string;
  sourcesDir?: string;
  cacheDir?: string;
  stateFile?: string;
  stageDir?: string;
}

export function createBuildContext(options: BuildContextOptions): BuildContext {
  const rootDir = resolve(options.rootDir);
  const distDir = join(rootDir, "dist");
  const outDir = resolve(rootDir, options.outDir ?? join(distDir, "site"));
  const clientDir = options.clientDir
    ? resolve(rootDir, options.clientDir)
    : defaultClientDir(rootDir);
  const sourcesDir = resolve(rootDir, options.sourcesDir ?? join(rootDir, ".sources"));
  const cacheDir = resolve(rootDir, options.cacheDir ?? join(rootDir, ".cache"));
  const stateFile = resolve(rootDir, options.stateFile ?? join(distDir, "state.json"));
  const stageDir = resolve(rootDir, options.stageDir ?? join(distDir, "stage"));
  return {
    rootDir,
    outDir,
    clientDir,
    sourcesDir,
    cacheDir,
    stateFile,
    stageDir,
    config: options.config,
    memo: new Map(),
    serverComponents: new Map(),
  };
}

const storage = new AsyncLocalStorage<BuildContext>();
const fallbackContext = createBuildContext({ rootDir: DEFAULT_APP_ROOT });

// Runs `fn` with `ctx` bound as the active build context for every async call
// inside it (memoization, source resolution, caches).
export function runWithBuildContext<T>(ctx: BuildContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

// Returns the active build context, or the default repository context when
// called directly from standalone scripts or unit tests.
export function getBuildContext(): BuildContext {
  return storage.getStore() ?? fallbackContext;
}
