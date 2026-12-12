import { describe, expect, it } from "vitest";
import { leaveSubmissionError } from "../src/lib/leave-submission-error.js";

describe("leave submission errors", () => {
  it.each([
    [
      "FORBIDDEN",
      403,
      "Forbidden",
      "Cannot request leave on behalf of another employee",
    ],
    ["TARGET_EMPLOYEE_NOT_FOUND", 404, "Not Found", "Employee not found"],
    ["LEAVE_TYPE_NOT_FOUND", 404, "Not Found", "Leave type not found"],
    ["COVERAGE_UNVERIFIABLE", 409, "Coverage cannot be verified", "Detail"],
    [
      "COVERAGE_NOT_CONFIGURED",
      409,
      "Coverage policy not configured",
      "Detail",
    ],
    ["OVERLAPPING_REQUEST", 409, "Conflict", "Detail"],
    ["INVALID_DATES", 400, "Validation Error", "Detail"],
  ])(
    "maps %s without changing its public fields",
    (code, status, title, detail) => {
      const error = leaveSubmissionError({ error: code, message: "Detail" });
      expect(error).toMatchObject({ status, title, code, detail });
    },
  );

  it("uses the existing fallback for an error without detail", () => {
    expect(leaveSubmissionError({ error: "NO_EMPLOYEE_PROFILE" }).detail).toBe(
      "Invalid leave request",
    );
  });
});
