import { pgTable, text, uuid, numeric, unique } from "drizzle-orm/pg-core";
import { primaryId, organizationIdCol, timestamps } from "./common.js";
import { organizations } from "./platform.js";
import { users } from "./identity.js";

// TIM-005: per-organization working-time policy (migration 0083). A missing
// row means the statutory defaults of packages/core. Bounds and the averaging
// values are CHECK constraints in the migration.
export const workingTimePolicies = pgTable(
  "working_time_policies",
  {
    id: primaryId(),
    organizationId: organizationIdCol().references(() => organizations.id, {
      onDelete: "cascade",
    }),
    minimumDailyRestHours: numeric("minimum_daily_rest_hours", {
      precision: 4,
      scale: 2,
    })
      .notNull()
      .default("12"),
    maximumDailyHours: numeric("maximum_daily_hours", {
      precision: 4,
      scale: 2,
    })
      .notNull()
      .default("9"),
    maximumWeeklyHours: numeric("maximum_weekly_hours", {
      precision: 4,
      scale: 2,
    })
      .notNull()
      .default("40"),
    weeklyHoursAveraging: text("weekly_hours_averaging")
      .notNull()
      .default("iso_week"),
    updatedBy: uuid("updated_by").references(() => users.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (table) => [
    unique("working_time_policies_org_unique").on(table.organizationId),
  ],
);
