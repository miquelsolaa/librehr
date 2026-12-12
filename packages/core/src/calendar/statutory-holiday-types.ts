// Shared types for the statutory holiday modules, split out so the data files
// and the resolver can depend on them without importing each other.
export type HolidayScope = "national" | "regional" | "local" | "company";

export interface StatutoryHoliday {
  date: string; // YYYY-MM-DD
  name: string;
  scope: HolidayScope;
  region?: string | undefined; // Autonomous community code (e.g. CT, MD, VC, AN, PV)
  city?: string | undefined; // Municipality name (e.g. Barcelona, Madrid, Valencia, Sevilla, Bilbao)
}
