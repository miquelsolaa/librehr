import { describe, expect, it } from "vitest";
import { AuditRepository } from "../src/repositories/audit.repository.js";
import type { TenantTx } from "../src/with-tenant.js";

/** A transaction whose every query answers with the given rows. */
function txReturning(rows: unknown[]): TenantTx {
  return Object.assign(async () => rows, {
    json: (value: unknown) => value,
  }) as unknown as TenantTx;
}

// ADM-002: an action whose audit entry was not written must not commit.
describe("AuditRepository.log", () => {
  const entry = {
    actorId: "00000000-0000-4000-8000-000000000001",
    action: "fixture.event",
    resourceType: "employee",
  };

  it("throws when the insert returns no row", async () => {
    await expect(
      new AuditRepository().log(txReturning([]), entry),
    ).rejects.toThrow("Audit log entry was not written");
  });

  it("returns the stored row", async () => {
    const stored = {
      id: "00000000-0000-4000-8000-000000000002",
      organizationId: "00000000-0000-4000-8000-000000000003",
      actorId: entry.actorId,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: null,
      metadata: '{"count":1}',
      createdAt: new Date("2026-01-01T00:00:00Z"),
    };
    const row = await new AuditRepository().log(txReturning([stored]), entry);
    expect(row.id).toBe(stored.id);
    expect(row.metadata).toEqual({ count: 1 });
  });
});
