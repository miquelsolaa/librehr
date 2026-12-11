import * as React from "react";
import { cn } from "../lib/cn.js";
import type { NavItem, NavLinkComponent } from "./sidebar.js";

export interface BottomNavProps {
  items: NavItem[];
  overflowItems?: NavItem[];
  currentPath?: string;
  ariaLabel?: string;
  moreLabel?: string;
  /** Spoken text for the count on "More", e.g. "2 pending". */
  moreBadgeLabel?: (count: number) => string;
  /**
   * Content shown at the end of the "More" panel, below the overflow links
   * (for example a sign-out button). Its presence alone makes "More" appear.
   */
  overflowFooter?: React.ReactNode;
  /** Component used for each link; a plain `<a>` when omitted. */
  linkComponent?: NavLinkComponent;
  className?: string;
}

export const BottomNav: React.FC<BottomNavProps> = ({
  items,
  overflowItems = [],
  currentPath,
  ariaLabel = "Mobile Navigation",
  moreLabel = "More",
  moreBadgeLabel = (count) => String(count),
  overflowFooter,
  linkComponent: LinkComponent = "a",
  className,
}) => {
  const [open, setOpen] = React.useState(false);
  const moreRef = React.useRef<HTMLButtonElement>(null);
  const panelId = React.useId();
  const allItems = [...items, ...overflowItems];
  const hasOverflow = overflowItems.length > 0 || Boolean(overflowFooter);
  const overflowCount = overflowItems.reduce(
    (sum, item) => sum + (typeof item.badge === "number" ? item.badge : 0),
    0,
  );
  const activeHref = currentPath
    ? allItems
        .filter(
          (item) =>
            currentPath === item.href ||
            currentPath.startsWith(`${item.href}/`),
        )
        .sort((a, b) => b.href.length - a.href.length)[0]?.href
    : undefined;

  return (
    <nav
      aria-label={ariaLabel}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          setOpen(false);
          moreRef.current?.focus();
        }
      }}
      className={cn(
        "fixed bottom-0 left-0 right-0 z-40 flex min-h-16 items-center justify-around border-t border-border bg-surface-raised px-0 pb-[env(safe-area-inset-bottom)] md:hidden",
        className,
      )}
    >
      {items.map((item) => {
        const active = item.isActive ?? activeHref === item.href;
        return (
          <LinkComponent
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            // A short visible label keeps the full one as the accessible
            // name; it contains the visible text (WCAG 2.5.3), count included.
            aria-label={
              item.shortLabel
                ? item.badge !== undefined
                  ? `${item.label}, ${item.badgeLabel ?? item.badge}`
                  : item.label
                : undefined
            }
            className={cn(
              "flex min-h-[48px] min-w-[48px] flex-1 flex-col items-center justify-center gap-1 rounded-input px-0 py-1 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring",
              active
                ? "text-primary"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <span className="relative shrink-0">
              {item.icon}
              {item.badge !== undefined && <CountBadge value={item.badge} />}
            </span>
            <span className="max-w-full truncate text-xs tracking-tight">
              {item.shortLabel ?? item.label}
            </span>
            {item.badge !== undefined && !item.shortLabel && (
              <span className="sr-only">, {item.badgeLabel ?? item.badge}</span>
            )}
          </LinkComponent>
        );
      })}
      {hasOverflow && (
        <>
          {open && (
            <div
              id={panelId}
              className="absolute bottom-full right-2 mb-2 max-h-[60vh] w-56 overflow-y-auto rounded-card border border-border bg-surface-raised p-2 shadow-lg"
            >
              {overflowItems.map((item) => (
                <LinkComponent
                  key={item.href}
                  href={item.href}
                  aria-current={activeHref === item.href ? "page" : undefined}
                  onClick={() => setOpen(false)}
                  className={cn(
                    "flex min-h-[44px] items-center gap-3 rounded-input px-3 text-sm font-medium focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring",
                    activeHref === item.href
                      ? "bg-accent text-primary"
                      : "text-foreground hover:bg-accent",
                  )}
                >
                  {item.icon}
                  <span className="flex-1">{item.label}</span>
                  {item.badge !== undefined && (
                    <>
                      <span
                        aria-hidden="true"
                        className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary tabular-nums"
                      >
                        {item.badge}
                      </span>
                      <span className="sr-only">
                        , {item.badgeLabel ?? item.badge}
                      </span>
                    </>
                  )}
                </LinkComponent>
              ))}
              {overflowFooter && (
                <div
                  className={cn(
                    overflowItems.length > 0 &&
                      "mt-1 border-t border-border pt-1",
                  )}
                >
                  {overflowFooter}
                </div>
              )}
            </div>
          )}
          <button
            ref={moreRef}
            type="button"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            onClick={() => setOpen((value) => !value)}
            className="flex min-h-[48px] min-w-[48px] flex-1 flex-col items-center justify-center gap-1 rounded-input px-1 py-1 text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <span className="relative text-lg leading-4">
              <span aria-hidden="true">⋯</span>
              {overflowCount > 0 && <CountBadge value={overflowCount} />}
            </span>
            <span className="text-xs">{moreLabel}</span>
            {overflowCount > 0 && (
              <span className="sr-only">, {moreBadgeLabel(overflowCount)}</span>
            )}
          </button>
        </>
      )}
    </nav>
  );
};

/** Small count over a bottom-bar icon; the link names it in words (sr-only). */
const CountBadge: React.FC<{ value: string | number }> = ({ value }) => (
  <span
    aria-hidden="true"
    className="absolute -right-2.5 -top-1.5 min-w-4 rounded-full bg-primary px-1 text-center text-xs font-semibold leading-4 text-primary-foreground tabular-nums"
  >
    {typeof value === "number" && value > 9 ? "9+" : value}
  </span>
);
