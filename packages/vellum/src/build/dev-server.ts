// On-demand local development server with file watching and SSE live reload
// (`vellum dev`). Renders pages lazily using the pre-built client shell shipped
// with `@siiway/vellum`, with zero `wrangler` dependency.

import { watch, existsSync, type FSWatcher } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import type { BootstrapPayload, LocaleConfig, RepoConfig, VellumConfig } from "../shared/types";
import { contentKey, leanAst } from "../shared/markdown";
import {
  encodePathSegments,
  hydrationPath,
  landingPath,
  normalizeBase,
  notFoundPayloadPath,
  prependSiteBase,
  repoUrlPrefix,
} from "../shared/paths";
import { t } from "../shared/i18n";
import { readClientAssets, type ClientAssets } from "./assets";
import { CONFIG_FILENAMES, loadConfig } from "./config";
import { createBuildContext, runWithBuildContext, type BuildContext } from "./context";
import { buildPagePayload, IMAGE_MEDIA_EXTS } from "./page";
import {
  decodeSafeRequestPath,
  formatServerUrl,
  isAllowedLoopbackHostHeader,
  isAllowedLoopbackOrigin,
  isLoopbackHost,
  mimeType,
  normalizeListenHost,
  type RunningServer,
} from "./preview-server";
import { bundleReactComponents, importReactComponents, type ReactBundle } from "./react";
import { redirectPage, rootPage } from "./root-page";
import { fallbackLocale, listRepoPages, localeBase, pageRoute, stubRoute } from "./routes";
import { sanitizeSvg } from "./sanitize-svg";
import { buildSearchIndex, type IndexPage } from "./search-index";
import {
  docsRootPrefix,
  hasClone,
  isGitHub,
  readSourceBytes,
  readSourceFile,
  repoDir,
  syncRepo,
} from "./sources";
import { renderPage, type RenderOptions } from "./ssr";
import { loadVueComponents } from "./vue";

const DEV_EVENTS_SUBPATH = "/_vellum/dev-events";
const RESERVED_PUBLIC_ROOTS = new Set([
  "_vellum",
  "assets",
  "_redirects",
  "_headers",
  ".well-known",
  "robots.txt",
  "sitemap.xml",
  "404.html",
]);

export interface DevServerOptions {
  rootDir?: string;
  configPath?: string;
  clientDir?: string;
  base?: string;
  host?: string;
  port?: number;
  // Clone missing GitHub repos on startup (default: true).
  fetch?: boolean;
}

interface CustomCssEntry {
  url: string;
  file: string;
}

interface DevState {
  ctx: BuildContext;
  site: VellumConfig;
  configFile: string | null;
  assets: ClientAssets;
  clientReal: string;
  customCss: CustomCssEntry[];
  renderOpts: RenderOptions;
  reactBundles: Map<string, Promise<ReactBundle>>;
  searchCache: Map<string, Promise<string>>;
}

export async function startDevServer(options: DevServerOptions = {}): Promise<RunningServer> {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const host = normalizeListenHost(options.host);
  const requestedPort = options.port ?? 5173;
  const enforceLoopbackHost = isLoopbackHost(host);
  const explicitConfigFile = options.configPath ? resolve(rootDir, options.configPath) : null;

  const sseClients = new Set<ServerResponse>();
  const watchers: FSWatcher[] = [];
  let closed = false;
  let boundPort = requestedPort;

  let state = await initState(rootDir, options);

  // Clone any missing GitHub repos once on startup so multi-repo dev works.
  if (options.fetch !== false) {
    await runWithBuildContext(state.ctx, async () => {
      await Promise.all(
        state.site.repos.map(async (repo) => {
          if (isGitHub(repo) && !(await hasClone(repo))) {
            console.log(`[vellum] cloning ${repo.slug}...`);
            await syncRepo(repo);
          }
        }),
      );
    });
  }

  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingConfigReload = false;
  let configReloadInFlight = false;
  let reloadGen = 0;

  const scheduleReload = (reloadConfig: boolean) => {
    if (closed) return;
    pendingConfigReload = pendingConfigReload || reloadConfig;
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      const shouldReloadConfig = pendingConfigReload || configReloadInFlight;
      pendingConfigReload = false;
      if (closed) return;
      const gen = ++reloadGen;
      void (async () => {
        try {
          if (shouldReloadConfig) {
            configReloadInFlight = true;
            try {
              const nextState = await initState(rootDir, options);
              if (closed || gen !== reloadGen) return;
              state = nextState;
              rewatch();
            } finally {
              if (gen === reloadGen) configReloadInFlight = false;
            }
          } else {
            // Swap to a fresh BuildContext + caches atomically so in-flight
            // SSR requests finish cleanly against their captured snapshot and
            // stale React bundles cannot poison the new state.
            const prev = state;
            state = {
              ...prev,
              ctx: createBuildContext({
                rootDir,
                config: prev.site,
                clientDir: options.clientDir,
              }),
              reactBundles: new Map(),
              searchCache: new Map(),
            };
          }
          if (!closed && gen === reloadGen) broadcastReload();
        } catch (err) {
          console.error(`[vellum] reload failed: ${(err as Error).message}`);
        }
      })();
    }, 120);
  };

  const broadcastReload = () => {
    for (const res of [...sseClients]) {
      if (res.writableEnded || res.destroyed) {
        sseClients.delete(res);
        continue;
      }
      try {
        res.write("event: reload\ndata: 1\n\n");
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const closeWatchers = () => {
    while (watchers.length) {
      try {
        watchers.pop()!.close();
      } catch {
        // Ignore already-closed watchers.
      }
    }
  };

  const rewatch = () => {
    closeWatchers();
    if (closed) return;
    // Map directory -> recursive. Root starts non-recursive (config file only)
    // and upgrades to recursive if a single-repo site sets `docsRoot: ""`.
    const watchTargets = new Map<string, boolean>([[rootDir, false]]);
    const activeConfigFile = explicitConfigFile ?? state.configFile;
    if (activeConfigFile) {
      const cfgDir = resolve(dirname(activeConfigFile));
      if (!watchTargets.has(cfgDir)) watchTargets.set(cfgDir, false);
    }
    for (const repo of state.site.repos) {
      if (!isGitHub(repo)) {
        const dir = runWithBuildContext(state.ctx, () => repoDir(repo));
        const docs = resolve(join(dir, docsRootPrefix(repo.docsRoot)));
        if (existsSync(docs)) watchTargets.set(docs, true);
        else if (existsSync(dir)) watchTargets.set(resolve(dir), true);
      }
    }
    for (const css of state.customCss) {
      const dir = resolve(dirname(css.file));
      if (!watchTargets.has(dir)) watchTargets.set(dir, false);
    }

    const ignoredSegs = new Set([".git", "node_modules", "dist", ".cache", ".sources"]);
    for (const [dir, recursive] of watchTargets) {
      try {
        const watcher = watch(dir, { recursive }, (_event, filename) => {
          const name = filename ? String(filename).replace(/\\/g, "/") : "";
          if (!name) return;
          if (basename(name).startsWith(".vellum-config-")) return;
          const parts = name.split("/");
          if (parts.some((p) => ignoredSegs.has(p))) return;
          const changedFull = resolve(dir, name);
          const isConfig =
            (activeConfigFile !== null && changedFull === activeConfigFile) ||
            (dir === rootDir &&
              CONFIG_FILENAMES.includes(name as (typeof CONFIG_FILENAMES)[number]));
          scheduleReload(isConfig);
        });
        watcher.on("error", () => {});
        watchers.push(watcher);
      } catch {
        // Platforms without recursive fs.watch on a path degrade gracefully.
      }
    }
  };

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    if (enforceLoopbackHost && !isAllowedLoopbackHostHeader(req.headers.host)) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    const method = req.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD" });
      res.end("Method Not Allowed");
      return;
    }

    const rawUrl = req.url ?? "/";
    const pathname = decodeSafeRequestPath(rawUrl);
    if (pathname === null) {
      res.writeHead(400);
      res.end("Bad Request");
      return;
    }
    // Use WHATWG URL `.search` so non-ASCII or control bytes in query strings
    // are percent-encoded before ever reaching a `Location` redirect header.
    const rawSearch = new URL(rawUrl, "http://localhost").search;

    const current = state;
    const basePrefix = normalizeBase(current.site.site.base);
    const encodedBaseRedirect = basePrefix ? `${encodePathSegments(basePrefix)}/` : "/";

    let relPath = pathname;
    if (basePrefix) {
      if (pathname === "/" || pathname === basePrefix) {
        res.writeHead(302, { location: encodedBaseRedirect });
        res.end();
        return;
      }
      if (!pathname.startsWith(`${basePrefix}/`)) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        if (method !== "HEAD") res.end(`Not Found (site is mounted at ${basePrefix}/)`);
        else res.end();
        return;
      }
      relPath = pathname.slice(basePrefix.length);
    }

    const headOnly = method === "HEAD";

    // SSE live-reload channel.
    if (relPath === DEV_EVENTS_SUBPATH) {
      if (enforceLoopbackHost && !isAllowedLoopbackOrigin(req.headers.origin, boundPort)) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
      }
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      if (headOnly) {
        res.end();
        return;
      }
      const cleanup = () => {
        sseClients.delete(res);
      };
      res.on("error", cleanup);
      res.on("close", cleanup);
      req.on("close", cleanup);
      sseClients.add(res);
      res.write(": connected\n\n");
      return;
    }

    // Custom CSS served live from disk.
    const customMatch = current.customCss.find((c) => c.url === pathname);
    if (customMatch) {
      const css = await readFile(customMatch.file, "utf8");
      return sendText(res, css, "text/css; charset=utf-8", 200, headOnly);
    }

    // Pre-built client assets under `/assets/*`.
    if (relPath.startsWith("/assets/")) {
      const file = await safeFile(current.clientReal, join(current.clientReal, relPath.slice(1)));
      if (file) {
        const buf = await readFile(file);
        return sendBytes(res, buf, mimeType(file), 200, headOnly);
      }
    }

    await runWithBuildContext(current.ctx, async () => {
      // Dynamic `/_vellum/...` routes.
      if (relPath.startsWith("/_vellum/")) {
        await handleInternalRoute(current, relPath, res, headOnly);
        return;
      }

      // Local root-mounted `public/` files (strictly contained in `{docsRoot}/public/`).
      if (await tryServeRootPublic(current.site, relPath, res, headOnly)) {
        return;
      }

      // Unprefixed multi-repo URL redirect (e.g. `/prism`, `/search`, `/languages`)
      // when every locale carries a prefix — matches `_redirects`.
      const localeRedirect = matchUnprefixedLocaleRedirect(current.site, relPath, rawSearch);
      if (localeRedirect) {
        res.writeHead(302, { location: localeRedirect });
        res.end();
        return;
      }

      // Markdown alternate endpoint (`/{page}.md`).
      if (relPath.endsWith(".md")) {
        const mdTarget = relPath === "/index.md" ? "/" : relPath.slice(0, -".md".length);
        const built = await renderRoute(current, mdTarget);
        if (built?.markdown !== undefined) {
          return sendText(res, built.markdown, "text/markdown; charset=utf-8", 200, headOnly);
        }
        return sendNotFound(current, relPath, res, headOnly);
      }

      // Normalize `/index.html` and `/foo/index.html` to clean routes.
      const pagePath =
        relPath === "/index.html"
          ? "/"
          : relPath.endsWith("/index.html")
            ? relPath.slice(0, -"/index.html".length)
            : relPath;

      // Root locale picker when every locale has a URL prefix.
      if (pagePath === "/" && current.site.site.locales.every((l) => l.prefix)) {
        return sendText(res, rootPage(current.site), "text/html; charset=utf-8", 200, headOnly);
      }

      // Landing-page redirects.
      const redirectTarget = matchLandingRedirect(current.site, pagePath);
      if (redirectTarget) {
        return sendText(
          res,
          redirectPage(current.site.site.title, redirectTarget),
          "text/html; charset=utf-8",
          200,
          headOnly,
        );
      }

      // HTML page (docs, search, languages).
      const built = await renderRoute(current, pagePath);
      if (built) {
        return sendText(res, built.html, "text/html; charset=utf-8", 200, headOnly);
      }

      return sendNotFound(current, pagePath, res, headOnly);
    });
  };

  const server = createServer((req, res) => {
    void handler(req, res).catch((err) => {
      console.error(`[vellum] request error (${req.url}):`, err);
      if (res.headersSent) {
        res.end();
        return;
      }
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      if ((req.method ?? "GET") === "HEAD") res.end();
      else res.end((err as Error).stack ?? (err as Error).message ?? "Internal Server Error");
    });
  });

  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(requestedPort, host, () => {
      server.off("error", fail);
      done();
    });
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : requestedPort;
  boundPort = port;
  // Start file watchers only after listen() succeeds so EADDRINUSE never leaks FDs.
  rewatch();
  const basePrefix = normalizeBase(state.site.site.base);
  const url = formatServerUrl(host, port, basePrefix);

  return {
    server,
    url,
    host,
    port,
    close: async () => {
      closed = true;
      if (reloadTimer) {
        clearTimeout(reloadTimer);
        reloadTimer = null;
      }
      closeWatchers();
      for (const client of [...sseClients]) {
        try {
          client.end();
        } catch {
          // Ignore closed socket.
        }
      }
      sseClients.clear();
      await new Promise<void>((done, fail) => {
        server.close((err) => (err ? fail(err) : done()));
        server.closeAllConnections?.();
      });
    },
  };
}

async function initState(rootDir: string, options: DevServerOptions): Promise<DevState> {
  const loaded = await loadConfig(rootDir, options.configPath);
  const site: VellumConfig =
    options.base !== undefined
      ? {
          ...loaded.config,
          site: {
            ...loaded.config.site,
            base: normalizeBase(options.base) ? `${normalizeBase(options.base)}/` : undefined,
          },
        }
      : loaded.config;
  const ctx = createBuildContext({
    rootDir,
    config: site,
    clientDir: options.clientDir,
  });
  const assets = await readClientAssets(ctx.clientDir, site.site.base);
  const clientReal = await realpath(ctx.clientDir);
  const rootReal = await realpath(rootDir);

  const customCss: CustomCssEntry[] = [];
  const rootPrefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep;
  for (let i = 0; i < (site.site.customCss?.length ?? 0); i++) {
    const rel = site.site.customCss![i]!;
    const full = await realpath(resolve(rootReal, rel));
    if (full !== rootReal && !full.startsWith(rootPrefix)) {
      throw new Error(`site.customCss entry ${JSON.stringify(rel)} escapes the project root`);
    }
    customCss.push({
      url: prependSiteBase(`/assets/custom-dev-${i}.css`, site.site.base),
      file: full,
    });
  }

  const eventsUrl = prependSiteBase(DEV_EVENTS_SUBPATH, site.site.base);
  const extraHead = `<script>(function(){try{var es=new EventSource(${JSON.stringify(eventsUrl)});es.addEventListener("reload",function(){location.reload();});}catch(e){}})();</script>`;

  const renderOpts: RenderOptions = {
    assets,
    origin: null,
    ...(customCss.length ? { customCss: customCss.map((c) => c.url) } : {}),
    extraHead,
  };

  return {
    ctx,
    site,
    configFile: loaded.configPath ? resolve(loaded.configPath) : null,
    assets,
    clientReal,
    customCss,
    renderOpts,
    reactBundles: new Map(),
    searchCache: new Map(),
  };
}

async function getReactBundle(state: DevState, repo: RepoConfig): Promise<ReactBundle> {
  let pending = state.reactBundles.get(repo.slug);
  if (!pending) {
    pending = bundleReactComponents(repo, state.assets, state.site.site.base)
      .then((bundle) => {
        importReactComponents(repo, bundle);
        return bundle;
      })
      .catch((err) => {
        state.reactBundles.delete(repo.slug);
        state.ctx.memo.delete(`react-bundle:${repo.slug}`);
        throw err;
      });
    state.reactBundles.set(repo.slug, pending);
  }
  return pending;
}

async function handleInternalRoute(
  state: DevState,
  relPath: string,
  res: ServerResponse,
  headOnly: boolean,
): Promise<void> {
  // `/_vellum/pages/{page}.json`
  if (relPath.startsWith("/_vellum/pages/") && relPath.endsWith(".json")) {
    const pageKey = relPath.slice("/_vellum/pages/".length, -".json".length);
    const routePath = pageKey === "index" ? "/" : `/${pageKey}`;
    const built = await renderRoute(state, routePath);
    if (!built) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    return sendText(res, built.payloadJson, "application/json; charset=utf-8", 200, headOnly);
  }

  // `/_vellum/hydrate/{page}.json`
  if (relPath.startsWith("/_vellum/hydrate/") && relPath.endsWith(".json")) {
    const pageKey = relPath.slice("/_vellum/hydrate/".length, -".json".length);
    const routePath = pageKey === "index" ? "/" : `/${pageKey}`;
    const built = await renderRoute(state, routePath);
    if (!built) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    return sendText(res, built.hydrateJson, "application/json; charset=utf-8", 200, headOnly);
  }

  // `/_vellum/404/{locale}.json`
  if (relPath.startsWith("/_vellum/404/") && relPath.endsWith(".json")) {
    const code = relPath.slice("/_vellum/404/".length, -".json".length);
    const locale =
      state.site.site.locales.find((l) => l.code === code) ?? state.site.site.locales[0]!;
    const nf = buildNotFound(state, locale);
    return sendText(res, nf.hydrateJson, "application/json; charset=utf-8", 200, headOnly);
  }

  // `/_vellum/search/{locale}/{repo}.json`
  if (relPath.startsWith("/_vellum/search/") && relPath.endsWith(".json")) {
    const parts = relPath.slice("/_vellum/search/".length, -".json".length).split("/");
    if (parts.length !== 2) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const [localeCode, repoSlug] = parts;
    const repo = state.site.repos.find((r) => r.slug === repoSlug);
    const locale = state.site.site.locales.find((l) => l.code === localeCode);
    if (!repo || !locale) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const key = `${locale.code}:${repo.slug}`;
    let cached = state.searchCache.get(key);
    if (!cached) {
      cached = buildRepoSearchJson(state, repo, locale).catch((err) => {
        state.searchCache.delete(key);
        throw err;
      });
      state.searchCache.set(key, cached);
    }
    const json = await cached;
    return sendText(res, json, "application/json; charset=utf-8", 200, headOnly);
  }

  // `/_vellum/media/{repo}/{file...}`
  if (relPath.startsWith("/_vellum/media/")) {
    const rest = relPath.slice("/_vellum/media/".length);
    const slash = rest.indexOf("/");
    if (slash > 0) {
      const repoSlug = rest.slice(0, slash);
      const mediaRel = rest.slice(slash + 1);
      const repo = state.site.repos.find((r) => r.slug === repoSlug);
      const ext = extname(mediaRel).toLowerCase();
      if (
        repo &&
        mediaRel &&
        !mediaRel.startsWith("/") &&
        !mediaRel.startsWith("\\") &&
        !/^[a-zA-Z]:/.test(mediaRel) &&
        IMAGE_MEDIA_EXTS.has(ext)
      ) {
        // Non-root `public/` references map to `{docsRoot}public/...`, while
        // relative images from pages (including `../public/...` above docsRoot)
        // map directly to `mediaRel`; try docsRoot first then fall back.
        const candidates = mediaRel.startsWith("public/")
          ? [`${docsRootPrefix(repo.docsRoot)}${mediaRel}`, mediaRel]
          : [mediaRel];
        let bytes: Uint8Array | null = null;
        for (const srcPath of new Set(candidates)) {
          bytes = await readSourceBytes(repo, srcPath);
          if (bytes) break;
        }
        if (bytes) {
          if (ext === ".svg") {
            const clean = sanitizeSvg(new TextDecoder().decode(bytes), {
              allowForeignObject: false,
              allowStyle: true,
            });
            if (!clean) {
              res.writeHead(404);
              res.end("Not Found");
              return;
            }
            return sendText(res, clean, "image/svg+xml", 200, headOnly);
          }
          return sendBytes(res, bytes, mimeType(mediaRel), 200, headOnly);
        }
      }
    }
  }

  // `/_vellum/react/{repo}/{file}`
  if (relPath.startsWith("/_vellum/react/")) {
    const rest = relPath.slice("/_vellum/react/".length);
    const slash = rest.indexOf("/");
    if (slash > 0) {
      const repoSlug = rest.slice(0, slash);
      const file = rest.slice(slash + 1);
      const repo = state.site.repos.find((r) => r.slug === repoSlug);
      if (repo) {
        const bundle = await getReactBundle(state, repo);
        const content = bundle.files.get(file);
        if (content !== undefined) {
          return typeof content === "string"
            ? sendText(res, content, mimeType(file), 200, headOnly)
            : sendBytes(res, content, mimeType(file), 200, headOnly);
        }
      }
    }
  }

  // `/_vellum/vue/{repo}/{Name}.vue`
  if (relPath.startsWith("/_vellum/vue/") && relPath.endsWith(".vue")) {
    const rest = relPath.slice("/_vellum/vue/".length, -".vue".length);
    const slash = rest.indexOf("/");
    if (slash > 0) {
      const repoSlug = rest.slice(0, slash);
      const name = rest.slice(slash + 1);
      const repo = state.site.repos.find((r) => r.slug === repoSlug);
      if (repo && /^[\w-]+$/.test(name)) {
        const comps = await loadVueComponents(repo);
        const found = comps.find((c) => c.name === name);
        if (found) {
          const source = await readSourceFile(repo, found.path);
          if (source !== null) {
            return sendText(res, source, "text/plain; charset=utf-8", 200, headOnly);
          }
        }
      }
    }
  }

  res.writeHead(404);
  res.end("Not Found");
}

// Serves files strictly inside `{repoDir}/{docsRoot}/public/` so symlinks
// inside `docs/public/` cannot escape into the surrounding project root.
async function tryServeRootPublic(
  site: VellumConfig,
  relPath: string,
  res: ServerResponse,
  headOnly: boolean,
): Promise<boolean> {
  const trimmed = relPath.replace(/^\/+/, "");
  if (!trimmed) return false;
  const top = trimmed.split("/")[0]!.toLowerCase();
  if (RESERVED_PUBLIC_ROOTS.has(top)) return false;
  for (const repo of site.repos) {
    if (!repo.mountAtRoot || isGitHub(repo)) continue;
    const publicDir = join(repoDir(repo), docsRootPrefix(repo.docsRoot), "public");
    if (!existsSync(publicDir)) continue;
    let publicReal: string;
    try {
      publicReal = await realpath(publicDir);
    } catch {
      continue;
    }
    const file = await safeFile(publicReal, join(publicReal, trimmed));
    if (file) {
      // Re-check reserved top-level names against the canonical resolved path
      // so Windows trailing-dot, trailing-space, ADS, or 8.3 short-name
      // aliases cannot serve reserved paths like `robots.txt` or `404.html`.
      const resolvedTop = relative(publicReal, file).split(sep)[0]?.toLowerCase() ?? "";
      if (RESERVED_PUBLIC_ROOTS.has(resolvedTop)) return false;
      const bytes = await readFile(file);
      sendBytes(res, bytes, mimeType(file), 200, headOnly);
      return true;
    }
  }
  return false;
}

interface RenderedDevPage {
  html: string;
  payloadJson: string;
  hydrateJson: string;
  markdown?: string;
}

function resolveIncomingLocale(
  site: VellumConfig,
  relPath: string,
): { locale: LocaleConfig; rest: string[] } | null {
  const parts = relPath
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter(Boolean);
  const { locales } = site.site;
  const mountedSlugs = new Set(site.repos.filter((r) => !r.mountAtRoot).map((r) => r.slug));

  if (parts[0]) {
    const exact = locales.find((l) => l.prefix && l.prefix === parts[0]);
    if (exact) return { locale: exact, rest: parts.slice(1) };
    if (!mountedSlugs.has(parts[0])) {
      const byCode = locales.find((l) => l.prefix && l.code === parts[0]);
      if (byCode) return { locale: byCode, rest: parts.slice(1) };
    }
  }
  const unprefixed = locales.find((l) => !l.prefix);
  if (unprefixed) return { locale: unprefixed, rest: parts };
  return null;
}

// Redirects unprefixed multi-repo paths (`/prism`, `/search`, `/languages`) to
// the default locale when every configured locale has a URL prefix, matching
// `_redirects` in production static builds.
function matchUnprefixedLocaleRedirect(
  site: VellumConfig,
  relPath: string,
  rawSearch: string,
): string | null {
  if (!site.site.locales.every((l) => l.prefix)) return null;
  if (relPath === "/" || relPath === "/index.html") return null;
  const stripped = relPath.replace(/^\/+|\/+$/g, "");
  const first = stripped.split("/")[0] ?? "";
  if (!first) return null;
  const firstBase = first.endsWith(".md") ? first.slice(0, -".md".length) : first;
  const mountedSlugs = new Set(site.repos.filter((r) => !r.mountAtRoot).map((r) => r.slug));
  if (firstBase !== "search" && firstBase !== "languages" && !mountedSlugs.has(firstBase)) {
    return null;
  }
  const def =
    site.site.locales.find((l) => l.code === site.site.defaultLocale) ?? site.site.locales[0]!;
  const target = prependSiteBase(`/${def.prefix}${relPath}`, site.site.base);
  return `${encodePathSegments(target)}${rawSearch}`;
}

function matchLandingRedirect(site: VellumConfig, relPath: string): string | null {
  const matched = resolveIncomingLocale(site, relPath);
  if (!matched) return null;
  const { locale, rest } = matched;
  const base = localeBase(locale);
  const homeRepo = site.repos.find((r) => r.slug === site.site.homepageRepo);
  if (rest.length === 0) {
    const landing = landingPath(homeRepo);
    if (!landing || !homeRepo) return null;
    return prependSiteBase(
      `${base}${repoUrlPrefix(homeRepo)}/${landing}`.replace(/\/+/g, "/"),
      site.site.base,
    );
  }
  if (rest.length === 1) {
    const repo = site.repos.find((r) => !r.mountAtRoot && r.slug === rest[0]);
    const landing = landingPath(repo);
    if (repo && landing) {
      return prependSiteBase(
        `${base}${repoUrlPrefix(repo)}/${landing}`.replace(/\/+/g, "/"),
        site.site.base,
      );
    }
  }
  return null;
}

async function renderRoute(state: DevState, relPath: string): Promise<RenderedDevPage | null> {
  const { site, renderOpts } = state;
  const siteBase = site.site.base;
  const matched = resolveIncomingLocale(site, relPath);
  if (!matched) return null;
  const { locale, rest } = matched;

  // Shell pages (`/{prefix}/search`, `/{prefix}/languages`).
  if (rest.length === 1 && (rest[0] === "search" || rest[0] === "languages")) {
    const layout = rest[0];
    const multiRepo = site.repos.filter((r) => !r.excludeFromSearch).length > 1;
    const title = t(locale.code, layout === "search" ? "ui.search" : "ui.languages.title");
    const description = t(
      locale.code,
      layout === "search"
        ? multiRepo
          ? "ui.search.fullPageSubtitle"
          : "ui.search.fullPageSubtitleSingle"
        : "ui.languages.subtitle",
    );
    const canonicalUrl = prependSiteBase(`${localeBase(locale)}/${layout}`, siteBase);
    const payload: BootstrapPayload = {
      config: site,
      route: stubRoute(locale, layout, canonicalUrl),
      sidebar: [],
      initialTheme: "light",
      client: state.assets.id,
      page: {
        ast: { blocks: [] },
        meta: { title, description, frontmatter: { layout }, outline: [] },
      },
    };
    return finishDevPage(payload, renderOpts, siteBase);
  }

  // Match repo + pagePath.
  let repo: RepoConfig | undefined;
  let pagePath: string;
  if (rest.length === 0) {
    repo = site.repos.find((r) => r.slug === site.site.homepageRepo) ?? site.repos[0];
    pagePath = "index";
  } else {
    const bySlug = site.repos.find((r) => !r.mountAtRoot && r.slug === rest[0]);
    if (bySlug) {
      repo = bySlug;
      pagePath = rest.slice(1).join("/") || "index";
    } else {
      repo = site.repos.find((r) => r.mountAtRoot);
      pagePath = rest.join("/");
    }
  }
  if (!repo) return null;

  // Validate against `listRepoPages()` (memoized per BuildContext) so dev
  // matches `buildSite()` 1:1: blocks excluded paths (`_drafts/`, case-variant
  // `PUBLIC/*.md`), suppressed `landingPage` index/README aliases, cross-locale
  // directory bleed (`/en-US/zh/guide`), and duplicate `/guide/index` routes.
  const pages = await listRepoPages(site, repo);
  const hasOwn = (pages[locale.code] ?? []).includes(pagePath);
  const sourceLocale = hasOwn
    ? undefined
    : fallbackLocale(site, (code) => (pages[code] ?? []).includes(pagePath))?.code;
  if (!hasOwn && !sourceLocale) return null;

  const react = await getReactBundle(state, repo);
  const route = pageRoute(site, repo, locale, pagePath);
  const built = await buildPagePayload(site, route, react, sourceLocale);
  if (!built.found) return null;

  const payload: BootstrapPayload = { ...built.payload, client: state.assets.id };
  return finishDevPage(payload, renderOpts, siteBase, built.markdown);
}

function finishDevPage(
  payload: BootstrapPayload,
  opts: RenderOptions,
  siteBase?: string,
  markdown?: string,
): RenderedDevPage {
  const payloadJson = JSON.stringify(payload);
  const hydration = {
    url: hydrationPath(payload.route.canonicalUrl, siteBase),
    build: contentKey(payloadJson),
  };
  const html = renderPage(payload, hydration, opts);
  const hydratePayload: BootstrapPayload = {
    ...payload,
    build: hydration.build,
    page: { ...payload.page, ast: leanAst(payload.page.ast) },
  };
  return {
    html,
    payloadJson,
    hydrateJson: JSON.stringify(hydratePayload),
    markdown,
  };
}

function buildNotFound(state: DevState, locale: LocaleConfig) {
  const { site, renderOpts } = state;
  const siteBase = site.site.base;
  const title = t(locale.code, "ui.notFound.title");
  const message = t(locale.code, "ui.notFound.message");
  const homeUrl = prependSiteBase(localeBase(locale) || "/", siteBase);
  const payload: BootstrapPayload = {
    config: site,
    route: stubRoute(locale, "index", homeUrl),
    sidebar: [],
    initialTheme: "light",
    client: state.assets.id,
    error: {
      status: 404,
      title,
      message,
      suggestions: site.repos
        .filter((repo) => !repo.excludeFromSearch)
        .slice(0, 5)
        .map((repo) => ({
          text: repo.displayName,
          link: pageRoute(site, repo, locale, "index").canonicalUrl,
        })),
    },
    page: {
      ast: { blocks: [] },
      meta: { title, description: message, frontmatter: {}, outline: [] },
    },
  };
  const hydration = {
    url: notFoundPayloadPath(locale.code, siteBase),
    build: contentKey(JSON.stringify(payload)),
  };
  const html = renderPage(payload, hydration, renderOpts);
  const hydrateJson = JSON.stringify({
    ...payload,
    build: hydration.build,
    page: { ...payload.page, ast: leanAst(payload.page.ast) },
  });
  return { html, hydrateJson };
}

function sendNotFound(state: DevState, relPath: string, res: ServerResponse, headOnly: boolean) {
  const { locales, defaultLocale } = state.site.site;
  const matched = resolveIncomingLocale(state.site, relPath);
  const locale = matched?.locale ?? locales.find((l) => l.code === defaultLocale) ?? locales[0]!;
  const nf = buildNotFound(state, locale);
  sendText(res, nf.html, "text/html; charset=utf-8", 404, headOnly);
}

async function buildRepoSearchJson(
  state: DevState,
  repo: RepoConfig,
  locale: LocaleConfig,
): Promise<string> {
  const { site } = state;
  const pages = await listRepoPages(site, repo);
  const react = await getReactBundle(state, repo);
  const ownSet = new Set(pages[locale.code] ?? []);
  const allPaths = [...new Set(Object.values(pages).flat())].sort();
  const docs: IndexPage[] = [];
  for (const pagePath of allPaths) {
    const isFallback = !ownSet.has(pagePath);
    const sourceCode = isFallback
      ? fallbackLocale(site, (code) => (pages[code] ?? []).includes(pagePath))?.code
      : undefined;
    if (isFallback && !sourceCode) continue;
    const route = pageRoute(site, repo, locale, pagePath);
    const built = await buildPagePayload(site, route, react, sourceCode);
    if (!built.found) continue;
    docs.push({
      url: route.canonicalUrl,
      path: built.sourcePath,
      raw: built.source,
      fallback: isFallback,
    });
  }
  return JSON.stringify(buildSearchIndex(docs, repo.displayName));
}

async function safeFile(rootReal: string, candidate: string): Promise<string | null> {
  try {
    const resolved = await realpath(candidate);
    const prefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep;
    if (resolved !== rootReal && !resolved.startsWith(prefix)) return null;
    const info = await stat(resolved);
    return info.isFile() ? resolved : null;
  } catch {
    return null;
  }
}

function sendText(
  res: ServerResponse,
  body: string,
  contentType: string,
  status: number,
  headOnly: boolean,
): void {
  const bytes = Buffer.from(body, "utf8");
  sendBytes(res, bytes, contentType, status, headOnly);
}

function sendBytes(
  res: ServerResponse,
  bytes: Uint8Array,
  contentType: string,
  status: number,
  headOnly: boolean,
): void {
  res.writeHead(status, {
    "content-type": contentType,
    "content-length": String(bytes.byteLength),
    "cache-control": "no-store",
  });
  if (headOnly) res.end();
  else res.end(bytes);
}
