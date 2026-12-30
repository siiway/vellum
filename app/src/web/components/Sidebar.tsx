import { Link, mergeClasses, tokens, Text } from "@fluentui/react-components";
import { ChevronDown12Regular, ChevronRight12Regular } from "@fluentui/react-icons";
import { makeStyles } from "../css";
import { useEffect, useRef, useState } from "react";
import type { SidebarGroup, SidebarItem } from "../../shared/types";
import { useVellum } from "../context";

// Prism-style navigation column: flat on the page canvas, a hairline on its
// inner edge, 13px items with a grey (not brand) highlight for the current
// page, and quiet 12px section labels.
const useStyles = makeStyles({
  root: {
    padding: "10px",
    overflowY: "auto",
    height: "calc(100vh - 52px)",
    position: "sticky",
    top: "52px",
    boxSizing: "border-box",
    borderRight: `1px solid ${tokens.colorNeutralStroke2}`,
    background: "var(--vellum-canvas)",
    "@media (max-width: 960px)": { display: "none" },
  },
  // `mobile` variant: rendered inside a Drawer instead of as a sticky aside.
  // Drops the height clamp, sticky positioning, divider, and the "hide on
  // narrow viewports" media query so the same item tree works in both layouts.
  rootMobile: {
    padding: "0 2px",
    overflowY: "auto",
  },
  group: {
    marginBottom: "6px",
  },
  groupHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    padding: "16px 10px 6px",
    margin: 0,
    fontSize: "12px",
    fontWeight: tokens.fontWeightRegular,
    lineHeight: "16px",
    color: tokens.colorNeutralForeground3,
    background: "transparent",
    border: "none",
    textAlign: "left",
    fontFamily: "inherit",
  },
  groupToggle: {
    cursor: "pointer",
    borderRadius: tokens.borderRadiusSmall,
    "&:hover": { color: tokens.colorNeutralForeground1 },
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "-2px",
    },
  },
  groupFirst: {
    paddingTop: "6px",
  },
  link: {
    display: "flex",
    alignItems: "center",
    minHeight: "32px",
    paddingInline: "10px",
    paddingBlock: "6px",
    boxSizing: "border-box",
    color: tokens.colorNeutralForeground2,
    textDecoration: "none",
    borderRadius: tokens.borderRadiusMedium,
    fontSize: "13px",
    lineHeight: "18px",
    "&:hover": {
      backgroundColor: tokens.colorNeutralBackground3,
      color: tokens.colorNeutralForeground1,
      textDecoration: "none",
    },
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "-2px",
    },
  },
  // && bumps specificity so we win against FluentUI Link's own Griffel color rules.
  active: {
    "&&": {
      backgroundColor: tokens.colorNeutralBackground3,
      color: tokens.colorNeutralForeground1,
      fontWeight: tokens.fontWeightMedium,
    },
  },
  nested: {
    marginLeft: "14px",
    borderLeft: `1px solid ${tokens.colorNeutralStroke2}`,
    paddingLeft: "6px",
    display: "flex",
    flexDirection: "column",
    gap: "1px",
  },
  branchRow: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
  },
  branch: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: "32px",
    paddingInline: "10px",
    paddingBlock: "6px",
    boxSizing: "border-box",
    fontSize: "13px",
    lineHeight: "18px",
    fontWeight: tokens.fontWeightMedium,
    color: tokens.colorNeutralForeground1,
    background: "transparent",
    border: "none",
    textAlign: "left",
    fontFamily: "inherit",
    borderRadius: tokens.borderRadiusMedium,
  },
  branchChevron: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "24px",
    height: "24px",
    flexShrink: 0,
    border: "none",
    borderRadius: tokens.borderRadiusSmall,
    background: "transparent",
    color: tokens.colorNeutralForeground3,
    cursor: "pointer",
    "&:hover": {
      backgroundColor: tokens.colorNeutralBackground3,
      color: tokens.colorNeutralForeground1,
    },
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "-2px",
    },
  },
  list: { display: "flex", flexDirection: "column", gap: "1px" },
});

export function Sidebar({
  groups,
  variant = "desktop",
}: {
  groups: SidebarGroup[];
  // `mobile` lifts the desktop-only constraints (sticky position, height
  // clamp, hide-at-narrow media query) so the same component renders inside
  // a Drawer on small viewports.
  variant?: "desktop" | "mobile";
}) {
  const styles = useStyles();
  const { data, t } = useVellum();
  const currentUrl = data.route.canonicalUrl;
  const containerRef = useRef<HTMLElement>(null);

  // After every navigation, scroll the active item into view so the user can see
  // where they are in the tree.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const active = container.querySelector<HTMLElement>("[data-vellum-active='true']");
    if (!active) return;
    const aRect = active.getBoundingClientRect();
    const cRect = container.getBoundingClientRect();
    if (aRect.top < cRect.top + 24 || aRect.bottom > cRect.bottom - 24) {
      active.scrollIntoView({ block: "center", behavior: "auto" });
    }
  }, [currentUrl]);

  const rootClass = variant === "mobile" ? styles.rootMobile : styles.root;
  return (
    <aside ref={containerRef} className={rootClass} aria-label={t("ui.nav.sidebar")}>
      {groups.map((group, gi) => (
        <GroupSection
          key={`${group.text}-${gi}`}
          group={group}
          isFirst={gi === 0}
          currentUrl={currentUrl}
          styles={styles}
        />
      ))}
    </aside>
  );
}

function GroupSection({
  group,
  isFirst,
  currentUrl,
  styles,
}: {
  group: SidebarGroup;
  isFirst: boolean;
  currentUrl: string;
  styles: ReturnType<typeof useStyles>;
}) {
  const collapsible = group.collapsed !== undefined && !!group.text;
  const containsActive = hasActiveItem(group.items, currentUrl);
  const [toggled, setToggled] = useState<{ open: boolean; url: string } | null>(null);
  const open =
    toggled && (toggled.url === currentUrl || !containsActive)
      ? toggled.open
      : !group.collapsed || containsActive;
  const toggle = () => setToggled({ open: !open, url: currentUrl });

  return (
    <section className={styles.group}>
      {group.text &&
        (collapsible ? (
          <button
            type="button"
            className={mergeClasses(
              styles.groupHeader,
              styles.groupToggle,
              isFirst && styles.groupFirst,
            )}
            aria-expanded={open}
            onClick={toggle}
          >
            <span>{group.text}</span>
            {open ? <ChevronDown12Regular /> : <ChevronRight12Regular />}
          </button>
        ) : (
          <Text className={mergeClasses(styles.groupHeader, isFirst && styles.groupFirst)} as="h2">
            {group.text}
          </Text>
        ))}
      {(!collapsible || open) && (
        <div className={styles.list}>
          {group.items.map((item) => (
            <Item
              key={item.link ?? item.text}
              item={item}
              currentUrl={currentUrl}
              styles={styles}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function Item({
  item,
  currentUrl,
  styles,
}: {
  item: SidebarItem;
  currentUrl: string;
  styles: ReturnType<typeof useStyles>;
}) {
  const { t } = useVellum();
  const hasChildren = !!item.items?.length;
  const collapsible = hasChildren && item.collapsed !== undefined;
  const selfActive = !!item.link && pathEq(item.link, currentUrl);
  const containsActive = selfActive || (item.items ? hasActiveItem(item.items, currentUrl) : false);
  const [toggled, setToggled] = useState<{ open: boolean; url: string } | null>(null);
  const open =
    toggled && (toggled.url === currentUrl || !containsActive)
      ? toggled.open
      : !item.collapsed || containsActive;
  const toggle = () => setToggled({ open: !open, url: currentUrl });

  if (hasChildren) {
    return (
      <div>
        <div className={styles.branchRow}>
          {item.link ? (
            <Link
              href={item.link}
              appearance="subtle"
              data-vellum-active={selfActive || undefined}
              className={mergeClasses(styles.link, styles.branch, selfActive && styles.active)}
            >
              {item.text}
            </Link>
          ) : collapsible ? (
            <button
              type="button"
              className={mergeClasses(styles.branch, styles.groupToggle)}
              aria-expanded={open}
              onClick={toggle}
            >
              <span>{item.text}</span>
              {open ? <ChevronDown12Regular /> : <ChevronRight12Regular />}
            </button>
          ) : (
            <div className={styles.branch}>{item.text}</div>
          )}
          {item.link && collapsible && (
            <button
              type="button"
              className={styles.branchChevron}
              aria-expanded={open}
              aria-label={open ? t("ui.sidebar.collapse") : t("ui.sidebar.expand")}
              onClick={toggle}
            >
              {open ? <ChevronDown12Regular /> : <ChevronRight12Regular />}
            </button>
          )}
        </div>
        {(!collapsible || open) && (
          <div className={styles.nested}>
            {item.items!.map((sub) => (
              <Item key={sub.link ?? sub.text} item={sub} currentUrl={currentUrl} styles={styles} />
            ))}
          </div>
        )}
      </div>
    );
  }
  if (!item.link) return null;
  return (
    <Link
      href={item.link}
      appearance="subtle"
      data-vellum-active={selfActive || undefined}
      className={mergeClasses(styles.link, selfActive && styles.active)}
    >
      {item.text}
    </Link>
  );
}

function hasActiveItem(items: SidebarItem[], currentUrl: string): boolean {
  for (const item of items) {
    if (item.link && pathEq(item.link, currentUrl)) return true;
    if (item.items && hasActiveItem(item.items, currentUrl)) return true;
  }
  return false;
}

function pathEq(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/\/$/, "").replace(/\.html$/, "");
  return norm(a) === norm(b);
}
