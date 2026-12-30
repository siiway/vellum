import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildSearchIndex } from "../src/build/search-index";
import { highlightText } from "../src/shared/search";
import { endsInBareQualifier, suggestQuery } from "../src/web/querySuggestions";

describe("buildSearchIndex", () => {
  it("matches heading anchor slugs for custom IDs, duplicates, dots, and inline code", () => {
    const raw = [
      "---",
      "title: Guide",
      "---",
      "",
      "# Guide",
      "",
      "## Custom {#custom-anchor}",
      "Alpha content.",
      "",
      "## `config` v1.0.0",
      "Beta content.",
      "",
      "## Repeat",
      "First.",
      "",
      "## Repeat",
      "Second.",
      "",
      "## See [the guide](./guide.md)",
      "Link heading.",
      "",
      "## Using <Button> component",
      "Html heading.",
      "",
      "## foo--bar",
      "Dash heading.",
      "",
      "## Using `--flag` option",
      "Code dash heading.",
    ].join("\n");
    const index = buildSearchIndex([{ url: "/en-US/demo/guide", path: "guide.md", raw }], "Demo");
    const doc = index.docs[0]!;
    assert.deepEqual(
      doc.sections.map((s) => s.slug),
      [
        "guide",
        "custom-anchor",
        "config-v100",
        "repeat",
        "repeat-1",
        "see-the-guide",
        "using-component",
        "foobar",
        "using-flag-option",
      ],
    );
  });

  it("strips fenced tilde blocks, HTML tags, and OPS directives, and prunes truncated sections", () => {
    const longBody = "word ".repeat(3000);
    const raw = [
      "---",
      "title: Long",
      "---",
      "",
      ":::row:::",
      "<div>visible text</div>",
      ":::row-end:::",
      "",
      "~~~ts",
      "const hiddenInFence = 1;",
      "~~~",
      "",
      longBody,
      "",
      "## Past Truncation Limit",
      "Tail text.",
    ].join("\n");
    const index = buildSearchIndex([{ url: "/en-US/demo/long", path: "long.md", raw }], "Demo");
    const doc = index.docs[0]!;
    assert.ok(doc.text.includes("visible text"));
    assert.ok(!doc.text.includes(":::row:::"));
    assert.ok(!doc.text.includes("<div>"));
    assert.ok(!doc.text.includes("hiddenInFence"));
    assert.ok(doc.sections.every((s) => s.offset < doc.text.length));
  });
});

describe("highlightText", () => {
  it("does not corrupt HTML entities when searching for amp, lt, or gt", () => {
    assert.equal(highlightText("A & B < C > D", ["amp", "lt", "gt"]), "A &amp; B &lt; C &gt; D");
  });

  it("highlights queries containing raw HTML characters safely", () => {
    assert.equal(
      highlightText("Use <Button> & <Card>", ["<button>"]),
      "Use <mark>&lt;Button&gt;</mark> &amp; &lt;Card&gt;",
    );
    assert.equal(highlightText("a & b", ["a & b"]), "<mark>a &amp; b</mark>");
  });

  it("prefers longest match without nested <mark> tags and preserves code spans", () => {
    assert.equal(
      highlightText("See `configuration` and config", ["config", "configuration"]),
      "See <code><mark>configuration</mark></code> and <mark>config</mark>",
    );
  });
});

describe("querySuggestions", () => {
  const qualifiers = [
    { key: "title", detail: "Title" },
    { key: "repo", detail: "Repo" },
  ];
  const repos = [
    { slug: "prism", displayName: "Prism" },
    { slug: "glint", displayName: "Glint" },
  ];

  it("suggests qualifiers and repo slugs", () => {
    assert.deepEqual(
      suggestQuery("tit", 3, qualifiers, repos).map((s) => s.label),
      ["title:"],
    );
    assert.deepEqual(
      suggestQuery("repo:p", 6, qualifiers, repos).map((s) => s.label),
      ["repo:prism"],
    );
    assert.deepEqual(suggestQuery('"tit', 4, qualifiers, repos), []);
    assert.equal(endsInBareQualifier("foo repo:"), true);
    assert.equal(endsInBareQualifier("foo repo:prism"), false);
  });
});
