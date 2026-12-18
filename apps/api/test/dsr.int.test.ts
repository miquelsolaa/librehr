import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { EmployeeRepository, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// ADM-004 data-subject export: the employee themselves or an admin.
describe("GET /v1/employees/:id/dsr-export", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  const path = (id: string) => `/v1/employees/${id}/dsr-export`;
  const NATIONAL_ID = "00000000T";
  const IBAN = "ES0000000000000000000000";

  // A data-subject export carries readable data, never ciphertext or keys.
  async function expectReadableExport(res: Response) {
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      employee: Record<string, unknown>;
    };
    const text = JSON.stringify(body);
    for (const leak of [
      "nationalIdEncrypted",
      "ibanEncrypted",
      "encryptedDek",
      "ciphertext",
      "keyId",
      "pinHash",
      "pinSalt",
    ]) {
      expect(text).not.toContain(leak);
    }
    expect(body.employee["nationalId"]).toBe(NATIONAL_ID);
    expect(body.employee["iban"]).toBe(IBAN);
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "dsr-a");
    b = await seedScopedOrg(db.sql, "dsr-b");
    // Synthetic values only; stored envelope-encrypted like real data.
    await withTenant(db.sql, { organizationId: a.orgId }, (tx) =>
      new EmployeeRepository().update(tx, a.report.employeeId, {
        nationalId: NATIONAL_ID,
        iban: IBAN,
      }),
    );
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin, a.manager, a.report]),
    });
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  it("requires authentication", async () => {
    expect((await app.request(path(a.report.employeeId))).status).toBe(401);
  });

  it("exports the caller's own data and audits it", async () => {
    const res = await app.request(path(a.report.employeeId), {
      headers: as(a.report),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveProperty("employee");
    const rows = await db.sql`
      SELECT 1 FROM audit_log
      WHERE action = 'employee.dsr_export' AND resource_id = ${a.report.employeeId}
    `;
    expect(rows.length).toBeGreaterThan(0);
  });

  it("exports decrypted sensitive fields to the subject themselves", async () => {
    await expectReadableExport(
      await app.request(path(a.report.employeeId), { headers: as(a.report) }),
    );
  });

  it("exports decrypted sensitive fields to an admin", async () => {
    await expectReadableExport(
      await app.request(path(a.report.employeeId), { headers: as(a.admin) }),
    );
  });

  it("forbids exporting someone else's data, even as their manager", async () => {
    const res = await app.request(path(a.report.employeeId), {
      headers: as(a.manager),
    });
    expect(res.status).toBe(403);
  });

  it("returns 404 for another tenant's employee", async () => {
    const res = await app.request(path(b.report.employeeId), {
      headers: as(a.admin),
    });
    expect(res.status).toBe(404);
  });

  it("returns 404, not 403, for another tenant's employee to anyone", async () => {
    for (const who of [a.report, a.manager]) {
      const res = await app.request(path(b.report.employeeId), {
        headers: as(who),
      });
      expect(res.status).toBe(404);
    }
  });

  // D-16 (PRIV-6): categories the export must carry for the subject, and the
  // things it must never carry (secrets, other people's identifiers).
  describe("D-16 categories", () => {
    type Export = Record<string, unknown> & {
      notifications: { title: string }[];
      checklistTasks: { title: string }[];
      timeCorrections: { reason: string; approverId?: unknown }[];
      employmentPeriods: { jobTitle: string }[];
      customFields: { value: string | null }[];
      emergencyContacts: { fullName: string }[];
      auditEntries: { action: string; actor: string; actorId?: unknown }[];
    };
    let exported: Export;
    let rawText: string;
    let reportPasswordHash: string | null;
    let categories: Omit<Export, "employee">;

    beforeAll(async () => {
      const r = a.report;
      const m = a.manager;
      const orgId = a.orgId;
      await db.sql`INSERT INTO notifications (organization_id, user_id, title, body, category)
        VALUES (${orgId}, ${r.id}, 'NOTIF-R', 'body r', 'system'),
               (${orgId}, ${m.id}, 'NOTIF-OTHER', 'body m', 'system')`;
      const [inst] = await db.sql<{ id: string }[]>`
        INSERT INTO checklist_instances (organization_id, employee_id, type, title, base_date, status)
        VALUES (${orgId}, ${r.employeeId}, 'onboarding', 'CHECK-R', '2026-01-01', 'in_progress')
        RETURNING id`;
      await db.sql`INSERT INTO checklist_tasks (organization_id, instance_id, title, due_date, assigned_role)
        VALUES (${orgId}, ${inst!.id}, 'TASK-R', '2026-01-10', 'employee')`;
      const [inst2] = await db.sql<{ id: string }[]>`
        INSERT INTO checklist_instances (organization_id, employee_id, type, title, base_date, status)
        VALUES (${orgId}, ${m.employeeId}, 'onboarding', 'CHECK-M', '2026-01-01', 'in_progress')
        RETURNING id`;
      await db.sql`INSERT INTO checklist_tasks (organization_id, instance_id, title, due_date, assigned_role, assignee_employee_id)
        VALUES (${orgId}, ${inst2!.id}, 'TASK-ASSIGNED', '2026-01-11', 'employee', ${r.employeeId})`;
      await db.sql`INSERT INTO time_corrections (organization_id, employee_id, proposed_event_type, proposed_occurred_at, reason, status, approver_id)
        VALUES (${orgId}, ${r.employeeId}, 'clock_in', '2026-01-05T08:00:00Z', 'CORRECTION-R', 'pending', ${m.employeeId})`;
      await db.sql`INSERT INTO employments (organization_id, employee_id, job_title, employment_type, working_hours_per_week, start_date)
        VALUES (${orgId}, ${r.employeeId}, 'JOB-R', 'indefinido', 40, '2025-01-01')`;
      const [def] = await db.sql<{ id: string }[]>`
        INSERT INTO custom_field_definitions (organization_id, name, code, field_type, visibility)
        VALUES (${orgId}, 'Shirt size', 'shirt', 'text', 'employee') RETURNING id`;
      await db.sql`INSERT INTO custom_field_values (organization_id, field_definition_id, employee_id, value)
        VALUES (${orgId}, ${def!.id}, ${r.employeeId}, 'CF-VALUE-R')`;
      await db.sql`INSERT INTO emergency_contacts (organization_id, employee_id, full_name, relationship, phone_primary)
        VALUES (${orgId}, ${r.employeeId}, 'EC-NAME', 'spouse', '600000000')`;
      // Audit: one entry about the subject by the manager, one about the manager
      // (must not appear), one about the subject's user account.
      await withTenant(
        db.sql,
        { organizationId: orgId },
        (
          tx,
        ) => tx`INSERT INTO audit_log (organization_id, actor_id, action, resource_type, resource_id, metadata)
        VALUES (${orgId}, ${m.id}, 'employee.update', 'employee', ${r.employeeId}, '{"note":"AUDIT-DETAIL"}'),
               (${orgId}, ${r.id}, 'employee.update', 'employee', ${m.employeeId}, null),
               (${orgId}, ${r.id}, 'auth.sign_in', 'user', ${r.id}, null),
               (${orgId}, ${m.id}, 'inspector.timesheet_access', 'timesheet', ${r.employeeId}, null),
               (${orgId}, ${m.id}, 'document.download', 'document', ${m.employeeId},
                 ${tx.json({ employeeId: r.employeeId })}),
               (${orgId}, ${m.id}, 'shift.swap.approved', 'shift_swap', ${m.employeeId},
                 ${tx.json({ requesterId: m.employeeId, targetEmployeeId: r.employeeId })}),
               (${orgId}, ${m.id}, 'document.download', 'document', ${r.employeeId},
                 ${tx.json({ employeeId: m.employeeId })})`,
      );

      const hashRows = await db.sql<{ passwordHash: string | null }[]>`
        SELECT password_hash AS "passwordHash" FROM users WHERE id = ${r.id}`;
      reportPasswordHash = hashRows[0]?.passwordHash ?? null;

      const res = await app.request(path(r.employeeId), { headers: as(r) });
      expect(res.status).toBe(200);
      exported = (await res.json()) as Export;
      rawText = JSON.stringify(exported);
      const { employee: _profile, ...rest } = exported;
      categories = rest;
    });

    it("includes the subject's notifications and no one else's", () => {
      const titles = exported.notifications.map((n) => n.title);
      expect(titles).toContain("NOTIF-R");
      expect(titles).not.toContain("NOTIF-OTHER");
    });

    it("includes checklist tasks about the subject and tasks assigned to them", () => {
      const titles = exported.checklistTasks.map((t) => t.title);
      expect(titles).toEqual(
        expect.arrayContaining(["TASK-R", "TASK-ASSIGNED"]),
      );
    });

    it("includes the time corrections the subject submitted, without the approver", () => {
      const reasons = exported.timeCorrections.map((c) => c.reason);
      expect(reasons).toContain("CORRECTION-R");
      expect(exported.timeCorrections[0]).not.toHaveProperty("approverId");
      // The employee profile's managerId is the reporting line, not a D-16 category.
      expect(JSON.stringify(categories)).not.toContain(a.manager.employeeId);
    });

    it("includes employment periods, custom field values and emergency contacts", () => {
      expect(exported.employmentPeriods.map((p) => p.jobTitle)).toContain(
        "JOB-R",
      );
      expect(exported.customFields.map((f) => f.value)).toContain("CF-VALUE-R");
      expect(exported.emergencyContacts.map((c) => c.fullName)).toContain(
        "EC-NAME",
      );
    });

    it("includes audit entries about the subject, with other actors reduced to a label", () => {
      const actions = exported.auditEntries.map((e) => e.action);
      expect(actions).toEqual(
        expect.arrayContaining(["employee.update", "auth.sign_in"]),
      );
      expect(
        exported.auditEntries.filter((e) => e.action === "employee.update"),
      ).toHaveLength(1);
      // Finding 79: inspector access, downloads and swaps naming the subject
      // are included; an entry about someone else is not.
      expect(actions).toEqual(
        expect.arrayContaining([
          "inspector.timesheet_access",
          "document.download",
          "shift.swap.approved",
        ]),
      );
      expect(
        exported.auditEntries.filter((e) => e.action === "document.download"),
      ).toHaveLength(1);
      for (const e of exported.auditEntries) {
        expect(e).not.toHaveProperty("actorId");
        expect(["self", "other", "system"]).toContain(e.actor);
      }
      expect(JSON.stringify(categories)).not.toContain(a.manager.id);
      expect(rawText).not.toContain("AUDIT-DETAIL");
    });

    it("never exports password hashes, sessions, tokens or key material", () => {
      if (reportPasswordHash) expect(rawText).not.toContain(reportPasswordHash);
      for (const leak of [
        "password_hash",
        "passwordHash",
        "totp",
        "recoveryCode",
        "recovery_code",
        "sessionToken",
        "session_token",
        "tokenHash",
        "encryptedDek",
        "envelope",
        "keyId",
      ]) {
        expect(rawText).not.toContain(leak);
      }
    });

    it("does not export another tenant's rows for these categories", async () => {
      const res = await app.request(path(b.report.employeeId), {
        headers: as(a.admin),
      });
      expect(res.status).toBe(404);
    });
  });

  // Audit finding 36: every personal-data table in the export, all stored
  // document versions, and no storage keys or other people's ids.
  describe("complete categories", () => {
    type Row = Record<string, unknown>;
    let body: Record<string, unknown>;
    let text: string;
    const list = (key: string) => body[key] as Row[];

    beforeAll(async () => {
      const r = a.report;
      const m = a.manager;
      const o = a.orgId;
      const [tpl] = await db.sql<{ id: string }[]>`
        INSERT INTO shift_templates (organization_id, name, code, start_time, end_time)
        VALUES (${o}, 'SHIFT-TPL', 'ST', '06:00', '14:00') RETURNING id`;
      await db.sql`INSERT INTO shift_assignments (organization_id, employee_id, shift_template_id, date, notes)
        VALUES (${o}, ${r.employeeId}, ${tpl!.id}, '2026-03-02', 'SHIFT-NOTE-R'),
               (${o}, ${m.employeeId}, ${tpl!.id}, '2026-03-02', 'SHIFT-NOTE-M')`;
      await db.sql`INSERT INTO shift_swaps (organization_id, requester_id, requester_date, target_employee_id, target_date, reason)
        VALUES (${o}, ${m.employeeId}, '2026-03-03', ${r.employeeId}, '2026-03-04', 'SWAP-REASON')`;
      const [sched] = await db.sql<{ id: string }[]>`
        INSERT INTO schedules (organization_id, name) VALUES (${o}, 'SCHED-R') RETURNING id`;
      await db.sql`INSERT INTO employee_schedules (organization_id, employee_id, schedule_id, effective_from)
        VALUES (${o}, ${r.employeeId}, ${sched!.id}, '2026-01-01')`;
      const [lt] = await db.sql<{ id: string }[]>`
        INSERT INTO leave_types (organization_id, name, code) VALUES (${o}, 'LT-DSR', 'ltdsr') RETURNING id`;
      const [pol] = await db.sql<{ id: string }[]>`
        INSERT INTO leave_policies (organization_id, leave_type_id, name)
        VALUES (${o}, ${lt!.id}, 'POLICY-R') RETURNING id`;
      await db.sql`INSERT INTO leave_policy_assignments (organization_id, employee_id, leave_policy_id, effective_from)
        VALUES (${o}, ${r.employeeId}, ${pol!.id}, '2026-01-01')`;
      await db.sql`INSERT INTO time_bank_records (organization_id, employee_id, actor_id, reference_date, type, minutes, notes)
        VALUES (${o}, ${r.employeeId}, ${m.id}, '2026-02-02', 'overtime', 90, 'TIMEBANK-NOTE')`;
      await db.sql`INSERT INTO timesheet_closures (organization_id, employee_id, actor_id, period_start, period_end, action, totals, time_zone)
        VALUES (${o}, ${r.employeeId}, ${m.id}, '2026-01-01', '2026-01-31', 'close', '{"workedMinutes":9600}'::jsonb, 'Europe/Madrid')`;
      await db.sql`INSERT INTO approval_delegations (organization_id, manager_employee_id, delegate_employee_id, start_date, end_date, reason)
        VALUES (${o}, ${m.employeeId}, ${r.employeeId}, '2026-04-01', '2026-04-10', 'DELEGATION-REASON')`;
      await db.sql`INSERT INTO org_groups (organization_id, kind, name, lead_employee_id)
        VALUES (${o}, 'project', 'GROUP-LED-R', ${r.employeeId})`;
      const [doc] = await db.sql<{ id: string }[]>`
        INSERT INTO documents (organization_id, employee_id, title, category, created_by_id)
        VALUES (${o}, ${r.employeeId}, 'DOC-R', 'payslips', ${m.id}) RETURNING id`;
      await db.sql`INSERT INTO document_versions (organization_id, document_id, version_number, filename, mime_type, size_bytes, sha256_hash, storage_key, uploaded_by_id)
        VALUES (${o}, ${doc!.id}, 1, 'v1.pdf', 'application/pdf', 10, 'aa', 'STORAGE-KEY-V1', ${m.id}),
               (${o}, ${doc!.id}, 2, 'v2.pdf', 'application/pdf', 20, 'bb', 'STORAGE-KEY-V2', ${m.id})`;
      const [policyDoc] = await db.sql<{ id: string }[]>`
        INSERT INTO documents (organization_id, title, category, audience_type, created_by_id)
        VALUES (${o}, 'POLICY-DOC', 'policies', 'company', ${m.id}) RETURNING id`;
      await db.sql`INSERT INTO document_acknowledgements (organization_id, document_id, employee_id)
        VALUES (${o}, ${policyDoc!.id}, ${r.employeeId})`;
      await db.sql`INSERT INTO personal_access_tokens (organization_id, user_id, name, prefix, scopes, token_hash)
        VALUES (${o}, ${r.id}, 'PAT-R', 'lhr_dsr', '["employees:read"]'::jsonb, 'PAT-HASH-SECRET')`;
      await db.sql`INSERT INTO sso_identities (organization_id, user_id, issuer, subject)
        VALUES (${o}, ${r.id}, 'https://idp.example.test', 'SSO-SUBJECT-R')`;
      const [user] = await db.sql<
        { email: string }[]
      >`SELECT email FROM users WHERE id = ${r.id}`;
      await db.sql`INSERT INTO invitations (organization_id, email, token, expires_at, role)
        VALUES (${o}, ${user!.email}, 'INVITE-TOKEN-SECRET', now() + interval '1 day', 'employee')`;

      const res = await app.request(path(r.employeeId), { headers: as(r) });
      expect(res.status).toBe(200);
      body = (await res.json()) as Record<string, unknown>;
      text = JSON.stringify(body);
    });

    it("lists every stored version of the person's documents, without storage keys", () => {
      const doc = list("documents").find((d) => d["title"] === "DOC-R");
      expect(doc).toBeDefined();
      const versions = doc!["versions"] as Row[];
      expect(versions.map((v) => v["filename"])).toEqual(["v1.pdf", "v2.pdf"]);
      expect(text).not.toContain("STORAGE-KEY");
      expect(text).not.toContain("storageKey");
      expect(text).not.toContain("createdById");
      expect(text).not.toContain("uploadedById");
    });

    it("includes shifts, swaps, schedules and leave policy assignments", () => {
      expect(list("shiftAssignments").map((s) => s["notes"])).toEqual([
        "SHIFT-NOTE-R",
      ]);
      expect(list("shiftAssignments")[0]?.["shiftName"]).toBe("SHIFT-TPL");
      expect(list("shiftSwaps")).toEqual([
        expect.objectContaining({ role: "target", reason: "SWAP-REASON" }),
      ]);
      expect(list("schedules").map((s) => s["scheduleName"])).toContain(
        "SCHED-R",
      );
      expect(
        list("leavePolicyAssignments").map((p) => p["policyName"]),
      ).toContain("POLICY-R");
    });

    it("includes the time bank, monthly closures and delegations", () => {
      expect(list("timeBankRecords")).toEqual([
        expect.objectContaining({ minutes: 90, notes: "TIMEBANK-NOTE" }),
      ]);
      expect(list("timesheetClosures")).toEqual([
        expect.objectContaining({
          action: "close",
          totals: { workedMinutes: 9600 },
        }),
      ]);
      expect(list("approvalDelegations")).toEqual([
        expect.objectContaining({
          role: "delegate",
          reason: "DELEGATION-REASON",
        }),
      ]);
      expect(list("leadRoles")).toContainEqual({
        kind: "group",
        name: "GROUP-LED-R",
      });
    });

    it("includes acknowledgements, account, tokens, SSO identities and invitations", () => {
      expect(
        list("documentAcknowledgements").map((d) => d["documentTitle"]),
      ).toContain("POLICY-DOC");
      const account = body["account"] as Row;
      expect(account["role"]).toBe("employee");
      expect(typeof account["email"]).toBe("string");
      expect(list("accessTokens").map((t) => t["name"])).toEqual(["PAT-R"]);
      expect(list("ssoIdentities").map((i) => i["subject"])).toEqual([
        "SSO-SUBJECT-R",
      ]);
      expect(list("invitations").length).toBeGreaterThan(0);
    });

    it("never exports token hashes or other people's ids", () => {
      expect(text).not.toContain("PAT-HASH-SECRET");
      expect(text).not.toContain("INVITE-TOKEN-SECRET");
      expect(text).not.toContain("SHIFT-NOTE-M");
      const { employee: _e, ...categories } = body;
      const rest = JSON.stringify(categories);
      expect(rest).not.toContain(a.manager.employeeId);
      expect(rest).not.toContain(a.manager.id);
    });
  });
});
