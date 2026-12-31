// `@siiway/vellum` CLI: `vellum <dev|build|update|preview|init> [root] [options]`

import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { initProject } from "./build/init";
import { normalizeBase } from "./shared/paths";

// React's production build, as the client gets. Set before any render.
if (!process.env.NODE_ENV) process.env.NODE_ENV = "production";

interface ParsedArgs {
  command: string | null;
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const valueFlags = new Set(["config", "c", "out", "o", "base", "client", "host", "port", "p"]);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq >= 0) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        if (key.startsWith("no-")) {
          flags[key.slice(3)] = false;
        } else if (valueFlags.has(key) && i + 1 < argv.length && !argv[i + 1]!.startsWith("-")) {
          flags[key] = argv[++i]!;
        } else {
          flags[key] = true;
        }
      }
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      const eq = arg.indexOf("=");
      if (eq >= 0) {
        flags[arg.slice(1, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(1);
        if (valueFlags.has(key) && i + 1 < argv.length && !argv[i + 1]!.startsWith("-")) {
          flags[key] = argv[++i]!;
        } else {
          flags[key] = true;
        }
      }
      continue;
    }
    positional.push(arg);
  }

  const command = positional.length ? positional.shift()! : null;
  return { command, positional, flags };
}

function strFlag(flags: Record<string, string | boolean>, ...names: string[]): string | undefined {
  for (const name of names) {
    const val = flags[name];
    if (typeof val === "string") return val;
    if (val === true) {
      throw new Error(`Flag --${name} requires a value`);
    }
  }
  return undefined;
}

function numFlag(flags: Record<string, string | boolean>, ...names: string[]): number | undefined {
  const raw = strFlag(flags, ...names);
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid port: ${JSON.stringify(raw)}`);
  }
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    throw new Error(`Invalid port: ${JSON.stringify(raw)}`);
  }
  return n;
}

function readVersion(): string {
  const candidates = [
    resolve(import.meta.dirname, "../package.json"),
    resolve(import.meta.dirname, "../../package.json"),
  ];
  for (const file of candidates) {
    try {
      const pkg = JSON.parse(readFileSync(file, "utf8")) as { name?: string; version?: string };
      if (pkg.name === "@siiway/vellum" && pkg.version) return pkg.version;
    } catch {
      // Try next candidate.
    }
  }
  return "0.0.0";
}

function printHelp(): void {
  console.log(`vellum v${readVersion()} — static documentation generator

Usage:
  vellum dev [root] [options]      Start local dev server with live reload
  vellum build [root] [options]    Build static site into dist/site
  vellum update [root] [options]   Incrementally re-render changed GitHub repos
  vellum preview [root] [options]  Preview the built site locally
  vellum init [dir] [--force]      Scaffold a starter documentation site

Options:
  -c, --config <path>   Path to vellum.config.{ts,mts,mjs,js,json}
  -o, --out <dir>       Output directory (default: dist/site)
  --base <path>         Override site.base subpath (e.g. /my-repo/)
  --client <dir>        Override pre-built client bundle directory
  --no-fetch            Skip fetching GitHub repos (reuse existing .sources/)
  -p, --port <port>     Port for dev (default: 5173) or preview (default: 4173)
  --host [host]         Host to bind (default: 127.0.0.1; bare --host binds 0.0.0.0)
  -v, --version         Show version
  -h, --help            Show help`);
}

function reportGitHubOutput(changed: boolean): void {
  const out = process.env.GITHUB_OUTPUT;
  if (out) appendFileSync(out, `changed=${changed}\n`);
}

async function main(): Promise<void> {
  const { command, positional, flags } = parseArgs(process.argv.slice(2));
  if (flags.v || flags.version) {
    console.log(readVersion());
    return;
  }
  if (!command || flags.h || flags.help || command === "help") {
    printHelp();
    return;
  }

  const rootDir = resolve(positional[0] ?? process.cwd());
  const configPath = strFlag(flags, "config", "c");
  const outDir = strFlag(flags, "out", "o");
  const base = strFlag(flags, "base");
  const clientDir = strFlag(flags, "client");
  const host =
    flags.host === true
      ? "0.0.0.0"
      : typeof flags.host === "string"
        ? (() => {
            const trimmed = flags.host.trim();
            if (!trimmed) throw new Error(`Invalid host: ${JSON.stringify(flags.host)}`);
            return trimmed;
          })()
        : undefined;
  const port = numFlag(flags, "port", "p");

  if (command === "init") {
    const res = await initProject({ rootDir, force: Boolean(flags.force) });
    for (const file of res.created) console.log(`[vellum] created ${file}`);
    for (const file of res.skipped) console.log(`[vellum] skipped ${file} (already exists)`);
    console.log("\nNext steps:\n  npx vellum dev\n  npx vellum build\n");
    return;
  }

  if (command === "build") {
    const normalized = base !== undefined ? normalizeBase(base) : undefined;
    const { buildSite, loadConfig } = await import("./index");
    let config;
    if (base !== undefined) {
      const loaded = await loadConfig(rootDir, configPath);
      config = {
        ...loaded.config,
        site: { ...loaded.config.site, base: normalized ? `${normalized}/` : undefined },
      };
    }
    await buildSite({
      fetch: flags.fetch !== false,
      rootDir,
      configPath,
      config,
      outDir,
      clientDir,
    });
    console.log(`[vellum] built site in ${resolve(rootDir, outDir ?? "dist/site")}`);
    return;
  }

  if (command === "update") {
    const normalized = base !== undefined ? normalizeBase(base) : undefined;
    const { buildSite, loadConfig, updateSite } = await import("./index");
    let config;
    if (base !== undefined) {
      const loaded = await loadConfig(rootDir, configPath);
      config = {
        ...loaded.config,
        site: { ...loaded.config.site, base: normalized ? `${normalized}/` : undefined },
      };
    }
    const result = await updateSite({ rootDir, configPath, config, outDir, clientDir });
    if (result) {
      const { changed, failed } = result;
      console.log(
        changed.length ? `[vellum] updated: ${changed.join(", ")}` : "[vellum] nothing changed",
      );
      reportGitHubOutput(changed.length > 0);
      if (failed.length) {
        console.error(`[vellum] failed: ${failed.join(", ")}`);
        process.exitCode = 1;
      }
    } else {
      console.log("[vellum] no up-to-date last build to update, building everything");
      await buildSite({ fetch: true, rootDir, configPath, config, outDir, clientDir });
      reportGitHubOutput(true);
    }
    return;
  }

  if (command === "dev") {
    if (base !== undefined) normalizeBase(base);
    const { startDevServer } = await import("./index");
    const running = await startDevServer({
      rootDir,
      configPath,
      clientDir,
      base,
      host,
      port,
      fetch: flags.fetch !== false,
    });
    console.log(`[vellum] dev server running at ${running.url}`);
    const shutdown = () => {
      void running
        .close()
        .catch(() => {})
        .finally(() => process.exit(0));
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    return;
  }

  if (command === "preview") {
    if (base !== undefined) normalizeBase(base);
    const { startPreviewServer } = await import("./index");
    const running = await startPreviewServer({
      rootDir,
      configPath,
      outDir,
      base,
      host,
      port,
    });
    console.log(`[vellum] preview server running at ${running.url}`);
    const shutdown = () => {
      void running
        .close()
        .catch(() => {})
        .finally(() => process.exit(0));
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    return;
  }

  console.error(`Unknown command: ${command}\n`);
  printHelp();
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(`[vellum] ${(err as Error).message}`);
  process.exit(1);
});
