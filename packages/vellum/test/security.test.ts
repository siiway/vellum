import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isSafeEmbedSrc, isSafeHref, isSafeImageSrc, sanitizeReturnPage } from "../src/shared/url";
import { sanitizeSvg } from "../src/build/sanitize-svg";
import { renderMarkdown } from "../src/build/markdown/index";
import { renderPage } from "../src/build/ssr";
import { loadXrefMap } from "../src/build/xrefmap";
import { loadRepoNav, loadRepoSocialLinks, loadSidebar } from "../src/build/sidebar";
import { resolveFrontmatterLink } from "../src/build/page";
import { authEnv } from "../src/build/sources";
import { checkLockfile, checkManifest } from "../src/build/react";
import { readVitePressConfig, themeConfigField } from "../src/build/vitepress-config";
import type { LinkContext } from "../src/build/markdown/links";
import type { ClientAssets } from "../src/build/assets";
import type { BootstrapPayload, RepoConfig, VellumConfig } from "../src/shared/types";

const baseCtx: LinkContext = {
  currentUrl: "/en-US/demo/guide/intro",
  repoUrlBase: "/en-US/demo",
  localePrefix: "en-US",
  localeCode: "en",
  localeSrcDir: "",
  pageIsIndex: false,
  resolveXref: () => null,
};

const testConfig: VellumConfig = {
  site: {
    title: "Vellum Security Test",
    url: "https://docs.example.com",
    homepageRepo: "home",
    defaultLocale: "en",
    locales: [
      { code: "en", label: "English", prefix: "en-US" },
      { code: "zh", label: "中文", prefix: "zh-CN" },
    ],
  },
  repos: [
    { slug: "home", source: "local", docsRoot: "", displayName: "Home" },
    { slug: "demo", source: "local", docsRoot: "", displayName: "Demo" },
    { slug: "prism", source: "local", docsRoot: "", displayName: "Prism" },
  ],
};

const dummyAssets: ClientAssets = {
  js: ["/assets/vellum.test.js"],
  preload: [],
  css: [],
  engine: { modules: {}, loaders: [], defaults: [] },
  id: "test-client-id",
};

function withTempRepo(files: Record<string, string>, run: (repo: RepoConfig) => Promise<void>) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "vellum-sec-"));
    try {
      for (const [rel, content] of Object.entries(files)) {
        const full = join(dir, rel);
        mkdirSync(join(full, ".."), { recursive: true });
        writeFileSync(full, content);
      }
      await run({
        slug: `sec-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        source: "local",
        localPath: dir,
        docsRoot: "",
        displayName: "Security Temp",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

describe("URL & return-page safety", () => {
  it("blocks open-redirect payloads including backslash and control-char bypasses", () => {
    const origin = "https://docs.example.com";
    assert.equal(sanitizeReturnPage("//evil.com", origin), "");
    assert.equal(sanitizeReturnPage("/\\evil.com", origin), "");
    assert.equal(sanitizeReturnPage("/\t/evil.com", origin), "");
    assert.equal(sanitizeReturnPage("/\n/evil.com", origin), "");
    assert.equal(sanitizeReturnPage("/../etc/passwd", origin), "");
    assert.equal(sanitizeReturnPage("/%2e%2e/secret", origin), "");
    assert.equal(sanitizeReturnPage("https://evil.com/x", origin), "");
    assert.equal(sanitizeReturnPage("javascript:alert(1)", origin), "");
    assert.equal(sanitizeReturnPage("/prism/getting-started", origin), "/prism/getting-started");
    assert.equal(
      sanitizeReturnPage("/search?q=auth&repo=prism", origin),
      "/search?q=auth&repo=prism",
    );
  });

  it("blocks dangerous URL schemes including control-character obfuscation", () => {
    for (const bad of [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "\x01javascript:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "blob:https://example.com/123",
      "file:///etc/passwd",
    ]) {
      assert.equal(isSafeHref(bad), false, `expected unsafe href: ${JSON.stringify(bad)}`);
      assert.equal(isSafeEmbedSrc(bad), false, `expected unsafe embed: ${JSON.stringify(bad)}`);
    }
    assert.equal(isSafeHref("https://example.com/a"), true);
    assert.equal(isSafeHref("mailto:test@example.com"), true);
    assert.equal(isSafeHref("/en-US/prism/v1:2"), true);
    assert.equal(isSafeHref("#sec:1"), true);
    assert.equal(isSafeImageSrc("data:image/png;base64,AA=="), true);
    assert.equal(isSafeImageSrc("data:image/svg+xml;base64,PHN2Zz4="), false);
    assert.equal(isSafeEmbedSrc("data:image/png;base64,AA=="), false);
    assert.equal(isSafeEmbedSrc("https://www.youtube.com/embed/abc"), true);
  });
});

describe("MathJax isolation and safety", () => {
  it("isolates TeX labels and macros across separate renderMarkdown calls", async () => {
    const withLabel = "$$a = b \\label{dup} \\tag{1}$$";
    const r1 = await renderMarkdown({ source: withLabel, linkContext: baseCtx });
    const r2 = await renderMarkdown({ source: withLabel, linkContext: baseCtx });
    const s1 = JSON.stringify(r1.ast);
    const s2 = JSON.stringify(r2.ast);
    assert.ok(s1.includes("<svg"));
    assert.ok(s2.includes("<svg"));
    assert.ok(!s2.includes("multiply defined"));

    await renderMarkdown({
      source: "$$\\newcommand{\\leakedmacro}{\\text{POISONED}}\\leakedmacro$$",
      linkContext: baseCtx,
    });
    const otherPage = await renderMarkdown({
      source: "$$\\leakedmacro$$",
      linkContext: baseCtx,
    });
    assert.ok(!JSON.stringify(otherPage.ast).includes("POISONED"));
  });

  it("blocks MathJax \\href{javascript:...}, \\require{html}, and action crash macros", async () => {
    const out = await renderMarkdown({
      source:
        "$$\\href{javascript:alert(1)}{click}$$\n\n$$\\require{html}\\href{javascript:alert(1)}{click}$$\n\n$\\toggle{a}{b}\\endtoggle$ and $\\mathtip{a}{b}$",
      linkContext: baseCtx,
    });
    const json = JSON.stringify(out.ast);
    assert.ok(!json.includes("javascript:"));
    assert.ok(!json.includes("<a "));
  });
});

describe("Markdown, Outline, and SSR XSS hardening", () => {
  it("strips <script>/<style> and raw event-handler HTML from heading outlines while preserving emoji", async () => {
    const md = [
      "## Hi <script>alert(1)</script>",
      "## Banner <img src=x onerror=alert(1)>",
      "## Safe `code` *em* <sub>2</sub>",
      "## :rocket: Launch :tada:",
      "## :rocket: {#rocket-only}",
      "## Title <style>body{color:red}</style> end",
    ].join("\n\n");
    const out = await renderMarkdown({ source: md, linkContext: baseCtx });
    assert.equal(out.flatOutline[0]?.text, "Hi");
    assert.equal(out.flatOutline[0]?.html, "Hi");
    assert.equal(out.flatOutline[1]?.text, "Banner");
    assert.equal(out.flatOutline[1]?.html, "Banner");
    assert.equal(out.flatOutline[2]?.html, "Safe <code>code</code> <em>em</em> <sub>2</sub>");
    assert.equal(out.flatOutline[3]?.text, "🚀 Launch 🎉");
    assert.equal(out.flatOutline[3]?.html, "🚀 Launch 🎉");
    assert.equal(out.flatOutline[4]?.text, "🚀");
    assert.equal(out.flatOutline[4]?.slug, "rocket-only");
    assert.equal(out.flatOutline[4]?.html, "🚀");
    assert.equal(out.flatOutline[5]?.text, "Title  end");
    assert.equal(out.flatOutline[5]?.slug, "title-end");
  });

  it("blocks nested dropScripts, polymorphic as, dangerouslySetInnerHTML, <link>, unsafe OPS media, and inline/block HTML XSS", async () => {
    const md = [
      "<div><scr<script></script>ipt>alert(1)</script></div>",
      "",
      'Hello <img src=x onerror="alert(1)"> and <svg onload="alert(1)"> and <a href="javascript:alert(1)">bad</a> and <input type="checkbox" autofocus onfocus="alert(1)"> and <mjx-container tabindex="0" autofocus onfocus="alert(1)"> and <Link as="script">alert(1)</Link> and <Link as="script" src="https://evil.example/x.js" /> and <div dangerouslySetInnerHTML="boom">safe</div> and <link rel="stylesheet" href="https://evil-css.example/a.css"> there.',
      "",
      '<Button as="a" href="javascript:alert(1)">bad</Button>',
      "",
      ':::video source="javascript:alert(1)":::',
      "",
      ':::video source="data:text/html,<script>alert(1)</script>":::',
      "",
      ':::image source="https://example.com/ok.png" alt-text="ok" lightbox="javascript:alert(1)":::',
      "",
      ':::image source="javascript:alert(1)" alt-text="bad":::',
      "",
      '<div><Card as="script">alert(1)</Card><Link as="style">body{display:none}</Link><span dangerouslySetInnerHTML="boom">ok</span><link rel="stylesheet" href="https://evil-css.example/b.css"><a href="javascript:alert(1)">block</a><iframe src="javascript:alert(1)"></iframe><svg/onload="alert(1)"><style>&lt;script&gt;alert(1)&lt;/script&gt;</style><set attributeName="href" to="javascript:alert(1)" /><use href="https://evil.com/x.svg#id" /></svg><meta http-equiv="refresh" content="0;url=javascript:alert(1)"><base href="https://evil.com/"><object data="https://evil.com/x.svg"></object><embed src="https://evil.com/x.svg"></div>',
    ].join("\n");

    const rendered = await renderMarkdown({ source: md, linkContext: baseCtx });
    const astJson = JSON.stringify(rendered.ast);
    assert.ok(!astJson.includes("<script"));
    const para = rendered.ast.blocks[1];
    assert.equal(para?.type, "paragraph");
    assert.ok(!JSON.stringify(para).includes("onerror"));
    assert.ok(!JSON.stringify(para).includes("onload"));
    assert.ok(!JSON.stringify(para).includes("onfocus"));
    assert.ok(!JSON.stringify(para).includes("javascript:"));
    assert.equal(
      rendered.ast.blocks.some((b) => b.type === "opsVideo"),
      false,
    );
    const opsImages = rendered.ast.blocks.filter((b) => b.type === "opsImage");
    assert.equal(opsImages.length, 1);
    if (opsImages[0]?.type === "opsImage") {
      assert.equal(opsImages[0].lightbox, undefined);
    }

    const payload: BootstrapPayload = {
      config: testConfig,
      route: {
        repoSlug: "demo",
        repo: testConfig.repos[1]!,
        version: { label: "local", branch: "local", default: true },
        localeCode: "en",
        pagePath: "sec",
        canonicalUrl: "/en-US/demo/sec",
      },
      sidebar: [],
      initialTheme: "light",
      page: {
        ast: rendered.ast,
        meta: {
          title: "Security",
          frontmatter: {},
          outline: rendered.outline,
        },
      },
    };
    const html = renderPage(
      payload,
      { url: "/_vellum/hydrate/en-US/demo/sec.json", build: "test" },
      { assets: dummyAssets, origin: "https://docs.example.com" },
    );
    const body = html.slice(html.indexOf("<article"));
    assert.ok(!body.includes("javascript:alert(1)"));
    assert.ok(!body.includes("onerror="));
    assert.ok(!body.includes("onload="));
    assert.ok(!body.includes("onfocus="));
    assert.ok(!body.includes("<script"));
    assert.ok(!body.includes("<style"));
    assert.ok(!body.includes("<link"));
    assert.ok(!body.includes("evil-css.example"));
    assert.ok(!body.includes("<set"));
    assert.ok(!body.includes("evil.com"));
    assert.ok(!body.includes("<meta"));
    assert.ok(!body.includes("<base"));
    assert.ok(!body.includes("<object"));
    assert.ok(!body.includes("<embed"));
  });
});

describe("SVG sanitizer", () => {
  it("strips active elements, event handlers, external <use>, style mXSS, @import, and unsafe links from SVGs", () => {
    const evil = [
      '<svg viewBox="0 0 24 24" onload="alert(1)">',
      '<style>@import url("https://evil.example/a.css"); @im@import;port url("https://evil.example/nested.css"); @\\69mport url("data:text/css;base64,Ym9keXt9"); #a > .b { fill: red; } &lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(1)&gt;</style>',
      "<style><![CDATA[<img src=x onerror=alert(2)>]]></style>",
      "<script>alert(1)</script>",
      '<set attributeName="href" to="javascript:alert(1)" />',
      '<use href="https://evil.com/x.svg#icon" />',
      '<use href="#local-marker" />',
      '<a xlink:href="java\tscript:alert(1)"><path d="M0 0" onclick="alert(1)" /></a>',
      '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">ok<br><img src="x" onerror="alert(1)"><script>alert(2)</script></div></foreignObject>',
      "</svg>",
    ].join("");

    const mermaidOut = sanitizeSvg(evil, { allowForeignObject: true, allowStyle: true });
    assert.ok(mermaidOut.includes("<svg"));
    assert.ok(mermaidOut.includes("#a > .b"));
    assert.ok(!mermaidOut.includes("@import"));
    assert.ok(!mermaidOut.includes("evil.example"));
    assert.ok(mermaidOut.includes('href="#local-marker"'));
    assert.ok(mermaidOut.includes("<foreignObject>"));
    assert.ok(!mermaidOut.includes("<script"));
    assert.ok(!mermaidOut.includes("<img src=x"));
    assert.ok(mermaidOut.includes("\\3c script>"));
    assert.ok(!mermaidOut.includes("onload"));
    assert.ok(!mermaidOut.includes("onclick"));
    assert.ok(!mermaidOut.includes('onerror="alert(1)"'));
    assert.ok(!mermaidOut.includes("javascript:"));
    assert.ok(!mermaidOut.includes("evil.com"));
    assert.ok(!mermaidOut.includes("<set"));

    const iconOut = sanitizeSvg(evil, { allowForeignObject: false });
    assert.ok(!iconOut.includes("<foreignObject"));
    assert.ok(!iconOut.includes("<style"));
    assert.equal(sanitizeSvg('<img src=x onerror="alert(1)">', { allowForeignObject: false }), "");
  });
});

describe("Build loader security", () => {
  it(
    "filters control-char XSS hrefs and prototype keys in xrefmap.json",
    withTempRepo(
      {
        "xrefmap.json": JSON.stringify({
          references: [
            { uid: "Ok.Ref", href: "https://example.com/ok", name: "Ok" },
            { uid: "Tab.Xss", href: "java\tscript:alert(1)", name: "Bad" },
            { uid: "Ctrl.Xss", href: "\x01javascript:alert(1)", name: "Bad2" },
            { uid: "__proto__", href: "https://example.com/proto", name: "Proto" },
          ],
        }),
      },
      async (repo) => {
        const map = await loadXrefMap(repo);
        assert.ok(map);
        assert.equal(map.byUid["Ok.Ref"]?.href, "https://example.com/ok");
        assert.equal(map.byUid["Tab.Xss"], undefined);
        assert.equal(map.byUid["Ctrl.Xss"], undefined);
        assert.equal(Object.hasOwn(map.byUid, "__proto__"), false);
      },
    ),
  );

  it(
    "sanitizes unsafe links and custom SVG icons in vellum.json sidebar, nav, and socialLinks",
    withTempRepo(
      {
        "vellum.json": JSON.stringify({
          groups: [
            {
              text: "Docs",
              items: [
                { text: "Safe", link: "/intro" },
                { text: "Bad", link: "java\tscript:alert(1)" },
              ],
            },
          ],
          nav: [
            { text: "Safe", link: "/intro" },
            { text: "Bad", link: "javascript:alert(1)" },
          ],
          socialLinks: [
            { icon: "github", link: "https://github.com/siiway" },
            { icon: "github", link: "javascript:alert(1)" },
            { icon: { svg: '<img src=x onerror="alert(1)">' }, link: "https://example.com" },
            {
              icon: { svg: '<svg viewBox="0 0 10 10" onload="alert(1)"><path d="M0 0"/></svg>' },
              link: "https://example.com",
            },
          ],
        }),
      },
      async (repo) => {
        const en = testConfig.site.locales[0]!;
        const sidebar = await loadSidebar(repo, en, "en", testConfig);
        assert.equal(sidebar[0]?.items[0]?.link, `/en-US/${repo.slug}/intro`);
        assert.equal(sidebar[0]?.items[1]?.link, undefined);

        const nav = await loadRepoNav(repo, en, "en");
        assert.equal(nav?.[0]?.link, `/en-US/${repo.slug}/intro`);
        assert.equal(nav?.[1]?.link, undefined);

        const socials = await loadRepoSocialLinks(repo);
        assert.equal(socials?.length, 2);
        assert.equal(socials?.[0]?.link, "https://github.com/siiway");
        assert.ok(
          typeof socials?.[1]?.icon === "object" &&
            socials[1].icon.svg.includes("<svg") &&
            !socials[1].icon.svg.includes("onload"),
        );
      },
    ),
  );

  it("blocks unsafe schemes and route hijacking in resolveFrontmatterLink", () => {
    assert.equal(
      resolveFrontmatterLink("javascript:alert(1)", testConfig, "en", baseCtx, true),
      "",
    );
    assert.equal(
      resolveFrontmatterLink("java\tscript:alert(1)", testConfig, "en", baseCtx, true),
      "",
    );
    // Non-homepage repo keeps `/search` repo-local instead of hijacking to site search.
    assert.equal(
      resolveFrontmatterLink("/search", testConfig, "en", baseCtx, false),
      "/en-US/demo/search",
    );
    // Homepage / ms-learn sections canonicalize site root and cross-repo `.md` links.
    assert.equal(resolveFrontmatterLink("/", testConfig, "en", baseCtx, true), "/en-US");
    assert.equal(resolveFrontmatterLink("/zh/", testConfig, "en", baseCtx, true), "/zh-CN");
    assert.equal(
      resolveFrontmatterLink("/prism/getting-started.md", testConfig, "en", baseCtx, true),
      "/en-US/prism/getting-started",
    );
  });

  it("preserves pre-existing GIT_CONFIG_* entries in authEnv()", () => {
    const env = authEnv({
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "protocol.file.allow",
      GIT_CONFIG_VALUE_0: "never",
      GIT_CONFIG_KEY_1: "core.fsmonitor",
      GIT_CONFIG_VALUE_1: "false",
      VELLUM_GITHUB_TOKEN: "ghp_test",
    });
    assert.equal(env.GIT_CONFIG_COUNT, "4");
    assert.equal(env.GIT_CONFIG_KEY_0, undefined);
    assert.equal(env.GIT_CONFIG_KEY_2, "http.https://github.com/.extraheader");
    assert.equal(env.GIT_CONFIG_VALUE_2, "");
    assert.equal(env.GIT_CONFIG_KEY_3, "http.https://github.com/.extraheader");
    assert.ok(env.GIT_CONFIG_VALUE_3?.startsWith("AUTHORIZATION: basic "));
  });

  it("rejects npm alias @file:/relative paths, patchedDependencies, and unicode-escaped bun.lock resolutions", () => {
    assert.throws(() =>
      checkManifest(
        JSON.stringify({ dependencies: { a: "npm:evil@file:/etc/passwd" } }),
        "package.json",
      ),
    );
    assert.throws(() =>
      checkManifest(JSON.stringify({ dependencies: { a: "npm:foo@../local" } }), "package.json"),
    );
    assert.throws(() =>
      checkManifest(JSON.stringify({ dependencies: { a: "npm:foo@/etc/passwd" } }), "package.json"),
    );
    assert.throws(() =>
      checkManifest(JSON.stringify({ dependencies: { a: "." } }), "package.json"),
    );
    assert.throws(() =>
      checkManifest(JSON.stringify({ dependencies: { a: ".." } }), "package.json"),
    );
    assert.throws(() =>
      checkManifest(JSON.stringify({ dependencies: { a: "npm:x@.." } }), "package.json"),
    );
    assert.throws(() =>
      checkManifest(
        JSON.stringify({ patchedDependencies: { "foo@1.0.0": "patches/foo.patch" } }),
        "package.json",
      ),
    );
    assert.throws(() =>
      checkLockfile('{"packages":{"a":["a@file:../../../etc/passwd","",{},""]}}', "bun.lock"),
    );
    assert.throws(() =>
      checkLockfile('{"packages":{"a":["a@file\\u003a/etc/passwd","",{},""]}}', "bun.lock"),
    );
    assert.throws(() => checkLockfile('{"packages":{"a":["a@../local","",{},""]}}', "bun.lock"));
    assert.throws(() => checkLockfile('{"packages":{"a":["a@..","",{},""]}}', "bun.lock"));
    assert.throws(() => checkLockfile('{"packages":{"a":["a@.","",{},""]}}', "bun.lock"));
    assert.throws(() => checkLockfile('{"packages":{"a":["a@/etc/passwd","",{},""]}}', "bun.lock"));
    assert.throws(() =>
      checkLockfile('{"packages":{"a":["a@1.0.0","file:///etc/passwd",{},""]}}', "bun.lock"),
    );
    assert.throws(() =>
      checkLockfile('{"packages":{"a":["a@1.0.0","../evil.tgz",{},""]}}', "bun.lock"),
    );
    assert.throws(() => checkLockfile('{"workspaces":{"../../outside":{"name":"x"}}}', "bun.lock"));
    assert.throws(() =>
      checkLockfile('{"patchedDependencie\\u0073":{"a@1.0.0":"x.patch"}}', "bun.lock"),
    );
    // CR / U+2028 / U+2029 line-comment terminators must not hide entries from checkLockfile.
    for (const sep of ["\r", "\u2028", "\u2029"]) {
      assert.throws(() =>
        checkLockfile(
          `{\n  "lockfileVersion": 1,\n  // c${sep}  "patchedDependencies": { "a@1.0.0": "patches/a.patch" },\n  "packages": {}\n}`,
          "bun.lock",
        ),
      );
    }

    // Verify Vellum's package manifest and a realistic single-package bun.lock
    // pass without false positives.
    const ownManifest = readFileSync(join(import.meta.dirname, "../package.json"), "utf8");
    assert.doesNotThrow(() => checkManifest(ownManifest, "package.json"));
    const sampleLock = `{
      "lockfileVersion": 1,
      "workspaces": {
        "": {
          "name": "sample-docs",
          "dependencies": {
            "@fluentui/react-icons": "^2.0.327",
            "clsx": "^2.1.1"
          }
        }
      },
      "packages": {
        "@fluentui/react-icons": ["@fluentui/react-icons@2.0.327", "", {}, "sha512-abc"],
        "clsx": ["clsx@2.1.1", "", {}, "sha512-def"]
      }
    }`;
    assert.doesNotThrow(() => checkLockfile(sampleLock, "bun.lock"));
  });

  it("prevents prototype tampering in static VitePress config evaluation", () => {
    const cfg = readVitePressConfig(`
      export default {
        ["__proto__"]: { polluted: true },
        themeConfig: { nav: [{ text: "Docs", link: "/docs" }] },
      };
    `);
    assert.ok(cfg);
    assert.equal((cfg as Record<string, unknown>).polluted, undefined);
    assert.equal(Object.hasOwn(cfg, "__proto__"), false);
    assert.equal(themeConfigField(cfg, "toString", "nav") !== undefined, true);
  });
});
