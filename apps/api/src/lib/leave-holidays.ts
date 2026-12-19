// Public holidays that a leave request or a report must not count as working
// days (LEA-003, audit finding 21).
import { resolveLocationHolidays } from "@librehr/core";
import {
  HolidayRepository,
  LocationRepository,
  type TenantTx,
} from "@librehr/db";

const holidayRepo = new HolidayRepository();
const locationRepo = new LocationRepository();

/** Countries whose statutory calendar LibreHR can compute. */
const STATUTORY_COUNTRIES = new Set(["ES"]);

export interface LeaveHolidays {
  /** Holiday dates of every year asked for. */
  dates: Set<string>;
  /**
   * Where the dates came from: the location's own calendar for every year,
   * the statutory calendar for at least one year that has no calendar yet,
   * or nothing for at least one year (`uncoveredYears`).
   */
  source: "calendar" | "statutory";
  /** Years with no calendar that no statutory calendar can stand in for. */
  uncoveredYears: number[];
}

interface HolidayLocation {
  id: string;
  country: string;
  region: string;
  city: string;
}

/**
 * The holiday location of an employee: their own location, else the
 * organization's only location. `undefined` when the employee is at no
 * location and the organization has several: national holidays apply if
 * they are all in a country with a statutory calendar. `null` when no
 * statutory calendar can stand in (some location is elsewhere).
 */
async function holidayLocation(
  tx: TenantTx,
  locationId: string | null,
): Promise<HolidayLocation | null | undefined> {
  if (locationId) return locationRepo.findById(tx, locationId);
  const locations = await locationRepo.findLocations(tx);
  if (locations.length === 1) return locations[0]!;
  return locations.every((l) => STATUTORY_COUNTRIES.has(l.country))
    ? undefined
    : null;
}

/**
 * The holidays of `firstYear`..`lastYear` for an employee at `locationId`.
 *
 * - A year whose location calendar exists uses that calendar as HR keeps
 *   it, even when it is empty.
 * - A year without one (not seeded yet, or the employee has no location)
 *   falls back to the statutory calendar: national, regional and local
 *   holidays of the location, or national holidays only when no location
 *   applies. Public holidays are never charged just because nobody seeded
 *   the year.
 * - A year without a calendar at a location in a country LibreHR has no
 *   statutory calendar for (or, for an employee without a location, when
 *   some location of the organization is in such a country) is returned in
 *   `uncoveredYears`; submissions refuse it rather than charge its
 *   holidays.
 */
export async function resolveLeaveHolidays(
  tx: TenantTx,
  input: { locationId: string | null; firstYear: number; lastYear: number },
): Promise<LeaveHolidays> {
  const location = await holidayLocation(tx, input.locationId);
  if (location === null) {
    const years: number[] = [];
    for (let y = input.firstYear; y <= input.lastYear; y++) years.push(y);
    return { dates: new Set(), source: "statutory", uncoveredYears: years };
  }
  const seeded = location
    ? await holidayRepo.getCalendarYears(
        tx,
        location.id,
        input.firstYear,
        input.lastYear,
      )
    : new Map<number, string[]>();
  const dates = new Set<string>();
  const uncoveredYears: number[] = [];
  let source: LeaveHolidays["source"] = "calendar";
  for (let year = input.firstYear; year <= input.lastYear; year++) {
    const own = seeded.get(year);
    if (own) {
      for (const date of own) dates.add(date);
      continue;
    }
    if (location && !STATUTORY_COUNTRIES.has(location.country)) {
      uncoveredYears.push(year);
      continue;
    }
    source = "statutory";
    for (const holiday of resolveLocationHolidays({
      year,
      region: location?.region,
      city: location?.city,
    }))
      dates.add(holiday.date);
  }
  return { dates, source, uncoveredYears };
}
