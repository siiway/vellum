import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { orderRules } from "../src/build/style-order";
import { readVitePressConfig, themeConfigField } from "../src/build/vitepress-config";
import { loadXrefMap } from "../src/build/xrefmap";
import { loadRepoNav, loadSidebar } from "../src/build/sidebar";
import { buildPagePayload } from "../src/build/page";
import { pageRoute } from "../src/build/routes";
import { createBuildContext, runWithBuildContext } from "../src/build/context";
import type { ReactBundle } from "../src/build/react";
import siteConfig from "../../../app/vellum.config.json";
import type { RepoConfig, VellumConfig } from "../src/shared/types";

const APP_SITE_DIR = resolve(import.meta.dirname, "../../../app");
const SITE = siteConfig as VellumConfig;
const emptyReact: ReactBundle = { files: new Map(), components: {}, server: "" };

function withTempRepo(files: Record<string, string>, run: (repo: RepoConfig) => Promise<void>) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "vellum-test-"));
    try {
      for (const [rel, content] of Object.entries(files)) {
        const full = join(dir, rel);
        mkdirSync(join(full, ".."), { recursive: true });
        writeFileSync(full, content);
      }
      await run({
        slug: `tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        source: "local",
        localPath: dir,
        docsRoot: "",
        displayName: "Temp Repo",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

describe("style-order", () => {
  it("orders overlapping property families including rules wrapped in @media", () => {
    const rules = [
      "@media (max-width: 720px){.b{padding-inline:10px;}}",
      "@media (max-width: 720px){.a{padding:0;}}",
    ];
    // Element applies `.a` then `.b`, so `.b` must follow `.a`.
    const ordered = orderRules(rules, [["a", "b"]]);
    assert.deepEqual(ordered, [
      "@media (max-width: 720px){.a{padding:0;}}",
      "@media (max-width: 720px){.b{padding-inline:10px;}}",
    ]);
  });
});

describe("vitepress-config static evaluator", () => {
  it("evaluates defineConfig, local helper functions, and per-locale themeConfig", () => {
    const source = `
      import { defineConfig } from "vitepress";
      const makeGroup = (prefix) => [{ text: "Guide", items: [{ text: "Intro", link: \`\${prefix}/intro\` }] }];
      export default defineConfig({
        themeConfig: {
          socialLinks: [{ icon: "github", link: "https://github.com/example" }],
        },
        locales: {
          root: { themeConfig: { sidebar: makeGroup("") } },
          zh: { themeConfig: { sidebar: makeGroup("/zh") } },
        },
      });
    `;
    const cfg = readVitePressConfig(source);
    assert.ok(cfg);
    assert.deepEqual(themeConfigField(cfg, "root", "sidebar"), [
      { text: "Guide", items: [{ text: "Intro", link: "/intro" }] },
    ]);
    assert.deepEqual(themeConfigField(cfg, "zh", "sidebar"), [
      { text: "Guide", items: [{ text: "Intro", link: "/zh/intro" }] },
    ]);
    assert.deepEqual(themeConfigField(cfg, "zh", "socialLinks"), [
      { icon: "github", link: "https://github.com/example" },
    ]);
  });
});

describe("page assembly against local handbook and homepage", () => {
  it("applies line highlights on OPS code includes", async () => {
    const repo = SITE.repos.find((r) => r.slug === "vl-handbook")!;
    const en = SITE.site.locales.find((l) => l.code === "en")!;
    const route = pageRoute(SITE, repo, en, "tests/ops-includes");
    const ctx = createBuildContext({ rootDir: APP_SITE_DIR, config: SITE });
    const built = await runWithBuildContext(ctx, () => buildPagePayload(SITE, route, emptyReact));
    assert.equal(built.found, true);
    if (!built.found) return;
    const highlighted = built.payload.page.ast.blocks.find(
      (b) => b.type === "code" && b.highlightLines.length > 0,
    );
    assert.ok(highlighted && highlighted.type === "code");
    assert.ok(highlighted.html.includes("vellum-line-highlight"));
  });

  it("rewrites MSLearnHome section item links to canonical locale URLs", async () => {
    const repo = SITE.repos.find((r) => r.slug === "homepage")!;
    const zh = SITE.site.locales.find((l) => l.code === "zh")!;
    const route = pageRoute(SITE, repo, zh, "index");
    const ctx = createBuildContext({ rootDir: APP_SITE_DIR, config: SITE });
    const built = await runWithBuildContext(ctx, () => buildPagePayload(SITE, route, emptyReact));
    assert.equal(built.found, true);
    if (!built.found) return;
    const products = built.payload.page.meta.frontmatter.products as {
      items: Array<{ link: string }>;
    };
    assert.equal(products.items[0]?.link, "/zh-CN/prism");
  });

  it(
    "resolves [!INCLUDE] from root-level index.md when docsRoot is empty",
    withTempRepo(
      {
        "index.md": "# Root\n\n[!INCLUDE [inc](./_includes/part.md)]\n",
        "_includes/part.md": "Included paragraph.\n",
      },
      async (repo) => {
        const en = SITE.site.locales.find((l) => l.code === "en")!;
        const route = pageRoute(SITE, repo, en, "index");
        const built = await buildPagePayload(SITE, route, emptyReact);
        assert.equal(built.found, true);
        if (!built.found) return;
        const paras = built.payload.page.ast.blocks.filter((b) => b.type === "paragraph");
        assert.equal(paras.length, 1);
      },
    ),
  );
});

describe("xrefmap & sidebar loaders", () => {
  it(
    "parses quoted # in xrefmap.yml and rejects unsafe href protocols",
    withTempRepo(
      {
        "xrefmap.yml": [
          "references:",
          "- uid: Demo.Safe",
          "  href: https://example.com/docs#section",
          '  name: "Issue #42 Guide" # trailing comment',
          "- uid: Demo.Bad",
          "  href: javascript:alert(1)",
          "  name: Bad",
          "otherKey: ignored",
        ].join("\n"),
      },
      async (repo) => {
        const map = await loadXrefMap(repo);
        assert.ok(map);
        assert.equal(map.byUid["Demo.Safe"]?.name, "Issue #42 Guide");
        assert.equal(map.byUid["Demo.Safe"]?.href, "https://example.com/docs#section");
        assert.equal(map.byUid["Demo.Bad"], undefined);
      },
    ),
  );

  it(
    "supports per-locale vellum.json nav and localized directory overview labels",
    withTempRepo(
      {
        "vellum.json": JSON.stringify({
          locales: {
            root: { nav: [{ text: "Guide", link: "/guide" }] },
            zh: { nav: [{ text: "指南", link: "/guide" }] },
          },
        }),
        "guide/index.md": "# Guide",
        "zh/guide/index.md": "# 指南",
      },
      async (repo) => {
        const zh = { code: "zh", label: "中文", prefix: "zh-CN" };
        const nav = await loadRepoNav(repo, zh, "en");
        assert.equal(nav?.length, 1);
        assert.equal(nav?.[0]?.text, "指南");
        assert.equal(nav?.[0]?.link, `/${zh.prefix}/${repo.slug}/guide`);
        const sidebar = await loadSidebar(repo, zh, "en", SITE);
        const guideGroup = sidebar.find((g) => g.text === "Guide");
        assert.equal(guideGroup?.items[0]?.text, "概览");
      },
    ),
  );
});
