import { describe, expect, it } from "vitest";
import {
  correctionEmail,
  correctionNotice,
  documentEmail,
  documentNotice,
  localDate,
  noticeLocale,
} from "../src/lib/personal-notices.js";

// NOT-001: every notice exists in ca, es and en, falls back to ca, and escapes
// the requester's name in email HTML.
describe("personal notice copy (NOT-001)", () => {
  it("falls back to ca for an unknown or missing organization locale", () => {
    expect(noticeLocale("en")).toBe("en");
    expect(noticeLocale("es")).toBe("es");
    expect(noticeLocale("fr")).toBe("ca");
    expect(noticeLocale(undefined)).toBe("ca");
  });

  it.each(["ca", "es", "en"] as const)("has non-empty %s copy", (locale) => {
    const correction = correctionNotice(locale, "Ada", "2026-03-02");
    expect(correction.title).not.toBe("");
    expect(correction.body).toContain("Ada");
    expect(correction.body).toContain("2026-03-02");
    expect(documentNotice(locale).body).not.toBe("");
  });

  it("escapes the requester name in the correction email", () => {
    const message = correctionEmail(
      "https://hr.example.invalid/",
      "en",
      "<b>Eve</b>",
      "2026-03-02",
    );
    expect(message.html).toContain("&lt;b&gt;Eve&lt;/b&gt;");
    expect(message.html).not.toContain("<b>Eve</b>");
    expect(message.html).toContain("https://hr.example.invalid/en/approvals");
  });

  it("links the document email to the documents page without naming the file", () => {
    const message = documentEmail("https://hr.example.invalid", "es");
    expect(message.html).toContain("https://hr.example.invalid/es/documents");
    expect(message.subject).not.toMatch(/contract|payslip|certificate/i);
  });
});

describe("localDate", () => {
  it("uses the organization zone, not UTC, near midnight", () => {
    // 23:30 UTC on 1 March is already 2 March in Madrid (UTC+1 in winter).
    const instant = new Date("2026-03-01T23:30:00Z");
    expect(localDate(instant, "Europe/Madrid")).toBe("2026-03-02");
    expect(localDate(instant, "UTC")).toBe("2026-03-01");
  });

  it("falls back to the UTC date for an unknown zone", () => {
    expect(localDate(new Date("2026-03-01T23:30:00Z"), "Not/AZone")).toBe(
      "2026-03-01",
    );
  });
});
