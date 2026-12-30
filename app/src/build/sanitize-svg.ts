// Build-time SVG sanitizer for externally rendered Mermaid diagrams (Kroki)
// and custom SVG icons from repo configs (`socialLinks[].icon.svg`).
//
// Parses with htmlparser2 (`html-dom-parser`) and re-serializes from the DOM
// tree, dropping active elements, event-handler attributes, and unsafe URL
// schemes so embedded SVGs cannot execute script via dangerouslySetInnerHTML.

import htmlToDOM from "html-dom-parser/lib/server/html-to-dom";
import { isSafeHref, isSafeImageSrc } from "../shared/url";

interface DomNode {
  type: string;
  name?: string;
  attribs?: Record<string, string>;
  children?: DomNode[];
  data?: string;
}

const BLOCKED_TAGS = new Set([
  "script",
  "iframe",
  "object",
  "embed",
  "applet",
  "base",
  "meta",
  "link",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "audio",
  "video",
  "source",
  "track",
  "set",
  "animate",
  "animatemotion",
  "animatetransform",
  "mpath",
  "handler",
  "listener",
  "discard",
]);

const HTML_VOID_TAGS = new Set(["br", "hr", "img", "wbr", "col"]);
const VALID_NAME_RE = /^[a-zA-Z_:][a-zA-Z0-9_.:-]*$/;
const SAFE_FRAGMENT_RE = /^#[^\s]*$/;

export interface SanitizeSvgOptions {
  // Mermaid embeds HTML labels inside `<foreignObject>` — keep it for Kroki
  // diagrams (while still sanitizing its subtree), drop it for simple icons.
  allowForeignObject?: boolean;
  // Mermaid diagrams ship an inline `<style>` block; custom repo icon SVGs
  // must not inject global CSS into the page.
  allowStyle?: boolean;
}

// Sanitizes an SVG string. Returns `""` when the input does not contain a
// top-level `<svg>` element.
export function sanitizeSvg(svg: string, opts: SanitizeSvgOptions = {}): string {
  const nodes = (htmlToDOM as (html: string, options?: unknown) => DomNode[])(svg, {
    lowerCaseTags: false,
    lowerCaseAttributeNames: false,
    recognizeSelfClosing: true,
  });
  const root = nodes.find((n) => n.type === "tag" && n.name?.toLowerCase() === "svg");
  if (!root) return "";
  return serializeNode(root, opts);
}

function serializeNode(node: DomNode, opts: SanitizeSvgOptions): string {
  if (node.type === "text") {
    return escapeText(node.data ?? "");
  }
  if (node.type !== "tag" && node.type !== "style") {
    return "";
  }
  const tag = node.name ?? "";
  if (!VALID_NAME_RE.test(tag)) return "";
  const lower = tag.toLowerCase();
  if (BLOCKED_TAGS.has(lower)) return "";
  if (lower === "foreignobject" && !opts.allowForeignObject) return "";

  const attrs = serializeAttrs(lower, node.attribs ?? {});

  if (lower === "style") {
    if (!opts.allowStyle) return "";
    const css = (node.children ?? [])
      .filter((c) => c.type === "text")
      .map((c) => c.data ?? "")
      .join("")
      // Strip CSS @import rules so external SVGs cannot load remote stylesheets.
      .replace(/@import\b[^;]*(?:;|$)/gi, "")
      // Escape every `<` as a CSS escape (`\3c `) so entity/CDATA-decoded
      // markup (`&lt;script&gt;`, `&lt;img&gt;`, `</style>`) can never be
      // parsed as tags inside SVG foreign-content DATA state, while preserving
      // combinators like `#a > .b`.
      .replace(/</g, "\\3c ");
    return `<${tag}${attrs}>${css}</${tag}>`;
  }

  if (HTML_VOID_TAGS.has(lower)) {
    return `<${tag}${attrs} />`;
  }

  const inner = (node.children ?? []).map((c) => serializeNode(c, opts)).join("");
  return `<${tag}${attrs}>${inner}</${tag}>`;
}

function serializeAttrs(tagLower: string, attribs: Record<string, string>): string {
  let out = "";
  for (const [name, value] of Object.entries(attribs)) {
    if (!VALID_NAME_RE.test(name)) continue;
    const attrLower = name.toLowerCase();
    // Strip all inline event handlers and form/srcdoc execution vectors.
    if (attrLower.startsWith("on")) continue;
    if (attrLower === "srcdoc" || attrLower === "formaction" || attrLower === "action") continue;

    if (attrLower === "href" || attrLower === "xlink:href") {
      if (tagLower === "use") {
        // `<use>` may only reference same-document fragments, never external SVGs.
        if (!SAFE_FRAGMENT_RE.test(value.trim())) continue;
      } else if (tagLower === "image" || tagLower === "feimage") {
        if (!isSafeImageSrc(value)) continue;
      } else if (!isSafeHref(value)) {
        continue;
      }
    } else if (attrLower === "src") {
      if (!isSafeImageSrc(value)) continue;
    }

    out += ` ${name}="${escapeAttr(value)}"`;
  }
  return out;
}

function escapeText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, "&quot;");
}
