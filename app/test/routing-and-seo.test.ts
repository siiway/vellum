import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { canonicalHref } from "../src/shared/paths";
import { t } from "../src/shared/i18n";
import { buildRedirects } from "../src/build/redirects";
import { buildRobots, buildSitemap } from "../src/build/sitemap";
import { buildHeaders } from "../src/build/headers";
import { buildAgentFiles } from "../src/build/agents";
import type { VellumConfig } from "../src/shared/types";

const sampleSite: VellumConfig = {
  site: {
    title: "Test Docs",
    url: "https://docs.example.com",
    homepageRepo: "home",
    defaultLocale: "en",
    locales: [
      { code: "en", label: "English", prefix: "en-US" },
      { code: "zh", label: "中文", prefix: "zh-CN" },
    ],
    contentSignal: { search: true, "ai-input": true, "ai-train": false },
  },
  repos: [
    {
      slug: "home",
      source: "local",
      docsRoot: "",
      displayName: "Home",
      excludeFromSearch: true,
    },
    {
      slug: "prism",
      source: "local",
      docsRoot: "docs",
      displayName: "Prism",
    },
    {
      slug: "ver",
      source: "local",
      docsRoot: "",
      displayName: "Versioned",
      landingPage: "v1",
    },
  ],
};

describe("canonicalHref", () => {
  it("canonicalizes repo, locale code, homepage, and landingPage links", () => {
    assert.equal(canonicalHref("/prism/", sampleSite, "zh"), "/zh-CN/prism");
    assert.equal(canonicalHref("/zh/prism/", sampleSite, "en"), "/zh-CN/prism");
    assert.equal(canonicalHref("/en-US/home", sampleSite, "en"), "/en-US");
    assert.equal(canonicalHref("/ver", sampleSite, "en"), "/en-US/ver/v1");
    assert.equal(canonicalHref("https://example.com", sampleSite, "en"), "https://example.com");
  });

  it("does not treat a repo slug matching a locale code as a locale redirect", () => {
    const colliding: VellumConfig = {
      ...sampleSite,
      repos: [
        ...sampleSite.repos,
        { slug: "en", source: "local", docsRoot: "", displayName: "EN Repo" },
      ],
    };
    assert.equal(canonicalHref("/en/guide", colliding, "zh"), "/zh-CN/en/guide");
  });
});

describe("i18n", () => {
  it("falls back from region-qualified locale code to primary subtag before English", () => {
    assert.equal(t("zh", "ui.search"), "搜索");
    assert.equal(t("zh-CN", "ui.search"), "搜索");
    assert.equal(t("fr-FR", "ui.search"), "Search");
  });
});

describe("redirects, sitemap, robots, headers, and agent files", () => {
  it("generates locale, landingPage, and markdown redirects", () => {
    const rules = buildRedirects(sampleSite);
    assert.ok(rules.includes("/en /en-US 301"));
    assert.ok(rules.includes("/en-US/home /en-US 301"));
    assert.ok(rules.includes("/en-US/ver /en-US/ver/v1 302"));
    assert.ok(rules.includes("/.md /en-US.md 302"));
  });

  it("emits BCP-47 hreflang and x-default in sitemap.xml", () => {
    const xml = buildSitemap(sampleSite, "https://docs.example.com", {
      home: { en: ["index"], zh: ["index"] },
      prism: { en: ["index", "auth"], zh: ["index"] },
      ver: { en: ["v1"], zh: ["v1"] },
    });
    assert.ok(xml.includes('hreflang="en-US"'));
    assert.ok(xml.includes('hreflang="zh-CN"'));
    assert.ok(xml.includes('hreflang="x-default"'));
    assert.ok(!xml.includes('hreflang="en"'));
  });

  it("renders Content-Signal in robots.txt and canonical Link headers", () => {
    const robots = buildRobots(sampleSite, "https://docs.example.com");
    assert.ok(robots.includes("Content-Signal: search=yes, ai-input=yes, ai-train=no"));
    assert.ok(robots.includes("Sitemap: https://docs.example.com/sitemap.xml"));

    const headers = buildHeaders("https://docs.example.com");
    assert.ok(headers.includes('Link: <https://docs.example.com/:splat>; rel="canonical"'));

    const files = buildAgentFiles(sampleSite, "https://docs.example.com");
    assert.ok(files["/.well-known/agent-skills/index.json"]);
    assert.ok(files["/.well-known/ard.json"]);
    assert.ok(files["/.well-known/agent-skills/docs-example-com/SKILL.md"]);
  });
});
