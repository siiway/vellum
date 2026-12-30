import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../src/build/ssr";
import { renderMarkdown } from "../src/build/markdown/index";
import type { ClientAssets } from "../src/build/assets";
import type { BootstrapPayload, VellumConfig } from "../src/shared/types";

const dummyAssets: ClientAssets = {
  js: ["/assets/vellum.test.js"],
  preload: ["/assets/react.test.js"],
  css: [],
  engine: { modules: {}, loaders: [], defaults: [] },
  id: "test-client-id",
};

const baseConfig: VellumConfig = {
  site: {
    title: "Vellum Test",
    url: "https://docs.example.com",
    favicon: "https://docs.example.com/icon.png",
    homepageRepo: "docs",
    defaultLocale: "en",
    locales: [
      { code: "en", label: "English", prefix: "en-US" },
      { code: "zh", label: "中文", prefix: "zh-CN" },
    ],
  },
  repos: [
    {
      slug: "docs",
      source: "local",
      docsRoot: "",
      displayName: "Docs",
    },
  ],
};

describe("SSR renderPage", () => {
  it("renders footnotes, deterministic UTC lastUpdated date, and favicon MIME type", async () => {
    const rendered = await renderMarkdown({
      source: "Hello[^a].\n\n[^a]: Footnote body.",
      linkContext: {
        currentUrl: "/en-US/docs/hello",
        repoUrlBase: "/en-US/docs",
        localePrefix: "en-US",
        localeCode: "en",
        pageIsIndex: false,
        resolveXref: () => null,
      },
    });
    const payload: BootstrapPayload = {
      config: baseConfig,
      route: {
        repoSlug: "docs",
        repo: baseConfig.repos[0]!,
        version: { label: "local", branch: "local", default: true },
        localeCode: "en",
        pagePath: "hello",
        canonicalUrl: "/en-US/docs/hello",
      },
      sidebar: [],
      initialTheme: "light",
      page: {
        ast: rendered.ast,
        meta: {
          title: "Hello",
          description: "Test description",
          frontmatter: {},
          outline: [],
          markdownUrl: "/en-US/docs/hello.md",
          lastUpdated: { iso: "2026-06-15T23:55:00Z", sha: "abc1234", author: "Alice" },
        },
      },
    };

    const html = renderPage(
      payload,
      { url: "/_vellum/hydrate/en-US/docs/hello.json", build: "test-build" },
      { assets: dummyAssets, origin: "https://docs.example.com" },
    );

    assert.ok(!html.includes("<!--$!-->"));
    assert.ok(html.includes('<html lang="en-US"'));
    assert.ok(
      html.includes('<link rel="icon" type="image/png" href="https://docs.example.com/icon.png">'),
    );
    assert.ok(html.includes('hreflang="x-default"'));
    assert.ok(html.includes('href="#fn-1"'));
    assert.ok(html.includes('id="fn-1"'));
    assert.ok(html.includes('href="#fnref-1"'));
    assert.ok(html.includes("↩"));
    assert.ok(html.includes("Footnote body."));
    // UTC date stays June 15 regardless of the machine's local timezone.
    const expectedUtcDate = new Date("2026-06-15T23:55:00Z").toLocaleDateString("en", {
      timeZone: "UTC",
    });
    assert.ok(html.includes(expectedUtcDate));
  });
});
