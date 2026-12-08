import { describe, expect, it } from "vitest";
import {
  SetupWizardRequestSchema,
  UpdateOrganizationSchema,
  isIanaTimeZone,
} from "../src/org.js";

describe("IANA time zone validation (ORG-001)", () => {
  it.each([
    "Europe/Madrid",
    "Atlantic/Canary",
    "America/Argentina/Buenos_Aires",
    "UTC",
  ])("accepts %s", (zone) => expect(isIanaTimeZone(zone)).toBe(true));

  it.each([
    "+01:00",
    "Mars/Olympus",
    "europe madrid",
    "",
    "Europe/Madrid;DROP",
  ])("refuses %j", (zone) => expect(isIanaTimeZone(zone)).toBe(false));

  it("rejects an invalid zone in the setup wizard and the organization update", () => {
    const setup = SetupWizardRequestSchema.safeParse({
      orgName: "Org",
      orgSlug: "org",
      adminName: "Ada",
      adminEmail: "ada@example.invalid",
      adminPassword: "long-enough-pass",
      timezone: "Mars/Olympus",
      legalEntityName: "Org SL",
      legalEntityCif: "B00000000",
      locationName: "HQ",
      locationCity: "Madrid",
      locationRegion: "MD",
    });
    expect(setup.success).toBe(false);
    expect(
      UpdateOrganizationSchema.safeParse({ timezone: "+01:00" }).success,
    ).toBe(false);
  });

  it("defaults the setup wizard zone to Europe/Madrid", () => {
    const parsed = SetupWizardRequestSchema.parse({
      orgName: "Org",
      orgSlug: "org",
      adminName: "Ada",
      adminEmail: "ada@example.invalid",
      adminPassword: "long-enough-pass",
      legalEntityName: "Org SL",
      legalEntityCif: "B00000000",
      locationName: "HQ",
      locationCity: "Madrid",
      locationRegion: "MD",
    });
    expect(parsed.timezone).toBe("Europe/Madrid");
  });
});
