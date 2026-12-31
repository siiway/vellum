// Command-palette style search. Keyboard nav (↑/↓/Enter/Esc), grouping by repo,
// recent searches, debounce indicator, and SPA-navigation hand-off.

import {
  Body1Strong,
  Button,
  Caption1,
  Dialog,
  DialogSurface,
  DialogBody,
  DialogContent,
  Input,
  mergeClasses,
  Spinner,
  Text,
  tokens,
} from "@fluentui/react-components";
import {
  Search20Regular,
  Search24Regular,
  Document24Regular,
  ArrowEnterLeft24Regular,
  ArrowUp16Regular,
  ArrowDown16Regular,
  Dismiss16Regular,
  Dismiss20Regular,
  History24Regular,
  Globe24Regular,
  ChevronRight20Regular,
} from "@fluentui/react-icons";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { makeStyles } from "../css";
import { useVellum } from "../context";
import { prependSiteBase } from "../../shared/paths";
import { isComposing } from "../keys";
import { addRecent, clearRecent, loadRecent, removeRecent } from "../recentSearches";

interface ExcerptOut {
  html: string;
  sectionSlug?: string;
  sectionTitle?: string;
}

interface SearchHit {
  title: string;
  // Title with `<mark>` wrapping matched terms — same convention as the
  // excerpts. Falls back to escaped `title` when no terms matched.
  titleHtml?: string;
  // Search returns up to 3 excerpts per hit. The dialog only shows the
  // first one to keep the result row compact; the full-page SearchPage shows
  // all of them.
  excerpts: ExcerptOut[];
  url: string;
  repo: string;
}

const useStyles = makeStyles({
  // Command-palette surface, as in Prism: pinned near the top rather than
  // centred, so the result list grows downwards without the input jumping.
  surface: {
    width: "min(640px, calc(100vw - 32px))",
    maxWidth: "640px",
    padding: 0,
    alignSelf: "flex-start",
    marginTop: "12vh",
    overflow: "hidden",
    borderRadius: tokens.borderRadiusXLarge,
    "@media (max-width: 640px)": { marginTop: "16px" },
  },
  body: { padding: 0 },
  content: { padding: 0 },
  inputWrap: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    paddingInline: "16px",
    minHeight: "52px",
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    "& > svg": {
      color: tokens.colorNeutralForeground3,
      flexShrink: 0,
    },
  },
  input: {
    flex: 1,
    paddingLeft: 0,
    "& input": { paddingLeft: 0 },
    "&::after": { display: "none" },
    /* eslint-disable @typescript-eslint/no-explicit-any */
    borderTop: "0 !important" as any,
    borderLeft: "0 !important" as any,
    borderRight: "0 !important" as any,
    borderBottom: "0 !important" as any,
    backgroundColor: "transparent !important" as any,
    /* eslint-enable @typescript-eslint/no-explicit-any */
  },
  closeBtn: {
    background: "transparent",
    border: "none",
    color: tokens.colorNeutralForeground3,
    cursor: "pointer",
    padding: "4px 6px",
    borderRadius: tokens.borderRadiusSmall,
    "&:hover": {
      backgroundColor: tokens.colorSubtleBackgroundHover,
      color: tokens.colorNeutralForeground1,
    },
  },
  status: {
    paddingInline: "16px",
    paddingBlock: "6px",
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  results: {
    maxHeight: "min(60vh, 480px)",
    overflowY: "auto",
    padding: "6px",
  },
  group: { marginBottom: "4px" },
  groupHeader: {
    display: "block",
    padding: "10px 10px 4px",
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
  },
  hit: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    padding: "8px 10px",
    borderRadius: tokens.borderRadiusMedium,
    color: tokens.colorNeutralForeground1,
    textDecoration: "none",
    cursor: "pointer",
  },
  hitActive: {
    backgroundColor: tokens.colorNeutralBackground1Hover,
  },
  hitIcon: {
    display: "inline-flex",
    flexShrink: 0,
    fontSize: "18px",
    color: tokens.colorNeutralForeground3,
  },
  hitText: { flex: 1, minWidth: 0 },
  hitTitle: {
    display: "block",
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase300,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    "& mark": {
      backgroundColor: tokens.colorPaletteYellowBackground2,
      color: tokens.colorPaletteYellowForeground1,
      paddingInline: "3px",
      borderRadius: "2px",
      fontWeight: tokens.fontWeightSemibold,
    },
    "& code": {
      fontFamily: tokens.fontFamilyMonospace,
      fontSize: "0.92em",
      paddingInline: "4px",
      paddingBlock: "1px",
      borderRadius: tokens.borderRadiusSmall,
      backgroundColor: tokens.colorNeutralBackground3,
    },
  },
  hitExcerpt: {
    display: "-webkit-box",
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
    marginTop: "2px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    lineHeight: 1.4,
    "& mark": {
      backgroundColor: tokens.colorPaletteYellowBackground2,
      color: tokens.colorPaletteYellowForeground1,
      paddingInline: "3px",
      borderRadius: "2px",
      fontWeight: tokens.fontWeightSemibold,
    },
    "& code": {
      fontFamily: tokens.fontFamilyMonospace,
      fontSize: "0.92em",
      paddingInline: "4px",
      paddingBlock: "1px",
      borderRadius: tokens.borderRadiusSmall,
      backgroundColor: tokens.colorNeutralBackground3,
      color: tokens.colorNeutralForeground1,
    },
  },
  hitMeta: {
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
    marginTop: "2px",
    display: "block",
    fontFamily: tokens.fontFamilyMonospace,
  },
  empty: {
    paddingInline: tokens.spacingHorizontalXXL,
    paddingBlock: tokens.spacingVerticalXXXL,
    textAlign: "center",
    color: tokens.colorNeutralForeground3,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: tokens.spacingVerticalM,
  },
  footer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "16px",
    padding: "8px 16px",
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
    "@media (max-width: 640px)": { display: "none" },
  },
  footerHints: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalM,
    flexWrap: "wrap",
  },
  hintRow: { display: "inline-flex", alignItems: "center", gap: "4px" },
  kbd: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: "18px",
    height: "18px",
    paddingInline: "5px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusSmall,
    color: tokens.colorNeutralForeground3,
    fontFamily: "inherit",
    fontSize: "11px",
    lineHeight: 1,
  },
  recentHeader: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "space-between",
    paddingRight: "6px",
  },
  recentText: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  recentRow: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    paddingRight: tokens.spacingHorizontalXS,
    borderRadius: tokens.borderRadiusMedium,
    color: tokens.colorNeutralForeground2,
    "&:hover": {
      backgroundColor: tokens.colorSubtleBackgroundHover,
      color: tokens.colorNeutralForeground1,
    },
  },
  recentBtn: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    paddingInline: tokens.spacingHorizontalM,
    paddingBlock: tokens.spacingVerticalXS,
    border: "none",
    background: "transparent",
    color: "inherit",
    fontFamily: "inherit",
    textAlign: "left",
    cursor: "pointer",
    borderRadius: tokens.borderRadiusMedium,
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "-2px",
    },
  },
  seeAllRow: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    paddingInline: tokens.spacingHorizontalM,
    paddingBlock: tokens.spacingVerticalS,
    marginInline: tokens.spacingHorizontalS,
    marginTop: tokens.spacingVerticalS,
    borderRadius: tokens.borderRadiusMedium,
    cursor: "pointer",
    color: tokens.colorNeutralForeground2,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    fontSize: tokens.fontSizeBase300,
    "&:hover": {
      backgroundColor: tokens.colorNeutralBackground1Hover,
      color: tokens.colorNeutralForeground1,
    },
    "& .seeAllArrow": { marginLeft: "auto", opacity: 0.7 },
  },
});

export interface SearchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function SearchDialog({ open, onOpenChange }: SearchDialogProps) {
  const styles = useStyles();
  const listboxId = useId();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [recent, setRecent] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { data, navigate, t } = useVellum();

  // Load recent searches on open.
  useEffect(() => {
    if (!open) {
      setQ("");
      setHits([]);
      setActiveIdx(0);
      return;
    }
    const timer = setTimeout(() => inputRef.current?.focus(), 50);
    setRecent(loadRecent());
    return () => clearTimeout(timer);
  }, [open]);

  // Debounced search.
  useEffect(() => {
    if (!q.trim()) {
      setHits([]);
      // A search still pending was cancelled, and its finally skips this.
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const { search } = await import("../../shared/search");
        const found = await search(data.config, {
          q,
          // A page of no repo (search, languages) searches every repo.
          repo: data.route.repoSlug ?? "*",
          limit: 10,
          locale: data.route.localeCode,
        });
        if (!cancelled) {
          setHits(found);
          setActiveIdx(0);
        }
      } catch (e) {
        console.error("[vellum] search failed", e);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [q, data.config, data.route.repoSlug, data.route.localeCode]);

  // Group hits by repo for headers.
  const grouped = useMemo(() => {
    const groups = new Map<string, SearchHit[]>();
    for (const h of hits) {
      const list = groups.get(h.repo) ?? [];
      list.push(h);
      groups.set(h.repo, list);
    }
    return [...groups.entries()];
  }, [hits]);

  // Flat list for keyboard navigation that preserves visual order.
  const flat = useMemo(() => grouped.flatMap(([, h]) => h), [grouped]);
  const multiRepo = useMemo(
    () => data.config.repos.filter((r) => !r.excludeFromSearch).length > 1,
    [data.config.repos],
  );
  const seeAllLabel = t(multiRepo ? "ui.search.seeAllResults" : "ui.search.seeAllResultsSingle");

  const persistRecent = useCallback((query: string) => setRecent(addRecent(query)), []);

  const goToHit = useCallback(
    (hit: SearchHit) => {
      persistRecent(q);
      onOpenChange(false);
      navigate(hit.url);
    },
    [navigate, onOpenChange, persistRecent, q],
  );

  // Escalate from the in-repo dialog to the full cross-repo /search page. Carries
  // the current query so the destination boots straight into results.
  const goToFullSearch = useCallback(() => {
    persistRecent(q);
    onOpenChange(false);
    const localePrefix =
      data.config.site.locales.find((l) => l.code === data.route.localeCode)?.prefix ?? "";
    const base = prependSiteBase(
      localePrefix ? `/${localePrefix}/search` : "/search",
      data.config.site.base,
    );
    navigate(q ? `${base}?q=${encodeURIComponent(q)}` : base);
  }, [
    navigate,
    onOpenChange,
    persistRecent,
    q,
    data.config.site.locales,
    data.config.site.base,
    data.route.localeCode,
  ]);

  // Keyboard navigation.
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // An input method's keys: Enter commits its text, not a result.
      if (isComposing(e.nativeEvent)) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((i) => Math.min(flat.length - 1, i + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter") {
        e.preventDefault();
        const hit = flat[activeIdx];
        if (hit) goToHit(hit);
      } else if (e.key === "Escape") {
        onOpenChange(false);
      }
    },
    [flat, activeIdx, goToHit, onOpenChange],
  );

  // Scroll active hit into view.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const el = list.querySelector<HTMLElement>(`[data-hit-index="${activeIdx}"]`);
    if (el) el.scrollIntoView({ block: "nearest" });
  }, [activeIdx]);

  return (
    <Dialog open={open} onOpenChange={(_, d) => onOpenChange(d.open)}>
      <DialogSurface className={styles.surface}>
        <DialogBody className={styles.body}>
          <DialogContent className={styles.content}>
            <div className={styles.inputWrap}>
              <Search20Regular />
              <Input
                ref={inputRef}
                className={styles.input}
                size="large"
                appearance="filled-lighter"
                placeholder={t("ui.search.placeholder")}
                value={q}
                onChange={(_, d) => setQ(d.value)}
                onKeyDown={onKeyDown}
                role="combobox"
                aria-expanded={grouped.length > 0}
                aria-controls={grouped.length > 0 ? listboxId : undefined}
                aria-activedescendant={
                  flat.length > 0 ? `${listboxId}-opt-${activeIdx}` : undefined
                }
                aria-autocomplete="list"
                aria-label={t("ui.search")}
                autoComplete="off"
                spellCheck={false}
              />
              {loading && <Spinner size="extra-tiny" />}
              <Button
                appearance="subtle"
                size="small"
                icon={<Dismiss20Regular />}
                onClick={() => onOpenChange(false)}
                aria-label={t("ui.search.close")}
              />
            </div>

            <div ref={listRef} className={styles.results}>
              {!q && recent.length > 0 && (
                <div className={styles.group}>
                  <div className={styles.recentHeader}>
                    <Caption1 className={styles.groupHeader}>{t("ui.search.recent")}</Caption1>
                    <Button
                      appearance="subtle"
                      size="small"
                      onClick={() => {
                        setRecent(clearRecent());
                        inputRef.current?.focus();
                      }}
                      aria-label={t("ui.search.clearRecent")}
                    >
                      {t("ui.search.clear")}
                    </Button>
                  </div>
                  {recent.map((r) => (
                    <div key={r} className={styles.recentRow}>
                      <button type="button" className={styles.recentBtn} onClick={() => setQ(r)}>
                        <History24Regular />
                        <Text className={styles.recentText}>{r}</Text>
                      </button>
                      <Button
                        appearance="subtle"
                        size="small"
                        icon={<Dismiss16Regular />}
                        onClick={() => {
                          setRecent(removeRecent(r));
                          inputRef.current?.focus();
                        }}
                        aria-label={`${t("ui.search.removeRecent")}: ${r}`}
                      />
                    </div>
                  ))}
                </div>
              )}

              {!q && recent.length === 0 && (
                <div className={styles.empty}>
                  <Search24Regular fontSize={40} />
                  <Body1Strong>{t("ui.search.start")}</Body1Strong>
                  <Caption1>{t("ui.search.shortcut")}</Caption1>
                </div>
              )}

              {q && !loading && hits.length === 0 && (
                <div className={styles.empty}>
                  <Search24Regular fontSize={40} />
                  <Body1Strong>
                    {t("ui.search.empty")} "{q}"
                  </Body1Strong>
                </div>
              )}

              {q && (
                <div
                  className={styles.seeAllRow}
                  onClick={goToFullSearch}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      goToFullSearch();
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  aria-label={`${seeAllLabel} "${q}"`}
                >
                  <Globe24Regular />
                  <span>
                    {seeAllLabel} "{q}"
                  </span>
                  <ChevronRight20Regular className="seeAllArrow" />
                </div>
              )}

              {grouped.length > 0 && (
                <div id={listboxId} role="listbox" aria-label={t("ui.search")}>
                  {grouped.map(([repo, items], groupIndex) => {
                    const showGroupHeader = multiRepo;
                    let runningIdx = 0;
                    // Find this group's starting index by summing earlier groups' sizes.
                    for (const [r, list] of grouped) {
                      if (r === repo) break;
                      runningIdx += list.length;
                    }
                    const groupLabelId = `${listboxId}-group-${groupIndex}`;
                    return (
                      <div
                        key={repo}
                        role={showGroupHeader ? "group" : undefined}
                        aria-labelledby={showGroupHeader ? groupLabelId : undefined}
                        className={styles.group}
                      >
                        {showGroupHeader && (
                          <Caption1
                            id={groupLabelId}
                            role="presentation"
                            className={styles.groupHeader}
                          >
                            {repo}
                          </Caption1>
                        )}
                        {items.map((h, j) => {
                          const idx = runningIdx + j;
                          const isActive = idx === activeIdx;
                          return (
                            <div
                              key={h.url}
                              id={`${listboxId}-opt-${idx}`}
                              className={mergeClasses(styles.hit, isActive && styles.hitActive)}
                              data-hit-index={idx}
                              onMouseEnter={() => setActiveIdx(idx)}
                              onClick={() => goToHit(h)}
                              role="option"
                              aria-selected={isActive}
                            >
                              <Document24Regular className={styles.hitIcon} />
                              <div className={styles.hitText}>
                                {/* Plain `span` — FluentUI's `Text` filters out
                                    `dangerouslySetInnerHTML` (not in its allowed
                                    native-props list), so the highlighted HTML
                                    never reaches the DOM through it. */}
                                <span
                                  className={styles.hitTitle}
                                  dangerouslySetInnerHTML={{
                                    __html: h.titleHtml ?? escapeHtml(h.title),
                                  }}
                                />
                                <span
                                  className={styles.hitExcerpt}
                                  dangerouslySetInnerHTML={{
                                    __html: h.excerpts[0]?.html ?? "",
                                  }}
                                />
                                <Text className={styles.hitMeta}>{h.url}</Text>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className={styles.footer}>
              <div className={styles.footerHints}>
                <span className={styles.hintRow}>
                  <span className={styles.kbd}>
                    <ArrowUp16Regular />
                  </span>
                  <span className={styles.kbd}>
                    <ArrowDown16Regular />
                  </span>{" "}
                  {t("ui.search.navigate")}
                </span>
                <span className={styles.hintRow}>
                  <span className={styles.kbd}>
                    <ArrowEnterLeft24Regular style={{ width: 12, height: 12 }} />
                  </span>{" "}
                  {t("ui.search.openHint")}
                </span>
                <span className={styles.hintRow}>
                  <span className={styles.kbd}>esc</span> {t("ui.search.close").toLowerCase()}
                </span>
              </div>
              {hits.length > 0 && (
                <Caption1>
                  {hits.length} {hits.length === 1 ? t("ui.search.result") : t("ui.search.results")}
                </Caption1>
              )}
            </div>
          </DialogContent>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

// Defensive: a hit without titleHtml falls back to its plain title, escaped
// the way excerpts are.
function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
