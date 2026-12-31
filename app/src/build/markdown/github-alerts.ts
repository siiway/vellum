// GitHub Flavored Markdown alerts: > [!NOTE] / [!TIP] / [!IMPORTANT] / [!WARNING] / [!CAUTION]
// Transforms the leading paragraph of a blockquote into a callout matching ::: containers.

import type MarkdownIt from "markdown-it";

const ALERT_TYPES = new Set(["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"]);

export function applyGithubAlerts(md: MarkdownIt): void {
  md.core.ruler.after("block", "github-alerts", (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i]!.type !== "blockquote_open") continue;
      // Only inspect the blockquote's own leading paragraph (never scan past
      // blockquote_close into subsequent blocks).
      if (tokens[i + 1]?.type !== "paragraph_open" || tokens[i + 2]?.type !== "inline") continue;
      const inline = tokens[i + 2]!;
      if (!inline.content) continue;
      const m = inline.content.match(
        /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n([\s\S]*))?$/,
      );
      if (!m || !ALERT_TYPES.has(m[1]!)) continue;
      const kind = m[1]!.toLowerCase();
      const rest = m[2] ?? "";

      // Find the matching blockquote_close before mutating openTok.
      let depth = 1;
      let j = i + 1;
      for (; j < tokens.length; j++) {
        if (tokens[j]!.type === "blockquote_open") depth++;
        else if (tokens[j]!.type === "blockquote_close") {
          depth--;
          if (depth === 0) break;
        }
      }

      // Rewrite this blockquote into a callout div.
      const openTok = tokens[i]!;
      openTok.type = "html_block";
      openTok.content = `<div class="vellum-callout vellum-callout-${kind}" data-callout="${kind}"><p class="vellum-callout-title">${m[1]}</p>\n`;
      openTok.block = true;
      openTok.tag = "";

      if (j < tokens.length) {
        const closeTok = tokens[j]!;
        closeTok.type = "html_block";
        closeTok.content = "</div>\n";
        closeTok.block = true;
        closeTok.tag = "";
      }

      if (rest.trim()) {
        inline.content = rest;
      } else if (tokens[i + 3]?.type === "paragraph_close") {
        // The first line only carried `[!NOTE]` (followed by a blank line and
        // another block) — drop the now-empty paragraph tokens.
        tokens.splice(i + 1, 3);
      } else {
        inline.content = "";
      }
    }
    return false;
  });
}
