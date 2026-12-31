// Local static HTTP preview server for built Vellum output (`vellum preview`).
// Handles clean URLs (`/guide/intro` -> `guide/intro/index.html`), `site.base`
// subpath mounting, and nearest localized `404.html` resolution without
// requiring `wrangler` or any external server package.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { encodePathSegments, normalizeBase } from "../shared/paths";
import { loadConfig } from "./config";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".md": "text/markdown; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".vue": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

export function mimeType(filePath: string): string {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
}

// Normalizes a bind host for `net.Server.listen()`: defaults omitted host to
// `"127.0.0.1"`, rejects empty/whitespace values, and strips brackets from
// IPv6 literals like `"[::1]"` -> `"::1"`.
export function normalizeListenHost(host: string | undefined): string {
  if (host === undefined) return "127.0.0.1";
  const trimmed = host.trim();
  if (!trimmed) throw new Error(`Invalid host: ${JSON.stringify(host)}`);
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1);
    if (!inner) throw new Error(`Invalid host: ${JSON.stringify(host)}`);
    return inner;
  }
  return trimmed;
}

// Guards loopback-bound dev/preview servers against DNS rebinding attacks:
// rejects any `Host` header whose hostname is not loopback (`localhost`,
// `127.0.0.1`, `[::1]`).
export function isAllowedLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader || hostHeader.includes("@") || hostHeader.includes("/")) return false;
  try {
    const parsed = new URL(`http://${hostHeader}`);
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    ) {
      return false;
    }
    const h = parsed.hostname.toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
  } catch {
    return false;
  }
}

// Validates an optional `Origin` header on loopback SSE/dev endpoints so an
// arbitrary origin cannot attach to local dev events.
export function isAllowedLoopbackOrigin(
  originHeader: string | undefined,
  expectedPort: number,
): boolean {
  if (!originHeader) return true;
  try {
    const parsed = new URL(originHeader);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const h = parsed.hostname.toLowerCase();
    if (h !== "localhost" && h !== "127.0.0.1" && h !== "[::1]") return false;
    const originPort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    return originPort === String(expectedPort);
  } catch {
    return false;
  }
}

// Decodes and validates a raw HTTP request target, rejecting malformed percent
// encoding, NUL bytes, backslashes, and `..` traversal segments both before
// and after WHATWG URL parsing.
export function decodeSafeRequestPath(rawUrl: string): string | null {
  if (!rawUrl.startsWith("/") || rawUrl.startsWith("//")) return null;
  try {
    const rawPath = rawUrl.split(/[?#]/)[0] ?? "/";
    const decodedRaw = decodeURIComponent(rawPath);
    if (
      decodedRaw.startsWith("//") ||
      decodedRaw.includes("\0") ||
      decodedRaw.includes("\\") ||
      decodedRaw.split("/").includes("..")
    ) {
      return null;
    }
    const parsed = new URL(rawUrl, "http://localhost");
    if (parsed.origin !== "http://localhost") return null;
    const pathname = decodeURIComponent(parsed.pathname);
    if (
      pathname.startsWith("//") ||
      pathname.includes("\0") ||
      pathname.includes("\\") ||
      pathname.split("/").includes("..")
    ) {
      return null;
    }
    return pathname;
  } catch {
    return null;
  }
}

export function formatServerUrl(host: string, port: number, basePrefix: string): string {
  const displayHost =
    host === "0.0.0.0" || host === "::"
      ? "localhost"
      : host.includes(":") && !host.startsWith("[")
        ? `[${host}]`
        : host;
  const encodedBase = basePrefix ? `${encodePathSegments(basePrefix)}/` : "/";
  return `http://${displayHost}:${port}${encodedBase}`;
}

export interface PreviewServerOptions {
  rootDir?: string;
  outDir?: string;
  configPath?: string;
  base?: string;
  host?: string;
  port?: number;
}

export interface RunningServer {
  server: Server;
  url: string;
  host: string;
  port: number;
  close: () => Promise<void>;
}

export async function startPreviewServer(
  options: PreviewServerOptions = {},
): Promise<RunningServer> {
  const rootDir = resolve(options.rootDir ?? process.cwd());
  const outDir = resolve(rootDir, options.outDir ?? join("dist", "site"));
  let base = options.base;
  if (base === undefined) {
    if (options.configPath) {
      const loaded = await loadConfig(rootDir, options.configPath);
      base = loaded.config.site.base;
    } else {
      try {
        const loaded = await loadConfig(rootDir);
        base = loaded.config.site.base;
      } catch (err) {
        console.warn(
          `[vellum] ignoring unreadable config during preview: ${(err as Error).message}`,
        );
        base = undefined;
      }
    }
  }
  const basePrefix = normalizeBase(base);
  const encodedBaseRedirect = basePrefix ? `${encodePathSegments(basePrefix)}/` : "/";
  const outReal = await realpath(outDir);
  const host = normalizeListenHost(options.host);
  const requestedPort = options.port ?? 4173;
  const enforceLoopbackHost = isLoopbackHost(host);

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
    const pathname = decodeSafeRequestPath(req.url ?? "/");
    if (pathname === null) {
      res.writeHead(400);
      res.end("Bad Request");
      return;
    }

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

    const clean = relPath.replace(/^\/+/, "").replace(/\/+$/, "");
    const candidates = clean
      ? [join(outReal, clean), join(outReal, clean, "index.html")]
      : [join(outReal, "index.html")];

    for (const candidate of candidates) {
      const file = await safeFile(outReal, candidate);
      if (file) {
        await sendFile(res, file, 200, method === "HEAD");
        return;
      }
    }

    // Nearest localized 404.html walking up from the requested directory.
    const segments = clean ? clean.split("/") : [];
    for (let i = segments.length; i >= 0; i--) {
      const candidate = join(outReal, ...segments.slice(0, i), "404.html");
      const file = await safeFile(outReal, candidate);
      if (file) {
        await sendFile(res, file, 404, method === "HEAD");
        return;
      }
    }

    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    if (method !== "HEAD") res.end("404 Not Found");
    else res.end();
  };

  const server = createServer((req, res) => {
    void handler(req, res).catch((err) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      if ((req.method ?? "GET") === "HEAD") res.end();
      else res.end((err as Error).message || "Internal Server Error");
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
  const url = formatServerUrl(host, port, basePrefix);

  return {
    server,
    url,
    host,
    port,
    close: () =>
      new Promise<void>((done, fail) => {
        server.close((err) => (err ? fail(err) : done()));
        server.closeAllConnections?.();
      }),
  };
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

async function sendFile(
  res: ServerResponse,
  filePath: string,
  status: number,
  headOnly: boolean,
): Promise<void> {
  const data = await readFile(filePath);
  res.writeHead(status, {
    "content-type": mimeType(filePath),
    "content-length": String(data.byteLength),
    "cache-control": "no-cache",
  });
  if (headOnly) res.end();
  else res.end(data);
}
