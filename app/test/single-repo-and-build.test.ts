import { describe, it } from "node:test";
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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, resolveConfig } from "../src/build/config";
import { createBuildContext, runWithBuildContext } from "../src/build/context";
import { resolveKrokiBase } from "../src/build/markdown/diagrams";
import { buildHeaders } from "../src/build/headers";
import { memo } from "../src/build/memo";
import { buildRedirects } from "../src/build/redirects";
import { rootPage } from "../src/build/root-page";
import { buildSite } from "../src/build/site";
import { buildSitemap } from "../src/build/sitemap";
import { sanitizeSvg } from "../src/build/sanitize-svg";
import { lastCommit } from "../src/build/sources";
import {
  canonicalHref,
  localizeConfigHref,
  normalizeBase,
  payloadPath,
  prependSiteBase,
  stripSiteBase,
  withSiteBase,
} from "../src/shared/paths";
import type { VellumConfig } from "../src/shared/types";

function makeTempProject(files: Record<string, string | Uint8Array>): string {
  const dir = mkdtempSync(join(tmpdir(), "vellum-site-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

// Writes a minimal fake Vite client build so full `buildSite` integration tests
// run without invoking Vite.
function writeFakeClient(clientDir: string): void {
  mkdirSync(join(clientDir, ".vite"), { recursive: true });
  mkdirSync(join(clientDir, "assets"), { recursive: true });
  writeFileSync(join(clientDir, "assets", "vellum.test.js"), "console.log('vellum');\n");
  writeFileSync(join(clientDir, "assets", "vellum.test.css"), "body{}\n");
  writeFileSync(
    join(clientDir, ".vite", "manifest.json"),
    JSON.stringify({
      "src/web/hydrate.tsx": {
        file: "assets/vellum.test.js",
        isEntry: true,
        css: ["assets/vellum.test.css"],
      },
    }),
  );
  writeFileSync(
    join(clientDir, ".vite", "engine.json"),
    JSON.stringify({ modules: {}, loaders: [], defaults: [] }),
  );
}

describe("site.base path normalization", () => {
  it("normalizes, prepends, and strips subpath bases cleanly", () => {
    assert.equal(normalizeBase(undefined), "");
    assert.equal(normalizeBase("/"), "");
    assert.equal(normalizeBase("/my-repo/"), "/my-repo");
    assert.equal(normalizeBase("docs/v2/"), "/docs/v2");

    assert.equal(withSiteBase("/", "/my-repo/"), "/my-repo/");
    assert.equal(withSiteBase("/guide/intro", "/my-repo/"), "/my-repo/guide/intro");
    assert.equal(withSiteBase("/my-repo/guide/intro", "/my-repo/"), "/my-repo/guide/intro");
    assert.equal(withSiteBase("https://example.com", "/my-repo/"), "https://example.com");

    // `prependSiteBase` unconditionally prepends so route segments matching
    // `site.base` (`/api` under base `/api/`) are never dropped.
    assert.equal(prependSiteBase("/api", "/api/"), "/api/api");
    assert.equal(prependSiteBase("/api/auth", "/api/"), "/api/api/auth");
    assert.equal(prependSiteBase("/", "/api/"), "/api/");

    assert.equal(stripSiteBase("/my-repo/", "/my-repo/"), "/");
    assert.equal(stripSiteBase("/my-repo", "/my-repo/"), "/");
    assert.equal(stripSiteBase("/my-repo/guide/intro", "/my-repo/"), "/guide/intro");

    assert.equal(
      payloadPath("/my-repo/guide/intro", "/my-repo/"),
      "/my-repo/_vellum/pages/guide/intro.json",
    );
    assert.equal(payloadPath("/my-repo/", "/my-repo/"), "/my-repo/_vellum/pages/index.json");
  });

  it("rejects invalid site.base values", () => {
    assert.throws(() => normalizeBase("https://evil.example/docs"));
    assert.throws(() => normalizeBase("//evil.example/docs"));
    assert.throws(() => normalizeBase("/docs/../escape"));
    assert.throws(() => normalizeBase("/docs?q=1"));
    assert.throws(() => normalizeBase('/docs"onload=alert(1)'));
    assert.throws(() => normalizeBase("/docs\nX-Injected: 1"));
    assert.throws(() => normalizeBase("/docs with space"));
  });
});

describe("config loader & single-repo normalization", () => {
  it("infers zero-config single-repo settings from package.json and docs/", async () => {
    const dir = makeTempProject({
      "package.json": JSON.stringify({ name: "my-cool-lib" }),
      "docs/index.md": "# Welcome\n",
    });
    try {
      const { config, configPath } = await loadConfig(dir);
      assert.equal(configPath, null);
      assert.equal(config.site.title, "my-cool-lib");
      assert.equal(config.site.defaultLocale, "en");
      assert.deepEqual(config.site.locales, [{ code: "en", label: "English", prefix: "" }]);
      assert.equal(config.host, "static");
      assert.equal(config.repos.length, 1);
      assert.equal(config.repos[0]?.docsRoot, "docs");
      assert.equal(config.repos[0]?.mountAtRoot, true);
      assert.equal(config.repos[0]?.hideInBrand, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads vellum.config.ts with defineConfig() across Node and Bun", async () => {
    const dir = makeTempProject({
      "vellum.config.ts": [
        'import { defineConfig } from "@siiway/vellum";',
        "export default defineConfig({",
        '  site: { title: "TS Docs", base: "/ts-docs/" },',
        '  docsRoot: "pages",',
        '  nav: [{ text: "Guide", link: "/guide" }],',
        "});",
      ].join("\n"),
      "pages/index.md": "# Home\n",
    });
    try {
      const { config, configPath } = await loadConfig(dir);
      assert.ok(configPath?.endsWith("vellum.config.ts"));
      assert.equal(config.site.title, "TS Docs");
      assert.equal(config.site.base, "/ts-docs/");
      assert.equal(config.repos[0]?.docsRoot, "pages");
      assert.equal(config.repos[0]?.mountAtRoot, true);
      assert.equal(config.nav?.[0]?.link, "/guide");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("canonicalizes links in single-repo and subpath-base configs", async () => {
    const cfg: VellumConfig = await resolveConfig(
      {
        site: {
          title: "Subpath Docs",
          base: "/my-repo/",
          locales: [
            { code: "en", label: "English", prefix: "" },
            { code: "zh", label: "中文", prefix: "zh" },
          ],
        },
      },
      tmpdir(),
    );
    assert.equal(canonicalHref("/", cfg, "en"), "/my-repo/");
    assert.equal(canonicalHref("/guide/intro", cfg, "en"), "/my-repo/guide/intro");
    assert.equal(canonicalHref("/zh/guide/intro", cfg, "en"), "/my-repo/zh/guide/intro");
    assert.equal(canonicalHref("/my-repo/guide/intro", cfg, "en"), "/my-repo/guide/intro");
    // In single-repo mode, `/docs` and `/docs/intro` are ordinary pages, NOT
    // aliases for the site root.
    assert.equal(canonicalHref("/docs", cfg, "en"), "/my-repo/docs");
    assert.equal(canonicalHref("/docs/intro", cfg, "en"), "/my-repo/docs/intro");
    // Config nav links localize to the reader's active locale.
    assert.equal(localizeConfigHref("/guide/intro", cfg, "zh"), "/my-repo/zh/guide/intro");
    assert.equal(localizeConfigHref("/guide/intro", cfg, "en"), "/my-repo/guide/intro");
    // Root "/" base normalizes away cleanly instead of lingering on config.site.base.
    const rootCfg = await resolveConfig({ site: { title: "Root", base: "/" } }, tmpdir());
    assert.equal(rootCfg.site.base, undefined);
  });
});

describe("BuildContext memo isolation & Kroki privacy defaults", () => {
  it("isolates memoized values across separate BuildContexts", async () => {
    const a = createBuildContext({ rootDir: tmpdir() });
    const b = createBuildContext({ rootDir: tmpdir() });
    const valA = await runWithBuildContext(a, () => memo("k", async () => "from-A"));
    const valB = await runWithBuildContext(b, () => memo("k", async () => "from-B"));
    assert.equal(valA, "from-A");
    assert.equal(valB, "from-B");
  });

  it("keeps Kroki disabled by default unless configured or VELLUM_KROKI_URL is set", () => {
    const prev = process.env.VELLUM_KROKI_URL;
    try {
      delete process.env.VELLUM_KROKI_URL;
      assert.equal(resolveKrokiBase(undefined), null);
      assert.equal(resolveKrokiBase({ kroki: false }), null);
      assert.equal(resolveKrokiBase({ kroki: true }), "https://kroki.io");
      assert.equal(
        resolveKrokiBase({ kroki: "https://kroki.internal.example/" }),
        "https://kroki.internal.example",
      );

      process.env.VELLUM_KROKI_URL = "https://env-kroki.example";
      assert.equal(resolveKrokiBase(undefined), "https://env-kroki.example");
      assert.equal(resolveKrokiBase({ kroki: false }), null);
      assert.equal(resolveKrokiBase({ kroki: true }), "https://env-kroki.example");
    } finally {
      if (prev === undefined) delete process.env.VELLUM_KROKI_URL;
      else process.env.VELLUM_KROKI_URL = prev;
    }
  });
});

describe("full static site build (single-repo, images, public/, base, git dates)", () => {
  it("builds a zero-config single-repo site with clean root URLs, local images, sanitized SVG, and public/ assets", async () => {
    const dir = makeTempProject({
      "package.json": JSON.stringify({ name: "My Widget" }),
      "custom.css": "body { --widget-accent: #123456; }\n",
      "docs/public/logo.svg": '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>',
      "docs/public/.nojekyll": "",
      "docs/public/_redirects": "should-be-ignored\n",
      "docs/index.md": [
        "---",
        "title: Home",
        "---",
        "",
        "# Home",
        "",
        "Read the [getting started](./guide/intro.md) guide.",
        "",
        "![Logo](/logo.svg)",
      ].join("\n"),
      "docs/guide/intro.md": [
        "# Getting Started",
        "",
        "![Diagram](<./pic with space.png>)",
        "![Unsafe SVG](../shared/diagram.svg)",
        "",
        "```mermaid",
        "graph LR; A-->B;",
        "```",
      ].join("\n"),
      "docs/guide/pic with space.png": new Uint8Array([137, 80, 78, 71]),
      "docs/shared/diagram.svg":
        '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><rect width="10" height="10"/></svg>',
      "docs/zh/guide/intro.md": "# 快速开始\n\n回到[首页](/zh/)。\n",
    });

    // Also drop an outside file + symlink inside docs/public/ to verify symlinks
    // escaping the repo are never copied.
    const outside = join(dir, "secret.txt");
    writeFileSync(outside, "TOP_SECRET");
    try {
      symlinkSync(outside, join(dir, "docs", "public", "leak.txt"));
    } catch {
      // Symlinks may require elevated privileges on some Windows setups.
    }

    const clientDir = join(dir, "dist", "client");
    const outDir = join(dir, "dist", "site");
    writeFakeClient(clientDir);

    const config = await resolveConfig(
      {
        site: {
          title: "My Widget",
          url: "https://widgets.example.com",
          base: "/widget/",
          logo: "/logo.svg",
          favicon: "/logo.svg",
          locales: [
            { code: "en", label: "English", prefix: "" },
            { code: "zh", label: "中文", prefix: "zh" },
          ],
          head: [["meta", { name: "x-vellum-test", content: "ok" }]],
          customCss: ["custom.css"],
        },
        sidebar: [
          {
            text: "Guide",
            items: [{ text: "Intro", link: "/guide/intro" }],
          },
        ],
      },
      dir,
    );

    try {
      await buildSite({ fetch: false, rootDir: dir, config, clientDir, outDir });

      // Clean root URLs — no `/docs/` segment anywhere!
      assert.ok(existsSync(join(outDir, "index.html")));
      assert.ok(existsSync(join(outDir, "guide", "intro", "index.html")));
      assert.ok(existsSync(join(outDir, "zh", "guide", "intro", "index.html")));
      assert.ok(existsSync(join(outDir, "404.html")));
      assert.ok(!existsSync(join(outDir, "docs", "guide", "intro", "index.html")));

      // Static host preset does not emit Cloudflare _redirects / _headers.
      assert.ok(!existsSync(join(outDir, "_redirects")));
      assert.ok(!existsSync(join(outDir, "_headers")));

      // `public/` assets copied cleanly, reserved `_redirects` & outside symlink skipped.
      assert.ok(existsSync(join(outDir, "logo.svg")));
      assert.ok(existsSync(join(outDir, ".nojekyll")));
      assert.ok(!existsSync(join(outDir, "leak.txt")));

      // Rendered HTML carries `site.base`, `site.head`, `customCss`, and clean links.
      const homeHtml = readFileSync(join(outDir, "index.html"), "utf8");
      assert.ok(homeHtml.includes('data-base="/widget"'));
      assert.ok(homeHtml.includes('href="/widget/guide/intro"'));
      assert.ok(homeHtml.includes('src="/widget/logo.svg"'));
      assert.ok(homeHtml.includes('<meta name="x-vellum-test" content="ok">'));
      assert.ok(homeHtml.includes("/widget/assets/custom-"));
      assert.ok(homeHtml.includes('href="/widget/_vellum/hydrate/index.json"'));
      assert.ok(homeHtml.includes('src="/widget/assets/vellum.test.js"'));
      assert.ok(
        homeHtml.includes('<link rel="canonical" href="https://widgets.example.com/widget/">'),
      );

      // Relative images copied to unencoded disk paths, URL-encoded in HTML,
      // and SVG scripts stripped. Also confirm the leading `# Getting Started`
      // does not duplicate the hero `<h1>`.
      const introHtml = readFileSync(join(outDir, "guide", "intro", "index.html"), "utf8");
      assert.equal(introHtml.match(/<h1\b/g)?.length, 1);
      assert.ok(introHtml.includes("/widget/_vellum/media/docs/docs/guide/pic%20with%20space.png"));
      assert.ok(introHtml.includes("/widget/_vellum/media/docs/docs/shared/diagram.svg"));
      assert.ok(existsSync(join(outDir, "_vellum/media/docs/docs/guide/pic with space.png")));
      const copiedSvg = readFileSync(
        join(outDir, "_vellum/media/docs/docs/shared/diagram.svg"),
        "utf8",
      );
      assert.ok(!copiedSvg.includes("<script"));
      assert.ok(!copiedSvg.includes("onload"));
      assert.ok(copiedSvg.includes("<rect"));

      // Sitemap and robots honor `site.base`.
      const sitemap = readFileSync(join(outDir, "sitemap.xml"), "utf8");
      assert.ok(sitemap.includes("https://widgets.example.com/widget/guide/intro"));
      assert.ok(sitemap.includes("https://widgets.example.com/widget/zh/guide/intro"));
      const robots = readFileSync(join(outDir, "robots.txt"), "utf8");
      assert.ok(robots.includes("Disallow: /widget/_vellum/"));
      assert.ok(robots.includes("Sitemap: https://widgets.example.com/widget/sitemap.xml"));

      // Cloudflare/Netlify helpers also respect `site.base`.
      const headers = buildHeaders("https://widgets.example.com", "/widget/");
      assert.ok(headers.includes("/widget/assets/*"));
      assert.ok(
        headers.includes('Link: <https://widgets.example.com/widget/:splat>; rel="canonical"'),
      );
      const redirects = buildRedirects({ ...config, host: "cloudflare" });
      assert.ok(redirects.includes("/widget/.md /widget/index.md 301"));
      const rootHtml = rootPage({
        ...config,
        site: {
          ...config.site,
          locales: [
            { code: "en", label: "English", prefix: "en" },
            { code: "zh", label: "中文", prefix: "zh" },
          ],
        },
      });
      assert.ok(rootHtml.includes('url=/widget/en"'));
      assert.ok(rootHtml.includes('"/widget"'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads git commit timestamps for local repos and respects site.lastUpdated: false", async () => {
    const dir = makeTempProject({
      "docs/guide.md": "# Git Guide\n",
    });
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir });
      execFileSync("git", ["config", "user.name", "Test Author"], { cwd: dir });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
      execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });
      execFileSync("git", ["add", "docs/guide.md"], { cwd: dir });
      execFileSync("git", ["commit", "-q", "-m", "initial docs"], { cwd: dir });

      const config = await resolveConfig({ site: { title: "Git Docs" } }, dir);
      const repo = config.repos[0]!;
      const ctx = createBuildContext({ rootDir: dir, config });
      const commit = await runWithBuildContext(ctx, () => lastCommit(repo, "docs/guide.md"));
      assert.ok(commit);
      assert.equal(commit.author, "Test Author");
      assert.match(commit.sha, /^[0-9a-f]{40}$/);

      const disabledCfg = await resolveConfig(
        { site: { title: "Git Docs", lastUpdated: false } },
        dir,
      );
      const disabledCtx = createBuildContext({ rootDir: dir, config: disabledCfg });
      const skipped = await runWithBuildContext(disabledCtx, () =>
        lastCommit(disabledCfg.repos[0]!, "docs/guide.md"),
      );
      assert.equal(skipped, null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects site.customCss paths escaping the project root", async () => {
    const dir = makeTempProject({
      "docs/index.md": "# Home\n",
    });
    const outsideCss = join(dir, "..", `vellum-escape-${Date.now()}.css`);
    writeFileSync(outsideCss, "body{color:red}");
    const clientDir = join(dir, "dist", "client");
    writeFakeClient(clientDir);
    try {
      const config = await resolveConfig({ site: { title: "Test", customCss: [outsideCss] } }, dir);
      await assert.rejects(
        () => buildSite({ fetch: false, rootDir: dir, config, clientDir }),
        /escapes the project root/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outsideCss, { force: true });
    }
  });

  it("builds sitemap cleanly with site.base in multi-repo mode", async () => {
    const cfg = await resolveConfig(
      {
        site: {
          title: "Multi",
          url: "https://docs.example.com",
          base: "/portal/",
          homepageRepo: "home",
          defaultLocale: "en",
          locales: [{ code: "en", label: "English", prefix: "en" }],
        },
        repos: [
          { slug: "home", source: "local", docsRoot: "", displayName: "Home" },
          { slug: "api", source: "local", docsRoot: "", displayName: "API" },
        ],
      },
      tmpdir(),
    );
    const xml = buildSitemap(cfg, "https://docs.example.com", {
      home: { en: ["index"] },
      api: { en: ["index", "auth"] },
    });
    assert.ok(xml.includes("https://docs.example.com/portal/en</loc>"));
    assert.ok(xml.includes("https://docs.example.com/portal/en/api/auth</loc>"));
  });

  it("handles route segments matching site.base, static landingPage redirects, and security edge cases", async () => {
    const dir = makeTempProject({
      "docs/public/_REDIRECTS": "should-be-blocked-case-insensitively\n",
      "docs/public/Assets/evil.js": "alert(1)\n",
      "docs/public/my logo#1.svg": '<svg xmlns="http://www.w3.org/2000/svg"><circle r="3"/></svg>',
      "docs/index.md": [
        "# Home",
        "",
        "See [API](/api) and [Auth](/api/auth) and [Docs](/docs/intro).",
        "![Encoded](/my%20logo%231.svg)",
        "![ProtoRel](/%2fevil.example/a.png)",
      ].join("\n"),
      "docs/api.md": "# API Root\n",
      "docs/api/auth.md": "# API Auth\n",
      "docs/docs/intro.md": "# Docs Intro\n",
      "docs/zh/api/auth.md": "# 接口认证\n",
    });
    const clientDir = join(dir, "dist", "client");
    const outDir = join(dir, "dist", "site");
    writeFakeClient(clientDir);

    try {
      const config = await resolveConfig(
        {
          site: {
            title: "API Docs",
            base: "/api/",
            locales: [
              { code: "en", label: "English", prefix: "" },
              { code: "zh", label: "中文", prefix: "zh" },
            ],
          },
          nav: [{ text: "Auth", link: "/api/auth" }],
        },
        dir,
      );
      await buildSite({ fetch: false, rootDir: dir, config, clientDir, outDir });

      // `docs/api.md` must NOT overwrite `index.html`; it lives at `/api/api`.
      const homeHtml = readFileSync(join(outDir, "index.html"), "utf8");
      const apiHtml = readFileSync(join(outDir, "api", "index.html"), "utf8");
      const authHtml = readFileSync(join(outDir, "api", "auth", "index.html"), "utf8");
      const zhAuthHtml = readFileSync(join(outDir, "zh", "api", "auth", "index.html"), "utf8");
      assert.ok(homeHtml.includes("Home"));
      assert.ok(!homeHtml.includes("API Root"));
      assert.ok(apiHtml.includes("API Root"));
      assert.ok(authHtml.includes("API Auth"));
      // Links keep both base `/api` and route `/api`: `/api/api` and `/api/api/auth`.
      assert.ok(homeHtml.includes('href="/api/api"'));
      assert.ok(homeHtml.includes('href="/api/api/auth"'));
      assert.ok(homeHtml.includes('href="/api/docs/intro"'));
      // Percent-encoded `#` stays encoded; `/%2fevil.example` does NOT become `//evil.example`.
      assert.ok(homeHtml.includes('src="/api/my%20logo%231.svg"'));
      assert.ok(!homeHtml.includes('src="//evil.example'));
      // Nav link in Chinese stays localized to `/api/zh/api/auth`.
      assert.ok(zhAuthHtml.includes('href="/api/zh/api/auth"'));
      // Case-insensitive reserved public roots (`_REDIRECTS`, `Assets/`) were skipped.
      assert.ok(!existsSync(join(outDir, "_REDIRECTS")));
      assert.ok(!existsSync(join(outDir, "Assets", "evil.js")));
      assert.ok(!existsSync(join(outDir, "assets", "evil.js")));

      // Static `landingPage` emits HTML redirect stubs when `host: "static"`.
      const landingDir = makeTempProject({
        "docs/getting-started.md": "# Getting Started\n",
      });
      const landingClient = join(landingDir, "dist", "client");
      const landingOut = join(landingDir, "dist", "site");
      writeFakeClient(landingClient);
      try {
        const landingCfg = await resolveConfig(
          {
            site: { title: "Landing", base: "/lp/" },
            landingPage: "getting-started",
          },
          landingDir,
        );
        await buildSite({
          fetch: false,
          rootDir: landingDir,
          config: landingCfg,
          clientDir: landingClient,
          outDir: landingOut,
        });
        const stub = readFileSync(join(landingOut, "index.html"), "utf8");
        assert.ok(stub.includes('url=/lp/getting-started"'));
        assert.ok(existsSync(join(landingOut, "getting-started", "index.html")));
      } finally {
        rmSync(landingDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks non-image public/ files in multi-repo media copy and XML namespace SVG XSS", async () => {
    // XML namespace bypass checks in sanitizeSvg
    const nsScript = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/2000/svg"><x:script>alert(1)</x:script><rect width="5" height="5"/></svg>',
      { allowForeignObject: false, allowStyle: true },
    );
    assert.ok(!nsScript.includes("script"));
    assert.ok(!nsScript.includes("xmlns:x"));
    assert.ok(nsScript.includes("<rect"));

    const nsXlink = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xl="http://www.w3.org/1999/xlink"><a xl:href="javascript:alert(1)"><rect/></a></svg>',
      { allowForeignObject: false, allowStyle: true },
    );
    assert.ok(!nsXlink.includes("javascript:"));
    assert.ok(!nsXlink.includes("xl:href"));

    // Double-entity `<style>` mXSS, `<title><style>` RAWTEXT bypass, `@import`
    // entity bypass, and HTML breakout tags (`<p><plaintext>`, `<div>`) in SVGs.
    const styleDoubleEntity = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><style>&amp;lt;/style&amp;gt;&amp;lt;img src=x onerror=alert(1)&amp;gt;</style></svg>',
      { allowForeignObject: false, allowStyle: true },
    );
    assert.ok(!styleDoubleEntity.includes("&lt;"));
    assert.ok(!styleDoubleEntity.includes("&amp;"));
    assert.ok(styleDoubleEntity.includes("\\26 "));

    const titleNestedStyle = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><title><style>@&#x69;mport "https://evil.example/x.css";</style></title></svg>',
      { allowForeignObject: false, allowStyle: true },
    );
    assert.ok(!titleNestedStyle.includes("<style"));
    assert.ok(!titleNestedStyle.includes("@"));

    const styleImportEntity = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><style>@&amp;#x69;mport "https://evil.example/x.css";</style></svg>',
      { allowForeignObject: false, allowStyle: true },
    );
    assert.ok(!styleImportEntity.includes("&#x69;"));

    const htmlBreakout = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><p><plaintext>hi</p><div style="position:fixed">x</div><circle r="5"/></svg>',
      { allowForeignObject: false, allowStyle: false },
    );
    assert.ok(!htmlBreakout.includes("<p"));
    assert.ok(!htmlBreakout.includes("plaintext"));
    assert.ok(!htmlBreakout.includes("<div"));
    assert.ok(htmlBreakout.includes("<circle"));

    // Multi-repo `public/xss.html` referenced as an image must NEVER be copied to `_vellum/media/`.
    const dir = makeTempProject({
      "repo-a/index.md": "# Repo A\n\n![xss](/xss.html)\n![ok](/ok.png)\n",
      "repo-a/public/xss.html": "<script>alert(origin)</script>",
      "repo-a/public/ok.png": new Uint8Array([137, 80, 78, 71]),
    });
    const clientDir = join(dir, "dist", "client");
    const outDir = join(dir, "dist", "site");
    writeFakeClient(clientDir);
    try {
      const cfg = await resolveConfig(
        {
          site: {
            title: "Multi Security",
            homepageRepo: "repo-a",
            defaultLocale: "en",
            locales: [{ code: "en", label: "English", prefix: "" }],
          },
          repos: [
            {
              slug: "repo-a",
              source: "local",
              localPath: "repo-a",
              docsRoot: "",
              displayName: "Repo A",
            },
          ],
        },
        dir,
      );
      await buildSite({ fetch: false, rootDir: dir, config: cfg, clientDir, outDir });
      assert.ok(!existsSync(join(outDir, "_vellum", "media", "repo-a", "public", "xss.html")));
      assert.ok(existsSync(join(outDir, "_vellum", "media", "repo-a", "public", "ok.png")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves custom h1 id on deduplication, ignores leading [!INCLUDE] h1, skips public/*.md and build dirs", async () => {
    const dir = makeTempProject({
      "index.md": "# Welcome {#custom-welcome}\n\nIntro paragraph.\n",
      "_inc.md": "# Different Included Heading\n\nIncluded text.\n",
      "with-include.md": [
        "---",
        "title: Main Title",
        "---",
        "",
        "[!INCLUDE [inc](./_inc.md)]",
        "",
        "Body text.",
      ].join("\n"),
      "public.md": "# Public API\n",
      "public/llms.md": "# Raw static markdown file\n",
    });
    const clientDir = join(dir, "dist", "client");
    const outDir = join(dir, "dist", "site");
    writeFakeClient(clientDir);
    try {
      const cfg = await resolveConfig({ site: { title: "Root Docs" } }, dir);
      // First build
      await buildSite({ fetch: false, rootDir: dir, config: cfg, clientDir, outDir });
      // Second build with existing `dist/site` present must NOT walk `dist/` as pages.
      await buildSite({ fetch: false, rootDir: dir, config: cfg, clientDir, outDir });

      // Leading h1 deduplicated AND its `{#custom-welcome}` id preserved on the hero `<h1>`.
      const homeHtml = readFileSync(join(outDir, "index.html"), "utf8");
      assert.equal(homeHtml.match(/<h1\b/g)?.length, 1);
      assert.ok(homeHtml.includes('id="custom-welcome"'));

      // Leading [!INCLUDE] h1 with a different title is NOT mistakenly dropped.
      const incHtml = readFileSync(join(outDir, "with-include", "index.html"), "utf8");
      assert.ok(incHtml.includes("Different Included Heading"));

      // `public/llms.md` is copied as a static file, NOT compiled into `/public/llms`,
      // while a top-level `public.md` page is still rendered normally at `/public`.
      assert.ok(existsSync(join(outDir, "llms.md")));
      assert.ok(!existsSync(join(outDir, "public", "llms", "index.html")));
      assert.ok(existsSync(join(outDir, "public", "index.html")));

      // Build output dirs (`dist/site`, `dist/client`) are never walked as doc pages.
      assert.ok(!existsSync(join(outDir, "dist")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
