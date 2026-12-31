import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeInternal, renderMarkdown } from "../src/build/markdown/index";
import { slugify } from "../src/build/markdown/anchors";
import { extractCodeSlice } from "../src/build/markdown/ops-includes";
import { pageMarkdown } from "../src/build/page-markdown";
import type { LinkContext } from "../src/build/markdown/links";
import { isStaticBlock, leanAst, type Block } from "../src/shared/markdown";

const baseCtx: LinkContext = {
  currentUrl: "/en-US/demo/guide/intro",
  repoUrlBase: "/en-US/demo",
  localePrefix: "en-US",
  localeCode: "en",
  localeSrcDir: "",
  otherLocales: [{ srcDir: "zh", repoUrlBase: "/zh-CN/demo" }],
  pageIsIndex: false,
  resolveXref: (slug, rest) => `/en-US/${slug}/${rest.replace(/\.md$/, "")}`,
};

describe("markdown pipeline", () => {
  it("renders footnotes into AST nodes with references and backrefs", async () => {
    const md = [
      "Alpha[^one], again[^one], and beta[^two].",
      "",
      "[^one]: First **note**.",
      "[^two]:",
      "    ```txt",
      "    fenced note",
      "    ```",
    ].join("\n");
    const out = await renderMarkdown({ source: md, linkContext: baseCtx });
    const para = out.ast.blocks[0];
    assert.equal(para?.type, "paragraph");
    const refs = para.children.filter((n) => n.type === "footnoteRef");
    assert.equal(refs.length, 3);
    assert.equal(refs[0]!.id, 0);
    assert.equal(refs[1]!.id, 0);
    assert.equal(refs[1]!.subId, 1);
    assert.equal(refs[2]!.id, 1);

    const footnotes = out.ast.blocks.find((b) => b.type === "footnotes");
    assert.ok(footnotes && footnotes.type === "footnotes");
    assert.equal(footnotes.items.length, 2);
    // Repeated ref emits two backrefs (subId 0 and 1) inside the paragraph.
    const firstItemPara = footnotes.items[0]?.children[0];
    assert.equal(firstItemPara?.type, "paragraph");
    const firstBackrefs = firstItemPara.children.filter((n) => n.type === "footnoteBackref");
    assert.equal(firstBackrefs.length, 2);
    assert.deepEqual(
      firstBackrefs.map((b) => [b.id, b.subId]),
      [
        [0, 0],
        [0, 1],
      ],
    );
    // Non-paragraph footnote (ending in a fence) emits a standalone backref paragraph.
    const secondItemLast = footnotes.items[1]?.children.at(-1);
    assert.equal(secondItemLast?.type, "paragraph");
    const secondBackrefs = secondItemLast.children.filter((n) => n.type === "footnoteBackref");
    assert.equal(secondBackrefs.length, 1);
    assert.equal(secondBackrefs[0]?.id, 1);

    assert.equal(isStaticBlock(footnotes), false);
    const lean = leanAst(out.ast);
    assert.equal(lean.blocks[0]?.type, "prerendered");
  });

  it("preserves explicit {#custom-id} anchors and slugifies Unicode headings", async () => {
    const md = [
      "## Custom Title {#my-anchor}",
      "## Duplicate",
      "## Duplicate",
      "## Café & Résumé",
      "## 日本語ガイド",
      "## 한국어",
      "## Безопасность",
    ].join("\n\n");
    const out = await renderMarkdown({ source: md, linkContext: baseCtx });
    const headings = out.ast.blocks.filter(
      (b): b is Extract<Block, { type: "heading" }> => b.type === "heading",
    );
    assert.deepEqual(
      headings.map((h) => h.id),
      [
        "my-anchor",
        "duplicate",
        "duplicate-1",
        "cafe-resume",
        "日本語ガイド",
        "한국어",
        "безопасность",
      ],
    );
    assert.equal(out.flatOutline[0]?.text, "Custom Title");
    assert.equal(out.flatOutline[0]?.slug, "my-anchor");
    assert.equal(out.flatOutline[0]?.html, "Custom Title");
    assert.equal(slugify("v1.0.0"), "v100");
  });

  it("keeps containers and OPS blocks intact when code fences inside show closing markers", async () => {
    const md = [
      "::: details Show syntax",
      "```md",
      "::: tip",
      "example",
      ":::",
      "```",
      "Still inside details.",
      ":::",
      "",
      "::: row :::",
      '::: column span="6" :::',
      "```md",
      ":::column-end:::",
      ":::row-end:::",
      "```",
      "::: column-end :::",
      "::: row-end :::",
    ].join("\n");
    const out = await renderMarkdown({ source: md, linkContext: baseCtx });
    const details = out.ast.blocks[0];
    assert.equal(details?.type, "callout");
    if (details?.type === "callout") {
      assert.equal(details.kind, "details");
      assert.equal(details.children.length, 2);
      assert.equal(details.children[0]?.type, "code");
      assert.equal(details.children[1]?.type, "paragraph");
    }
    const row = out.ast.blocks[1];
    assert.equal(row?.type, "opsRow");
    if (row?.type === "opsRow") {
      assert.equal(row.children.length, 1);
      assert.equal(row.children[0]?.type, "opsColumn");
    }
  });

  it("handles nested GFM alerts and does not corrupt earlier blockquotes", async () => {
    const md = [
      "> ```txt",
      "> plain quote with code",
      "> ```",
      "",
      "> [!NOTE]",
      "> Outer note.",
      ">",
      "> > [!TIP]",
      "> > Inner tip.",
      "",
      "After alerts.",
    ].join("\n");
    const out = await renderMarkdown({ source: md, linkContext: baseCtx });
    assert.equal(out.ast.blocks[0]?.type, "blockquote");
    assert.equal(out.ast.blocks[1]?.type, "callout");
    if (out.ast.blocks[1]?.type === "callout") {
      assert.equal(out.ast.blocks[1].kind, "note");
      assert.equal(out.ast.blocks[1].children[1]?.type, "callout");
    }
    assert.equal(out.ast.blocks[2]?.type, "paragraph");
  });

  it("stops OPS tabs at non-tab headings, supports inline code in tab titles, and assigns heading IDs inside tabs", async () => {
    const md = [
      "## [`C#`](#tab/cs)",
      "### Setup {#cs-setup}",
      "- [x] Ready :rocket:",
      "",
      "## [Python](#tab/py)",
      "### Install",
      "Python content",
      "",
      "## Next Section",
      "Outside tabs.",
    ].join("\n");
    const out = await renderMarkdown({ source: md, linkContext: baseCtx });
    assert.equal(out.ast.blocks[0]?.type, "opsTabs");
    if (out.ast.blocks[0]?.type === "opsTabs") {
      assert.deepEqual(
        out.ast.blocks[0].tabs.map((t) => [t.id, t.title]),
        [
          ["cs", "C#"],
          ["py", "Python"],
        ],
      );
      const tab1Heading = out.ast.blocks[0].tabs[0]?.children[0];
      const tab1List = out.ast.blocks[0].tabs[0]?.children[1];
      const tab2Heading = out.ast.blocks[0].tabs[1]?.children[0];
      assert.equal(tab1Heading?.type, "heading");
      assert.equal(tab2Heading?.type, "heading");
      assert.equal(tab1Heading.id, "cs-setup");
      assert.equal(tab2Heading.id, "install");
      assert.equal(tab1List?.type, "list");
      if (tab1List?.type === "list") {
        assert.equal(tab1List.items[0]?.checked, true);
        assert.ok(JSON.stringify(tab1List).includes("🚀"));
      }
    }
    assert.equal(out.ast.blocks[1]?.type, "heading");
    assert.equal(out.ast.blocks[2]?.type, "paragraph");
    // Tab-internal headings stay out of the top-level outline.
    assert.deepEqual(
      out.flatOutline.map((n) => n.slug),
      ["next-section"],
    );

    // Unclosed ops-tabs must not swallow trailing page-level footnotes.
    const tabsWithFootnotes = [
      "Intro[^1].",
      "",
      "## [Win](#tab/win)",
      "Win body.",
      "",
      "## [Mac](#tab/mac)",
      "Mac body.",
      "",
      "[^1]: Page-level footnote.",
    ].join("\n");
    const fnOut = await renderMarkdown({ source: tabsWithFootnotes, linkContext: baseCtx });
    assert.deepEqual(
      fnOut.ast.blocks.map((b) => b.type),
      ["paragraph", "opsTabs", "footnotes"],
    );

    // A lower-level tab group closes when a higher-level tab group begins.
    const nestedLevelTabs = [
      "### [Sub A](#tab/sa)",
      "Sub A body.",
      "",
      "### [Sub B](#tab/sb)",
      "Sub B body.",
      "",
      "## [Main 1](#tab/m1)",
      "Main 1 body.",
      "",
      "## [Main 2](#tab/m2)",
      "Main 2 body.",
    ].join("\n");
    const levelOut = await renderMarkdown({ source: nestedLevelTabs, linkContext: baseCtx });
    assert.deepEqual(
      levelOut.ast.blocks.map((b) => b.type),
      ["opsTabs", "opsTabs"],
    );
  });

  it("renders inline, display, and numbered (eqno) math to SVG HTML", async () => {
    const md = ["Inline $a^2 + b^2 = c^2$.", "", "$$", "E = mc^2 \\tag{1}", "$$"].join("\n");
    const out = await renderMarkdown({ source: md, linkContext: baseCtx });
    const para = out.ast.blocks[0];
    assert.equal(para?.type, "paragraph");
    assert.ok(para.children.some((c) => c.type === "html" && c.value.includes("<svg")));
    const mathBlock = out.ast.blocks[1];
    assert.equal(mathBlock?.type, "html");
    if (mathBlock?.type === "html") {
      assert.ok(mathBlock.value.includes("<svg"));
    }
  });

  it("keeps plain title/description from home frontmatter while rendering inline hero HTML", async () => {
    const md = [
      "---",
      "layout: home",
      "hero:",
      "  name: Vellum & Friends",
      "  tagline: Powered by `Shiki` & Fluent",
      "---",
    ].join("\n");
    const out = await renderMarkdown({ source: md, linkContext: baseCtx });
    assert.equal(out.title, "Vellum & Friends");
    assert.equal(out.description, "Powered by `Shiki` & Fluent");
    const hero = out.frontmatter.hero as Record<string, string>;
    assert.ok(hero.tagline?.includes("<code>Shiki</code>"));
  });

  it("parses opsImage caption attribute", async () => {
    const md = `:::image source="https://example.com/a.png" alt-text="Alt" caption="Figure 1":::`;
    const out = await renderMarkdown({ source: md, linkContext: baseCtx });
    const img = out.ast.blocks[0];
    assert.equal(img?.type, "opsImage");
    if (img?.type === "opsImage") {
      assert.equal(img.caption, "Figure 1");
    }
  });
});

describe("extractCodeSlice", () => {
  const sample = ["// #region demo", "  const a = 1;", "  const b = 2;", "// #endregion"].join(
    "\n",
  );

  it("extracts region, dedents, and resolves highlight lines", () => {
    const slice = extractCodeSlice(sample, { region: "demo", highlight: "2" });
    assert.ok(slice);
    assert.equal(slice.code, "const a = 1;\nconst b = 2;");
    assert.deepEqual(slice.highlightLines, [2]);
  });

  it("returns null when a requested region does not exist", () => {
    assert.equal(extractCodeSlice(sample, { region: "missing" }), null);
  });
});

describe("link rewriting & pageMarkdown", () => {
  it("normalizes relative, docs-root, cross-locale, and xref links", () => {
    assert.equal(normalizeInternal("./setup.md#top", baseCtx), "/en-US/demo/guide/setup#top");
    assert.equal(normalizeInternal("/zh/guide/intro.md", baseCtx), "/zh-CN/demo/guide/intro");
    assert.equal(normalizeInternal("@prism/auth.md", baseCtx), "/en-US/prism/auth");
    assert.equal(
      normalizeInternal("https://example.com/x.md", baseCtx),
      "https://example.com/x.md",
    );
  });

  it("rewrites markdown links while skipping images and handling escaped backslashes", async () => {
    const md = [
      "See [setup](./setup.md) and ![alt](./pic.png) and [escaped \\\\](./other.md).",
      "",
      "```md",
      "[untouched](./nope.md)",
      "```",
    ].join("\n");
    const rendered = await renderMarkdown({ source: md, linkContext: baseCtx });
    const out = pageMarkdown(md, rendered, baseCtx);
    assert.ok(out.includes("[setup](/en-US/demo/guide/setup.md)"));
    assert.ok(out.includes("![alt](./pic.png)"));
    assert.ok(out.includes("[escaped \\\\](/en-US/demo/guide/other.md)"));
    assert.ok(out.includes("[untouched](./nope.md)"));
  });
});
