import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { isFutureBeyondClockWindow } from "../src/time/clock-window.js";

// TIM-003: a correction may not record a punch ahead of the server clock
// beyond the clock tolerance; past times of any age are allowed.
describe("isFutureBeyondClockWindow", () => {
  const now = new Date("2026-12-12T08:00:00.000Z");
  const tolerance = 120_000;

  it("refuses a mistyped future month, allows the past and small skews", () => {
    expect(
      isFutureBeyondClockWindow(
        new Date("2027-01-12T08:00:00Z"),
        now,
        tolerance,
      ),
    ).toBe(true);
    expect(
      isFutureBeyondClockWindow(
        new Date("2026-11-12T08:00:00Z"),
        now,
        tolerance,
      ),
    ).toBe(false);
    expect(
      isFutureBeyondClockWindow(
        new Date("2026-12-12T08:02:00Z"),
        now,
        tolerance,
      ),
    ).toBe(false);
    expect(
      isFutureBeyondClockWindow(
        new Date("2026-12-12T08:02:01Z"),
        now,
        tolerance,
      ),
    ).toBe(true);
    expect(isFutureBeyondClockWindow(new Date("invalid"), now, tolerance)).toBe(
      true,
    );
  });

  it("property: refused iff more than the tolerance ahead", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1e10, max: 1e10 }),
        fc.integer({ min: 0, max: 300_000 }),
        (offset, tol) => {
          const at = new Date(now.getTime() + offset);
          expect(isFutureBeyondClockWindow(at, now, tol)).toBe(offset > tol);
        },
      ),
    );
  });
});
