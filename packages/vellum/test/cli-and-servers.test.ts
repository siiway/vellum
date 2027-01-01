import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { initProject } from "../src/build/init";
import { buildSite } from "../src/build/site";
import {
  decodeSafeRequestPath,
  formatServerUrl,
  isAllowedLoopbackHostHeader,
  normalizeListenHost,
  startPreviewServer,
} from "../src/build/preview-server";
import { readSourceBytes } from "../src/build/sources";
import { startDevServer } from "../src/build/dev-server";

const PKG_DIR = resolve(import.meta.dirname, "..");
const CLIENT_DIR = join(PKG_DIR, "dist", "client");
const CLI_PATH = join(PKG_DIR, "dist", "cli.js");
const PKG_VERSION = (
  JSON.parse(readFileSync(join(PKG_DIR, "package.json"), "utf8")) as { version: string }
).version;

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function rawGet(
  port: number,
  rawPath: string,
  headers?: Record<string, string>,
  method = "GET",
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}> {
  return new Promise((done, fail) => {
    const req = httpRequest(
      { hostname: "127.0.0.1", port, path: rawPath, method, headers },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => done({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", fail);
    req.end();
  });
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("initProject", () => {
  it("scaffolds starter files, skips existing files by default, and overwrites with --force", async () => {
    const dir = makeTempDir("vellum-init-");

    const first = await initProject({ rootDir: dir });
    assert.deepEqual(first.created.sort(), [
      "docs/guide/getting-started.md",
      "docs/index.md",
      "vellum.config.ts",
    ]);
    assert.deepEqual(first.skipped, []);
    assert.ok(readFileSync(join(dir, "vellum.config.ts"), "utf8").includes("defineConfig"));

    writeFileSync(join(dir, "docs/index.md"), "# Custom Content\n", "utf8");
    const second = await initProject({ rootDir: dir });
    assert.deepEqual(second.created, []);
    assert.equal(second.skipped.length, 3);
    assert.equal(readFileSync(join(dir, "docs/index.md"), "utf8"), "# Custom Content\n");

    const forced = await initProject({ rootDir: dir, force: true });
    assert.equal(forced.created.length, 3);
    assert.ok(readFileSync(join(dir, "docs/index.md"), "utf8").includes("layout: home"));
  });
});

describe("startPreviewServer", () => {
  it("serves clean URLs, HEAD requests, localized 404s, base mounts, and blocks traversal", async () => {
    const dir = makeTempDir("vellum-preview-");
    const outDir = join(dir, "dist", "site");
    mkdirSync(join(outDir, "guide", "intro"), { recursive: true });
    mkdirSync(join(outDir, "zh"), { recursive: true });
    writeFileSync(join(dir, "secret.txt"), "TOP-SECRET", "utf8");
    writeFileSync(join(outDir, "index.html"), "<h1>Home</h1>", "utf8");
    writeFileSync(join(outDir, "guide", "intro", "index.html"), "<h1>Intro</h1>", "utf8");
    writeFileSync(join(outDir, "404.html"), "<h1>EN 404</h1>", "utf8");
    writeFileSync(join(outDir, "zh", "404.html"), "<h1>ZH 404</h1>", "utf8");

    const srv = await startPreviewServer({ rootDir: dir, outDir, port: 0, base: "/docs/" });
    try {
      // Base redirects: `/` and `/docs` -> `/docs/`
      const rootRedir = await fetch(`http://127.0.0.1:${srv.port}/`, { redirect: "manual" });
      assert.equal(rootRedir.status, 302);
      assert.equal(rootRedir.headers.get("location"), "/docs/");

      const noSlash = await fetch(`http://127.0.0.1:${srv.port}/docs`, { redirect: "manual" });
      assert.equal(noSlash.status, 302);
      assert.equal(noSlash.headers.get("location"), "/docs/");

      // Outside base -> 404
      const outside = await fetch(`http://127.0.0.1:${srv.port}/other`);
      assert.equal(outside.status, 404);

      // Clean URLs & HEAD
      const home = await fetch(`http://127.0.0.1:${srv.port}/docs/`);
      assert.equal(home.status, 200);
      assert.equal(await home.text(), "<h1>Home</h1>");

      const intro = await fetch(`http://127.0.0.1:${srv.port}/docs/guide/intro`);
      assert.equal(intro.status, 200);
      assert.equal(await intro.text(), "<h1>Intro</h1>");

      const head = await fetch(`http://127.0.0.1:${srv.port}/docs/guide/intro`, {
        method: "HEAD",
      });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), "");

      const post = await fetch(`http://127.0.0.1:${srv.port}/docs/`, { method: "POST" });
      assert.equal(post.status, 405);

      // Nearest localized 404
      const zh404 = await fetch(`http://127.0.0.1:${srv.port}/docs/zh/missing/page`);
      assert.equal(zh404.status, 404);
      assert.equal(await zh404.text(), "<h1>ZH 404</h1>");

      const en404 = await fetch(`http://127.0.0.1:${srv.port}/docs/nope`);
      assert.equal(en404.status, 404);
      assert.equal(await en404.text(), "<h1>EN 404</h1>");

      // Path traversal and malformed URI rejection (raw wire request bypasses
      // WHATWG fetch() client-side dot-segment normalization).
      const trav = await rawGet(srv.port, "/docs/%2e%2e/%2e%2e/secret.txt");
      assert.equal(trav.status, 400);
      assert.ok(!trav.body.includes("TOP-SECRET"));

      const badUri = await rawGet(srv.port, "/docs/%E0%A4%A");
      assert.equal(badUri.status, 400);

      // DNS rebinding Host header guard on loopback
      const rebind = await rawGet(srv.port, "/docs/", { host: `evil.example:${srv.port}` });
      assert.equal(rebind.status, 403);
    } finally {
      await srv.close();
    }

    // Explicit --config error must propagate rather than silently falling back.
    await assert.rejects(
      startPreviewServer({ rootDir: dir, outDir, configPath: "does-not-exist.ts", port: 0 }),
    );

    // Non-ASCII site.base must percent-encode Location headers cleanly without throwing.
    const unicodeSrv = await startPreviewServer({ rootDir: dir, outDir, port: 0, base: "/文档/" });
    try {
      const redir = await rawGet(unicodeSrv.port, "/");
      assert.equal(redir.status, 302);
      assert.equal(redir.headers.location, "/%E6%96%87%E6%A1%A3/");
    } finally {
      await unicodeSrv.close();
    }

    // IPv6 host URL formatting, listen host normalization & strict Host / request-target parsing
    assert.equal(formatServerUrl("::1", 4173, ""), "http://[::1]:4173/");
    assert.equal(formatServerUrl("::", 4173, "/docs"), "http://localhost:4173/docs/");
    assert.equal(normalizeListenHost(undefined), "127.0.0.1");
    assert.equal(normalizeListenHost("[::1]"), "::1");
    assert.throws(() => normalizeListenHost(""));
    assert.throws(() => normalizeListenHost("   "));
    assert.equal(decodeSafeRequestPath("//docs/guide"), null);
    assert.equal(decodeSafeRequestPath("http://evil.example/secret"), null);
    assert.equal(isAllowedLoopbackHostHeader("localhost?evil.example"), false);
    assert.equal(isAllowedLoopbackHostHeader("localhost#evil.example"), false);
    assert.equal(isAllowedLoopbackHostHeader("@localhost:5173"), false);
    assert.equal(isAllowedLoopbackHostHeader("localhost:5173/foo"), false);
    assert.equal(isAllowedLoopbackHostHeader("127.0.0.1:5173"), true);
    assert.equal(isAllowedLoopbackHostHeader("[::1]:5173"), true);

    // Pre-containment guard in readSourceBytes: UNC, absolute, and drive-letter
    // paths must return null immediately without invoking realpath().
    const dummyRepo = {
      slug: "docs",
      source: "local" as const,
      localPath: dir,
      docsRoot: "",
      displayName: "Docs",
    };
    assert.equal(await readSourceBytes(dummyRepo, "//127.0.0.1/share/x.png"), null);
    assert.equal(await readSourceBytes(dummyRepo, "/etc/passwd"), null);
    assert.equal(await readSourceBytes(dummyRepo, "C:/Windows/win.ini"), null);
  });
});

describe("startDevServer", () => {
  it("renders pages on demand, serves payloads/search/media/customCss/React components, and rejects traversal", async () => {
    const dir = makeTempDir("vellum-dev-");
    mkdirSync(join(dir, "docs", "components"), { recursive: true });
    mkdirSync(join(dir, "docs", "public"), { recursive: true });
    mkdirSync(join(dir, "docs", "_drafts"), { recursive: true });
    mkdirSync(join(dir, "styles"), { recursive: true });

    writeFileSync(join(dir, "secret.txt"), "ROOT-SECRET", "utf8");
    writeFileSync(join(dir, "docs", "_drafts", "secret.md"), "# Secret Draft\n", "utf8");
    writeFileSync(join(dir, "docs", "public", "secret-doc.md"), "# Excluded Public MD\n", "utf8");
    writeFileSync(join(dir, "styles", "custom.css"), "body { --dev-css: 1; }\n", "utf8");
    writeFileSync(join(dir, "docs", "public", "robots-note.txt"), "public-ok", "utf8");
    let hasPublicSymlink = false;
    try {
      symlinkSync(join(dir, "secret.txt"), join(dir, "docs", "public", "leak.txt"));
      hasPublicSymlink = true;
    } catch {
      // Symlink creation may require Developer Mode on some Windows hosts.
    }
    writeFileSync(
      join(dir, "docs", "diagram.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="10" height="10" onload="alert(2)"/></svg>',
      "utf8",
    );
    writeFileSync(
      join(dir, "docs", "vellum.json"),
      JSON.stringify({ components: { HelloWidget: "components/HelloWidget.tsx" } }),
      "utf8",
    );
    writeFileSync(
      join(dir, "docs", "components", "HelloWidget.tsx"),
      `import { usePage } from "@siiway/vellum/client";
export default function HelloWidget() {
  const page = usePage();
  return <div data-widget="hello">Widget:{page.title}</div>;
}
`,
      "utf8",
    );
    writeFileSync(
      join(dir, "vellum.config.ts"),
      `import { defineConfig } from "@siiway/vellum";
export default defineConfig({
  site: {
    title: "Dev Test",
    base: "/sub/",
    customCss: ["styles/custom.css"],
  },
});
`,
      "utf8",
    );
    writeFileSync(
      join(dir, "docs", "index.md"),
      `# Dev Home\n\n![Diagram](./diagram.svg)\n\n<HelloWidget />\n`,
      "utf8",
    );

    const srv = await startDevServer({
      rootDir: dir,
      clientDir: CLIENT_DIR,
      port: 0,
      fetch: false,
    });
    try {
      // Base redirect
      const redir = await fetch(`http://127.0.0.1:${srv.port}/`, { redirect: "manual" });
      assert.equal(redir.status, 302);
      assert.equal(redir.headers.get("location"), "/sub/");

      // SSR HTML with live-reload SSE hook + custom React component SSR
      const htmlRes = await fetch(`http://127.0.0.1:${srv.port}/sub/`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.ok(html.includes("Dev Home"));
      assert.ok(html.includes("/sub/_vellum/dev-events"));
      assert.ok(html.replace(/<!--\s*-->/g, "").includes("Widget:Dev Home"));
      assert.ok(html.includes("/sub/assets/custom-dev-0.css"));

      // Custom CSS served live
      const cssRes = await fetch(`http://127.0.0.1:${srv.port}/sub/assets/custom-dev-0.css`);
      assert.equal(cssRes.status, 200);
      assert.ok((await cssRes.text()).includes("--dev-css: 1"));

      // Hydration & full page JSON + Markdown + search index
      const hydRes = await fetch(`http://127.0.0.1:${srv.port}/sub/_vellum/hydrate/index.json`);
      assert.equal(hydRes.status, 200);
      const hyd = (await hydRes.json()) as { page: { meta: { title: string } } };
      assert.equal(hyd.page.meta.title, "Dev Home");

      const mdRes = await fetch(`http://127.0.0.1:${srv.port}/sub/index.md`);
      assert.equal(mdRes.status, 200);
      assert.ok((await mdRes.text()).includes("Dev Home"));

      const searchRes = await fetch(`http://127.0.0.1:${srv.port}/sub/_vellum/search/en/docs.json`);
      assert.equal(searchRes.status, 200);
      assert.ok((await searchRes.text()).includes("Dev Home"));

      // Bundled React component module
      const compRes = await fetch(
        `http://127.0.0.1:${srv.port}/sub/_vellum/react/docs/HelloWidget.js`,
      );
      assert.equal(compRes.status, 200);
      assert.ok((await compRes.text()).includes("data-widget"));

      // Root public/ file
      const pubRes = await fetch(`http://127.0.0.1:${srv.port}/sub/robots-note.txt`);
      assert.equal(pubRes.status, 200);
      assert.equal(await pubRes.text(), "public-ok");

      // Relative SVG media sanitized (`docs/diagram.svg` under repo slug `docs`)
      const svgRes = await fetch(
        `http://127.0.0.1:${srv.port}/sub/_vellum/media/docs/docs/diagram.svg`,
      );
      assert.equal(svgRes.status, 200);
      const svg = await svgRes.text();
      assert.ok(svg.includes("<rect"));
      assert.ok(!svg.includes("<script"));
      assert.ok(!svg.includes("onload"));

      // 404 & traversal rejection
      const nfRes = await fetch(`http://127.0.0.1:${srv.port}/sub/does-not-exist`);
      assert.equal(nfRes.status, 404);

      const travRes = await rawGet(srv.port, "/sub/%2e%2e/vellum.config.ts");
      assert.equal(travRes.status, 400);
      assert.ok(!travRes.body.includes("defineConfig"));

      // Excluded `_drafts/`, case-variant `PUBLIC/*.md`, and extra search segments must 404
      const draftHtml = await fetch(`http://127.0.0.1:${srv.port}/sub/_drafts/secret`);
      assert.equal(draftHtml.status, 404);
      const draftMd = await fetch(`http://127.0.0.1:${srv.port}/sub/_drafts/secret.md`);
      assert.equal(draftMd.status, 404);
      const pubCaseMd = await fetch(`http://127.0.0.1:${srv.port}/sub/PUBLIC/secret-doc`);
      assert.equal(pubCaseMd.status, 404);
      const extraSearch = await fetch(
        `http://127.0.0.1:${srv.port}/sub/_vellum/search/en/docs/extra.json`,
      );
      assert.equal(extraSearch.status, 404);

      // Symlink inside docs/public/ pointing to project root must not leak
      if (hasPublicSymlink) {
        const leakRes = await fetch(`http://127.0.0.1:${srv.port}/sub/leak.txt`);
        assert.equal(leakRes.status, 404);
        assert.ok(!(await leakRes.text()).includes("ROOT-SECRET"));
      }

      // DNS rebinding Host guard & SSE Origin guard + HEAD /_vellum/dev-events
      const rebindRes = await rawGet(srv.port, "/sub/", { host: `evil.example:${srv.port}` });
      assert.equal(rebindRes.status, 403);

      const sseBadOrigin = await rawGet(srv.port, "/sub/_vellum/dev-events", {
        origin: "http://evil.example",
      });
      assert.equal(sseBadOrigin.status, 403);

      // UNC / absolute media path injection must be rejected with 404 (never
      // passed to realpath() to trigger outbound SMB on Windows).
      const uncRes = await rawGet(
        srv.port,
        "/sub/_vellum/media/docs///127.0.0.1/nonexistent-share/x.png",
      );
      assert.equal(uncRes.status, 404);
      const driveRes = await rawGet(srv.port, "/sub/_vellum/media/docs/C:/Windows/x.png");
      assert.equal(driveRes.status, 404);

      const sseHead = await rawGet(srv.port, "/sub/_vellum/dev-events", undefined, "HEAD");
      assert.equal(sseHead.status, 200);
      assert.equal(sseHead.body, "");
    } finally {
      await srv.close();
    }
  });
});

describe("compiled CLI under Node and Bun", () => {
  it(
    "runs init and build end-to-end under Node 22+ with custom React component, Shiki, MathJax, and SVG sanitization",
    { timeout: 30_000 },
    async () => {
      if (!existsSync(CLI_PATH)) {
        // Allow running unit tests before `build:pkg`; CI runs `build:pkg` first.
        return;
      }

      const nodeVersion = execFileSync("node", [CLI_PATH, "--version"], {
        encoding: "utf8",
      }).trim();
      assert.equal(nodeVersion, PKG_VERSION);

      const bunVersion = execFileSync("bun", [CLI_PATH, "--version"], { encoding: "utf8" }).trim();
      assert.equal(bunVersion, PKG_VERSION);

      // Invalid --base, empty --port, and empty --host flags rejected cleanly.
      assert.throws(() => {
        execFileSync("node", [CLI_PATH, "build", "--base", "https://evil.example"], {
          stdio: "pipe",
        });
      });
      assert.throws(() => {
        execFileSync("node", [CLI_PATH, "preview", "--port="], {
          stdio: "pipe",
        });
      });
      assert.throws(() => {
        execFileSync("node", [CLI_PATH, "preview", "--host="], {
          stdio: "pipe",
        });
      });

      const dir = makeTempDir("vellum-node-cli-");
      execFileSync("node", [CLI_PATH, "init", dir], { encoding: "utf8" });

      // Add a React component using FluentUI + `@siiway/vellum/client`, math,
      // code highlighting, and an SVG with an embedded script to exercise the
      // full Node CJS interop path.
      mkdirSync(join(dir, "docs", "components"), { recursive: true });
      writeFileSync(
        join(dir, "docs", "vellum.json"),
        JSON.stringify({ components: { NodeBadge: "components/NodeBadge.tsx" } }),
        "utf8",
      );
      writeFileSync(
        join(dir, "docs", "components", "NodeBadge.tsx"),
        `import { Badge } from "@fluentui/react-components";
import { usePage } from "@siiway/vellum/client";
export default function NodeBadge() {
  const page = usePage();
  return <Badge appearance="filled">NodeSSR:{page.title}</Badge>;
}
`,
        "utf8",
      );
      writeFileSync(
        join(dir, "docs", "pic.svg"),
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><circle r="5"/></svg>',
        "utf8",
      );
      writeFileSync(
        join(dir, "docs", "guide", "getting-started.md"),
        `# Getting Started

Inline math: $E = mc^2$.

\`\`\`ts
export const answer: number = 42;
\`\`\`

![Pic](../pic.svg)

<NodeBadge />
`,
        "utf8",
      );

      execFileSync("node", [CLI_PATH, "build", dir, "--base", "/demo/"], {
        encoding: "utf8",
        stdio: "pipe",
      });

      const outDir = join(dir, "dist", "site");
      const pageHtml = readFileSync(join(outDir, "guide", "getting-started", "index.html"), "utf8");
      assert.ok(pageHtml.replace(/<!--\s*-->/g, "").includes("NodeSSR:Getting Started"));
      assert.ok(pageHtml.includes("mjx-container"));
      assert.ok(pageHtml.includes("shiki"));
      assert.ok(pageHtml.includes("/demo/_vellum/media/docs/docs/pic.svg"));

      const builtSvg = readFileSync(
        join(outDir, "_vellum", "media", "docs", "docs", "pic.svg"),
        "utf8",
      );
      assert.ok(builtSvg.includes("<circle"));
      assert.ok(!builtSvg.includes("<script"));

      // Verify programmatic `buildSite` also works against the same directory.
      await buildSite({ fetch: false, rootDir: dir, clientDir: CLIENT_DIR });
      assert.ok(existsSync(join(outDir, "index.html")));
    },
  );
});
