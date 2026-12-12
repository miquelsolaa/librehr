import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BottomNav } from "../src/components/bottom-nav.js";
import { Sidebar, type NavItem } from "../src/components/sidebar.js";

const item = (href: string, label: string, badge?: number): NavItem => ({
  href,
  label,
  icon: <span />,
  ...(badge === undefined ? {} : { badge, badgeLabel: `${badge} pending` }),
});

describe("navigation badges", () => {
  it("names a bottom-bar item's count in words after the label", () => {
    const html = renderToStaticMarkup(
      <BottomNav
        items={[
          item("/en/home", "Home"),
          item("/en/approvals", "Approvals", 3),
        ]}
      />,
    );
    expect(html).toMatch(/Approvals<\/span><span class="sr-only">, 3 pending/);
    // The visual number is decoration; the words above carry it.
    expect(html).toMatch(/aria-hidden="true"[^>]*>3</);
    expect(html).not.toMatch(/<a[^>]*aria-label=/);
  });

  it("names the count on More when an overflow item has one", () => {
    const html = renderToStaticMarkup(
      <BottomNav
        items={[item("/en/home", "Home")]}
        overflowItems={[item("/en/approvals", "Approvals", 2)]}
        moreLabel="More"
        moreBadgeLabel={(n) => `${n} pending`}
      />,
    );
    expect(html).toMatch(/More<\/span><span class="sr-only">, 2 pending/);
  });

  it("adds nothing when no item has a count", () => {
    const html = renderToStaticMarkup(
      <BottomNav
        items={[item("/en/home", "Home")]}
        overflowItems={[item("/en/people", "People")]}
        moreLabel="More"
      />,
    );
    expect(html).not.toContain("sr-only");
    expect(html).not.toMatch(/rounded-full bg-primary/);
  });

  it("names a sidebar item's count in words", () => {
    const html = renderToStaticMarkup(
      <Sidebar items={[item("/en/approvals", "Approvals", 4)]} />,
    );
    expect(html).toMatch(
      /<span class="sr-only">, (<!-- -->)?4 pending<\/span>/,
    );
  });

  it("renders links through the given link component, keeping their state", () => {
    // A stand-in for a router link: marks itself so the test can tell it
    // apart from a plain anchor, and forwards everything else.
    const RouterLink = (
      props: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string },
    ) => <a data-router-link="" {...props} />;
    const items = [
      item("/en/home", "Home"),
      item("/en/approvals", "Approvals", 3),
    ];
    const sidebar = renderToStaticMarkup(
      <Sidebar
        items={items}
        currentPath="/en/approvals"
        linkComponent={RouterLink}
      />,
    );
    expect(sidebar.match(/<a data-router-link=""/g)).toHaveLength(2);
    expect(sidebar).toMatch(
      /<a data-router-link="" href="\/en\/approvals" aria-current="page"/,
    );
    expect(sidebar).toMatch(/<span class="sr-only">, 3 pending/);

    const bottom = renderToStaticMarkup(
      <BottomNav
        items={items}
        currentPath="/en/home"
        linkComponent={RouterLink}
      />,
    );
    expect(bottom.match(/<a data-router-link=""/g)).toHaveLength(2);
    expect(bottom).toMatch(
      /<a data-router-link="" href="\/en\/home" aria-current="page"/,
    );
    expect(bottom).toMatch(/<span class="sr-only">, 3 pending/);
  });

  it("uses plain anchors when no link component is given", () => {
    const html = renderToStaticMarkup(
      <Sidebar items={[item("/en/home", "Home")]} />,
    );
    expect(html).toMatch(/<a href="\/en\/home"/);
  });
});
