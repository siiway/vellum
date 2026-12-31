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
    assignHeadingAnchors(state.tokens, slugCounts, sink);
    return false;
  });
}

type BlockToken = ReturnType<MarkdownIt["parse"]>[number];

// Assign unique `id` attributes to every heading, recursing into `ops_tabs`
// panes (sharing `slugCounts` for uniqueness, without adding tab-internal
// headings to the top-level page outline).
function assignHeadingAnchors(
  tokens: BlockToken[],
  slugCounts: Map<string, number>,
  sink?: OutlineSink,
): void {
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.type === "ops_tabs") {
      const tabs = (token.meta as { tabs?: Array<{ innerTokens: BlockToken[] }> } | null)?.tabs;
      if (tabs) {
        for (const tab of tabs) assignHeadingAnchors(tab.innerTokens, slugCounts, undefined);
      }
      continue;
    }
    if (token.type !== "heading_open") continue;
    const inline = tokens[i + 1];
    if (!inline || inline.type !== "inline") continue;

    const children = inline.children ?? [];
    // Build both plain text and safe HTML directly from inline tokens (never
    // via `md.renderer.renderInline` with `html: true`), so attribute syntax
    // stripped by markdown-it-attrs never leaks and raw `<script>` / event
    // handler HTML inside headings cannot bypass `dropScripts` via Outline.
    const rendered = renderHeadingOutline(children);
    const text = children.length > 0 ? rendered.text : inline.content;
    const html = rendered.html;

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

type InlineToken = NonNullable<ReturnType<MarkdownIt["parse"]>[number]["children"]>[number];

const SAFE_OUTLINE_HTML_TAG = /^<\/?(?:sub|sup|kbd|mark|abbr)\s*>$/i;

function renderHeadingOutline(children: InlineToken[]): {
  text: string;
  html: string;
} {
  let text = "";
  let html = "";
  for (let k = 0; k < children.length; k++) {
    const c = children[k]!;
    if (c.type === "html_inline") {
      if (/^<(?:script|style)(?=[\s/>])/i.test(c.content)) {
        const tag = /^<style/i.test(c.content) ? "style" : "script";
        const closeRe = new RegExp(`^</${tag}(?:[\\s/>][^>]*)?>$`, "i");
        while (
          k + 1 < children.length &&
          !(children[k + 1]!.type === "html_inline" && closeRe.test(children[k + 1]!.content))
        ) {
          k++;
        }
        k++;
        continue;
      }
      if (SAFE_OUTLINE_HTML_TAG.test(c.content.trim())) {
        html += c.content.trim();
      }
      continue;
    }
    switch (c.type) {
      case "text":
      case "emoji":
        text += c.content;
        html += escapeHtml(c.content);
        break;
      case "code_inline":
        text += c.content;
        html += `<code>${escapeHtml(c.content)}</code>`;
        break;
      case "ops_xref": {
        const m = (c.meta ?? {}) as { target?: string; display?: string };
        const label = m.display ?? m.target ?? "";
        text += label;
        html += `<code>${escapeHtml(label)}</code>`;
        break;
      }
      case "softbreak":
      case "hardbreak":
        text += " ";
        html += " ";
        break;
      case "em_open":
        html += "<em>";
        break;
      case "em_close":
        html += "</em>";
        break;
      case "strong_open":
        html += "<strong>";
        break;
      case "strong_close":
        html += "</strong>";
        break;
      case "s_open":
        html += "<s>";
        break;
      case "s_close":
        html += "</s>";
        break;
      case "math_inline":
        text += c.content;
        html += `<code>${escapeHtml(c.content)}</code>`;
        break;
      default:
        // Links are unwrapped (Outline wraps each item in `<a href="#slug">`);
        // other non-text tokens are omitted from the outline label.
        break;
    }
  }
  return { text: text.trim(), html: html.trim() };
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
