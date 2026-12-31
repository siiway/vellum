// Build-time SVG sanitizer for externally rendered Mermaid diagrams (Kroki),
// custom SVG icons from repo configs (`socialLinks[].icon.svg`), and `.svg`
// images copied from docs repos into `_vellum/media/`.
//
// Parses with htmlparser2 (`html-dom-parser`) and re-serializes from the DOM
// tree, dropping active elements, XML namespace bypasses, event-handler
// attributes, and unsafe URL schemes so SVGs are safe both inline in HTML
// (`dangerouslySetInnerHTML`) and when opened directly as standalone
// `image/svg+xml`.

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
// Disallow `:` in element names so XML namespace prefixes (`<x:script>`,
// `<h:iframe>`, `<x:foreignObject>`) cannot bypass tag filtering in standalone
// `image/svg+xml` documents.
const VALID_TAG_RE = /^[a-zA-Z_][a-zA-Z0-9_.-]*$/;
const VALID_ATTR_RE = /^[a-zA-Z_:][a-zA-Z0-9_.:-]*$/;
const ALLOWED_PREFIXED_ATTRS = new Set([
  "xlink:href",
  "xlink:title",
  "xml:space",
  "xml:lang",
  "xml:id",
]);
const SAFE_FRAGMENT_RE = /^#[^\s]*$/;
const SVG_NS = "http://www.w3.org/2000/svg";
const XHTML_NS = "http://www.w3.org/1999/xhtml";
const XLINK_NS = "http://www.w3.org/1999/xlink";

export interface SanitizeSvgOptions {
  // Mermaid embeds HTML labels inside `<foreignObject>` — keep it for Kroki
  // diagrams (while still sanitizing its subtree), drop it for simple icons
  // and standalone repo SVGs.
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
  if (!VALID_TAG_RE.test(tag)) return "";
  const lower = tag.toLowerCase();
  if (BLOCKED_TAGS.has(lower)) return "";
  if (lower === "foreignobject" && !opts.allowForeignObject) return "";

  const attrs = serializeAttrs(lower, node.attribs ?? {}, opts);

  if (lower === "style") {
    if (!opts.allowStyle) return "";
    const rawCss = (node.children ?? [])
      .filter((c) => c.type === "text")
      .map((c) => c.data ?? "")
      .join("");
    const css = stripCssImports(rawCss)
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

function serializeAttrs(
  tagLower: string,
  attribs: Record<string, string>,
  opts: SanitizeSvgOptions,
): string {
  let out = "";
  for (const [name, value] of Object.entries(attribs)) {
    if (!VALID_ATTR_RE.test(name)) continue;
    const attrLower = name.toLowerCase();

    // Restrict XML namespace declarations so arbitrary prefixes (e.g.
    // `xmlns:x="..."`, `xmlns:xl="..."`) cannot introduce scriptable elements
    // or alternate xlink bindings in standalone `image/svg+xml` documents.
    if (attrLower === "xmlns") {
      const ns = value.trim();
      if (ns !== SVG_NS && !(opts.allowForeignObject && ns === XHTML_NS)) continue;
      out += ` ${name}="${escapeAttr(ns)}"`;
      continue;
    }
    if (attrLower.startsWith("xmlns:")) {
      if (attrLower === "xmlns:xlink" && value.trim() === XLINK_NS) {
        out += ` ${name}="${escapeAttr(XLINK_NS)}"`;
      }
      continue;
    }
    if (attrLower.includes(":") && !ALLOWED_PREFIXED_ATTRS.has(attrLower)) {
      continue;
    }

    const localAttr = attrLower.includes(":")
      ? attrLower.slice(attrLower.indexOf(":") + 1)
      : attrLower;
    // Strip all inline event handlers and form/srcdoc execution vectors.
    if (localAttr.startsWith("on")) continue;
    if (localAttr === "srcdoc" || localAttr === "formaction" || localAttr === "action") continue;

    if (localAttr === "href") {
      if (tagLower === "use") {
        // `<use>` may only reference same-document fragments, never external SVGs.
        if (!SAFE_FRAGMENT_RE.test(value.trim())) continue;
      } else if (tagLower === "image" || tagLower === "feimage") {
        if (!isSafeImageSrc(value)) continue;
      } else if (!isSafeHref(value)) {
        continue;
      }
    } else if (localAttr === "src") {
      if (!isSafeImageSrc(value)) continue;
    }

    out += ` ${name}="${escapeAttr(value)}"`;
  }
  return out;
}

function decodeCssIdent(raw: string): string {
  return raw.replace(/\\(?:([0-9a-fA-F]{1,6})[ \t\r\n\f]?|([^\n\r\f]))/g, (_, hex, ch) => {
    if (ch !== undefined) return ch;
    const cp = Number.parseInt(hex, 16);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
  });
}

// Strips CSS `@import` at-rules (including CSS backslash-escaped keywords like
// `@\69mport`, quoted strings containing `;`, and nested reassembly like
// `@im@import;port`), looping until fixed point.
function stripCssImports(css: string): string {
  const atIdentRe = /@((?:[a-zA-Z_-]|\\[0-9a-fA-F]{1,6}[ \t\r\n\f]?|\\[^\n\r\f])+)/g;
  let current = css;
  for (;;) {
    let out = "";
    let last = 0;
    atIdentRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = atIdentRe.exec(current)) !== null) {
      if (decodeCssIdent(m[1]!).toLowerCase() !== "import") continue;
      out += current.slice(last, m.index);
      // Advance past the `@import` statement, respecting quoted strings and comments.
      let i = m.index + m[0].length;
      let quote: '"' | "'" | null = null;
      while (i < current.length) {
        const ch = current[i]!;
        if (quote) {
          if (ch === "\\") i += 2;
          else {
            if (ch === quote) quote = null;
            i++;
          }
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
          i++;
        } else if (ch === "/" && current[i + 1] === "*") {
          const endComment = current.indexOf("*/", i + 2);
          i = endComment < 0 ? current.length : endComment + 2;
        } else if (ch === ";") {
          i++;
          break;
        } else if (ch === "}") {
          break;
        } else {
          i++;
        }
      }
      last = i;
      atIdentRe.lastIndex = i;
    }
    out += current.slice(last);
    if (out === current) return out;
    current = out;
  }
}

function escapeText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, "&quot;");
}
