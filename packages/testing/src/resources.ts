import { randomBytes, randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import type { ScopedOrgFixture } from "./factories.js";

/**
 * Ids of one row of each tenant-owned resource that the authorization
 * matrices address by id. Every row is synthetic and belongs to one org.
 */
export interface TenantResources {
  departmentId: string;
  locationId: string;
  holidayCalendarId: string;
  holidayId: string;
  leaveTypeId: string;
  /** Pending request of the fixture's `report`. */
  leaveRequestId: string;
  blackoutId: string;
  checklistTemplateId: string;
  customFieldId: string;
  /** Individual document addressed to the fixture's `report`. */
  documentId: string;
  documentTemplateId: string;
  scheduleId: string;
  shiftTemplateId: string;
  shiftPatternId: string;
  webhookId: string;
  /** Personal access token of the fixture's `admin`. */
  tokenId: string;
}

/**
 * Tenant-unique labels that {@link seedTenantResources} gives its rows. The
 * authorization matrices treat them as leak markers, so a cross-tenant
 * response that carries only names (no ids) is still caught.
 *
 * @example
 * tenantResourceLabels(org.orgId).department; // "Fixture dept 1a2b3c4d"
 */
export function tenantResourceLabels(orgId: string) {
  const tag = orgId.slice(0, 8);
  return {
    department: `Fixture dept ${tag}`,
    location: `Fixture office ${tag}`,
    leaveTypeCode: `fixture-${tag}`,
    customFieldCode: `fixture_${tag}`,
    shiftCode: `FX${tag}`,
  };
}

async function insertId(query: Promise<{ id: string }[]>): Promise<string> {
  const [row] = await query;
  if (!row) throw new Error("fixture insert returned no row");
  return row.id;
}

/**
 * Seeds one row of every resource in {@link TenantResources} for `org`.
 * Writes with explicit `organization_id` through a superuser pool, so pass
 * the bootstrap connection (`db.sql`), never the RLS-bound app pool.
 *
 * The webhook's signing secret must be sealed for its row; this package
 * cannot depend on `@librehr/db`, so the caller passes the sealing function
 * (`sealedWebhookSecret` from `@librehr/db/test-support/webhook-fixtures`).
 *
 * @example
 * const a = await seedScopedOrg(db.sql, "matrix-a");
 * const ra = await seedTenantResources(db.sql, a, { sealWebhookSecret });
 */
export async function seedTenantResources(
  sql: Sql,
  org: ScopedOrgFixture,
  options: {
    sealWebhookSecret: (organizationId: string, webhookId: string) => string;
  },
): Promise<TenantResources> {
  const o = org.orgId;
  const labels = tenantResourceLabels(o);
  const departmentId = await insertId(sql`
    INSERT INTO departments (organization_id, name, lead_employee_id)
    VALUES (${o}, ${labels.department}, ${org.manager.employeeId})
    RETURNING id`);
  const locationId = await insertId(sql`
    INSERT INTO locations (organization_id, name, region, city)
    VALUES (${o}, ${labels.location}, 'CT', 'Girona') RETURNING id`);
  const holidayCalendarId = await insertId(sql`
    INSERT INTO holiday_calendars (organization_id, location_id, year)
    VALUES (${o}, ${locationId}, 2030) RETURNING id`);
  const holidayId = await insertId(sql`
    INSERT INTO holidays (organization_id, calendar_id, date, name)
    VALUES (${o}, ${holidayCalendarId}, '2030-01-01', 'Fixture holiday')
    RETURNING id`);
  const leaveTypeId = await insertId(sql`
    INSERT INTO leave_types (organization_id, name, code)
    VALUES (${o}, 'Fixture leave', ${labels.leaveTypeCode}) RETURNING id`);
  const leaveRequestId = await insertId(sql`
    INSERT INTO leave_requests
      (organization_id, employee_id, leave_type_id, start_date, end_date, working_days)
    VALUES (${o}, ${org.report.employeeId}, ${leaveTypeId}, '2030-06-03', '2030-06-03', 1)
    RETURNING id`);
  const blackoutId = await insertId(sql`
    INSERT INTO blackout_periods (organization_id, department_id, start_date, end_date, reason)
    VALUES (${o}, ${departmentId}, '2030-12-01', '2030-12-05', 'Fixture blackout')
    RETURNING id`);
  const checklistTemplateId = await insertId(sql`
    INSERT INTO checklist_templates (organization_id, name, type)
    VALUES (${o}, 'Fixture checklist', 'onboarding') RETURNING id`);
  await sql`
    INSERT INTO checklist_template_tasks (organization_id, template_id, title)
    VALUES (${o}, ${checklistTemplateId}, 'Fixture task')`;
  const customFieldId = await insertId(sql`
    INSERT INTO custom_field_definitions (organization_id, name, code, field_type)
    VALUES (${o}, 'Fixture field', ${labels.customFieldCode}, 'text') RETURNING id`);
  const documentId = await insertId(sql`
    INSERT INTO documents (organization_id, employee_id, title, category, created_by_id)
    VALUES (${o}, ${org.report.employeeId}, 'Fixture document', 'contracts', ${org.admin.id})
    RETURNING id`);
  await sql`
    INSERT INTO document_versions
      (organization_id, document_id, storage_key, filename, mime_type, size_bytes, sha256_hash, uploaded_by_id)
    VALUES (${o}, ${documentId}, ${`fixture/${documentId}`}, 'fixture.pdf',
            'application/pdf', 4, ${"0".repeat(64)}, ${org.admin.id})`;
  const documentTemplateId = await insertId(sql`
    INSERT INTO document_templates (organization_id, name, category, content, created_by_id)
    VALUES (${o}, 'Fixture template', 'contracts', 'Hello {{firstName}}', ${org.admin.id})
    RETURNING id`);
  const scheduleId = await insertId(sql`
    INSERT INTO schedules (organization_id, name)
    VALUES (${o}, 'Fixture schedule') RETURNING id`);
  const shiftTemplateId = await insertId(sql`
    INSERT INTO shift_templates (organization_id, name, code, start_time, end_time)
    VALUES (${o}, 'Fixture shift', ${labels.shiftCode}, '08:00', '16:00') RETURNING id`);
  const shiftPatternId = await insertId(sql`
    INSERT INTO shift_patterns (organization_id, name, cycle_days)
    VALUES (${o}, 'Fixture pattern', 1) RETURNING id`);
  await sql`
    INSERT INTO shift_pattern_steps (organization_id, pattern_id, step_order, shift_template_id)
    VALUES (${o}, ${shiftPatternId}, 0, ${shiftTemplateId})`;
  const webhookId = randomUUID();
  await sql`
    INSERT INTO webhooks (id, organization_id, name, url, secret)
    VALUES (${webhookId}, ${o}, 'Fixture webhook',
            'https://hooks.fixture.invalid/librehr',
            ${options.sealWebhookSecret(o, webhookId)})`;
  const tokenId = await insertId(sql`
    INSERT INTO personal_access_tokens (organization_id, user_id, name, token_hash, prefix, scopes)
    VALUES (${o}, ${org.admin.id}, 'Fixture token', ${randomBytes(32).toString("hex")},
            ${`lhr_${randomUUID().slice(0, 4)}`}, ${sql.json(["read"])})
    RETURNING id`);
  return {
    departmentId,
    locationId,
    holidayCalendarId,
    holidayId,
    leaveTypeId,
    leaveRequestId,
    blackoutId,
    checklistTemplateId,
    customFieldId,
    documentId,
    documentTemplateId,
    scheduleId,
    shiftTemplateId,
    shiftPatternId,
    webhookId,
    tokenId,
  };
}
