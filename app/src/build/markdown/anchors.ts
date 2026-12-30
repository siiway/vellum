// Header anchors + outline extraction.
// We don't reuse markdown-it-anchor because we want to deterministically derive slugs
// and capture them in a sidecar list during render for the right-hand outline.

import type MarkdownIt from "markdown-it";
import type { OutlineNode } from "../../shared/types";

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

export interface OutlineSink {
  outline: OutlineNode[];
}

export function applyAnchorsAndOutline(md: MarkdownIt, defaultSink?: OutlineSink) {
  // Use `push` (not `after("inline")`) so this runs AFTER `markdown-it-attrs`'s
  // `curly_attributes` rule: explicit `{#custom-id}` is already parsed onto
  // `heading_open` and stripped from `inline.children` before we derive the
  // outline text, HTML, and slug.
  md.core.ruler.push("vellum-anchors", (state) => {
    const sink =
      (state.env as { outlineSink?: OutlineSink } | undefined)?.outlineSink ?? defaultSink;
    const slugCounts = new Map<string, number>();
    if (sink) sink.outline.length = 0;

    for (let i = 0; i < state.tokens.length; i++) {
      const token = state.tokens[i]!;
      if (token.type !== "heading_open") continue;
      const inline = state.tokens[i + 1];
      if (!inline || inline.type !== "inline") continue;

      const children = inline.children ?? [];
      // Build plain text from inline children (rather than raw `inline.content`)
      // so attribute syntax like `{#custom-id}` already stripped by
      // markdown-it-attrs never leaks into the outline text or page title.
      const text =
        children
          .map((c) => (c.type === "text" || c.type === "code_inline" ? c.content : ""))
          .join("")
          .trim() || inline.content;
      // Render the inline children to HTML so the outline preserves `<code>`,
      // emphasis, links etc. — matches what the heading actually looks like.
      const html = md.renderer.renderInline(children, md.options, {});

      // Respect an explicit `{#custom-id}` set earlier by markdown-it-attrs.
      const explicit = token.attrGet("id")?.trim();
      const base = explicit || slugify(text);
      const count = slugCounts.get(base) ?? 0;
      const slug = count === 0 ? base : `${base}-${count}`;
      slugCounts.set(base, count + 1);
      token.attrSet("id", slug);

      if (sink) {
        const depth = parseInt(token.tag.slice(1), 10);
        sink.outline.push({ depth, text, html, slug });
      }
      // We don't inject a # anchor here - the React heading renderer adds a Fluent <Link>
      // so it can take part in the SPA's click interception and theme tokens.
    }
    return false;
  });
}

// Group flat outline into a nested tree by depth (h2 -> h3 -> ...).
export function nestOutline(flat: OutlineNode[]): OutlineNode[] {
  const root: OutlineNode = { depth: 0, text: "", slug: "", children: [] };
  const stack: OutlineNode[] = [root];
  for (const node of flat) {
    if (node.depth === 1) continue; // page title is rendered separately
    while (stack.length > 1 && stack[stack.length - 1]!.depth >= node.depth) stack.pop();
    const parent = stack[stack.length - 1]!;
    parent.children = parent.children ?? [];
    const fresh: OutlineNode = { ...node, children: [] };
    parent.children.push(fresh);
    stack.push(fresh);
  }
  return root.children ?? [];
}
