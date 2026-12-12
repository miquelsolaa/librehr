import { getEasterSunday } from "./easter.js";
import { getMunicipalHolidays } from "./statutory-holidays-municipal.js";
import { getRegionalHolidays } from "./statutory-holidays-regional.js";
import type { StatutoryHoliday } from "./statutory-holiday-types.js";

export type {
  HolidayScope,
  StatutoryHoliday,
} from "./statutory-holiday-types.js";
export { getMunicipalHolidays, getRegionalHolidays };

/**
 * Returns canonical Spanish statutory national holidays (8-9 statewide holidays).
 * Fixed national holidays + Good Friday (Viernes Santo / Divendres Sant).
 */
export function getNationalHolidays(year: number): StatutoryHoliday[] {
  const easter = getEasterSunday(year);
  // Good Friday is 2 days before Easter Sunday
  const goodFriday = easter.subtract({ days: 2 }).toString();

  return [
    { date: `${year}-01-01`, name: "Cap d'Any / Año Nuevo", scope: "national" },
    {
      date: `${year}-01-06`,
      name: "Reis / Epifanía del Señor",
      scope: "national",
    },
    {
      date: goodFriday,
      name: "Divendres Sant / Viernes Santo",
      scope: "national",
    },
    {
      date: `${year}-05-01`,
      name: "Festa del Treball / Fiesta del Trabajo",
      scope: "national",
    },
    {
      date: `${year}-08-15`,
      name: "L'Assumpció / Asunción de la Virgen",
      scope: "national",
    },
    {
      date: `${year}-10-12`,
      name: "Festa Nacional d'Espanya / Fiesta Nacional",
      scope: "national",
    },
    {
      date: `${year}-11-01`,
      name: "Tots Sants / Todos los Santos",
      scope: "national",
    },
    {
      date: `${year}-12-06`,
      name: "Dia de la Constitució / Día de la Constitución",
      scope: "national",
    },
    {
      date: `${year}-12-08`,
      name: "La Puríssima / Inmaculada Concepción",
      scope: "national",
    },
    {
      date: `${year}-12-25`,
      name: "Nadal / Natividad del Señor",
      scope: "national",
    },
  ];
}

/**
 * Resolves the complete 3-tier statutory holiday calendar for a work location
 * (National + Regional Autonomous Community + Municipal Town Hall).
 */
export function resolveLocationHolidays(params: {
  year: number;
  region?: string | undefined;
  city?: string | undefined;
}): StatutoryHoliday[] {
  const { year, region, city } = params;
  const national = getNationalHolidays(year);
  const regional = region ? getRegionalHolidays(year, region) : [];
  const municipal = city ? getMunicipalHolidays(year, city) : [];

  const combined = [...national, ...regional, ...municipal];

  // Deduplicate by date (more specific local/regional overrides name if on same date)
  const byDate = new Map<string, StatutoryHoliday>();
  for (const h of combined) {
    if (!byDate.has(h.date)) {
      byDate.set(h.date, h);
    } else {
      // If clash, prioritize local over regional over national
      const existing = byDate.get(h.date)!;
      if (
        h.scope === "local" ||
        (h.scope === "regional" && existing.scope === "national")
      ) {
        byDate.set(h.date, h);
      }
    }
  }

  return Array.from(byDate.values()).sort((a, b) =>
    a.date.localeCompare(b.date),
  );
}
