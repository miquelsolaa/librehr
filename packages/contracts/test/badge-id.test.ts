import { describe, expect, it } from "vitest";
import { BadgeIdSchema, SetEmployeeBadgeSchema } from "../src/kiosk-badge.js";
import { SetEmployeePinSchema } from "../src/time.js";

// TIM-010: kiosk badges must not be confusable with the email or id branches
// of the kiosk lookup.
describe("BadgeIdSchema", () => {
  it.each(["RFID-9942", "04:A2:2B:1C", "hid_000123", "abc", "a".repeat(64)])(
    "accepts %s",
    (value) => {
      expect(BadgeIdSchema.safeParse(value).success).toBe(true);
    },
  );

  it.each([
    ["empty", ""],
    ["too short", "ab"],
    ["too long", "a".repeat(65)],
    ["email-shaped", "someone@example.invalid"],
    ["UUID-shaped", "1b4e28ba-2fa1-11d2-883f-0016d3cca427"],
    ["upper-case UUID", "1B4E28BA-2FA1-11D2-883F-0016D3CCA427"],
    ["whitespace", "RFID 9942"],
    ["non-ASCII", "insígnia"],
  ])("rejects a value that is %s", (_label, value) => {
    expect(BadgeIdSchema.safeParse(value).success).toBe(false);
  });

  it("rejects unknown keys on the badge request", () => {
    expect(
      SetEmployeeBadgeSchema.safeParse({ badgeId: "RFID-1", pin: "1234" })
        .success,
    ).toBe(false);
  });
});

describe("SetEmployeePinSchema", () => {
  it("strips a badgeId sent by older clients", () => {
    const parsed = SetEmployeePinSchema.parse({
      pin: "1234",
      badgeId: "RFID-1",
    });
    expect(parsed).toEqual({ pin: "1234" });
  });
});
