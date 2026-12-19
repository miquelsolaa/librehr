import { calculateNightHours } from "@librehr/core";

/**
 * Adds to each rostered shift the minutes it spends in the statutory night
 * window (22:00 to 06:00, ET art. 36), from the template's real times. Days
 * off (no template times) are returned unchanged.
 */
export function withNightMinutes<
  T extends { startTime?: string | null; endTime?: string | null },
>(rows: readonly T[]): (T & { nightMinutes?: number })[] {
  // A roster repeats a handful of templates: compute each pair of times once.
  const cache = new Map<string, number>();
  return rows.map((row) => {
    if (!row.startTime || !row.endTime) return row;
    const key = `${row.startTime}-${row.endTime}`;
    let nightMinutes = cache.get(key);
    if (nightMinutes === undefined) {
      nightMinutes = calculateNightHours(
        row.startTime,
        row.endTime,
      ).nightMinutes;
      cache.set(key, nightMinutes);
    }
    return { ...row, nightMinutes };
  });
}
