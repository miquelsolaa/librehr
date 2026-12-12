// Org chart endpoints (ORG-004), split from employees.ts.
import { type AuthUser } from "@librehr/contracts";
import { buildOrgChart, type OrgChartMembershipItem } from "@librehr/core";
import { withTenant } from "@librehr/db";
import { ForbiddenError } from "../errors/index.js";
import { businessToday } from "../lib/business-date.js";
import { requireAuth } from "../middleware/auth.js";
import { resolvePolicyContext } from "../policies/context.js";
import { canSeeDirectory } from "../policies/employee-visibility.js";
import type { Hono } from "hono";
import type { EmployeeRoutesContext } from "./employees-context.js";

export function registerOrgChartRoutes(
  router: Hono,
  ctx: EmployeeRoutesContext,
): void {
  const { sql, employeeRepo, membershipRepo } = ctx;
  // Org Chart endpoint (ORG-004) - supports /people/org-chart and /employees/org-chart
  const handleOrgChart = async (c: import("hono").Context) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    // Org chart nodes carry directory fields only, so it follows the
    // directory rule (EMP-001).
    const orgChart = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        if (!canSeeDirectory(await resolvePolicyContext(c, tx))) {
          throw new ForbiddenError({
            detail: "You do not have permission to view the org chart",
          });
        }
        const flatItems = await employeeRepo.findOrgChartItems(tx);
        // ORG-007: secondary memberships active today, as dotted lines.
        const memberships = await membershipRepo.listActiveForOrgChart(
          tx,
          await businessToday(c, tx),
        );
        const byEmployee = new Map<string, OrgChartMembershipItem[]>();
        for (const { employeeId, ...membership } of memberships) {
          const list = byEmployee.get(employeeId) ?? [];
          list.push(membership);
          byEmployee.set(employeeId, list);
        }
        return buildOrgChart(
          flatItems.map((item) => ({
            ...item,
            secondaryMemberships: byEmployee.get(item.id) ?? [],
          })),
        );
      },
    );

    return c.json(orgChart);
  };

  router.get("/employees/org-chart", requireAuth, handleOrgChart);
  router.get("/people/org-chart", requireAuth, handleOrgChart);
}
