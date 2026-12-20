// Municipal holiday data (town halls), apart from the resolver algorithm.
import { getEasterSunday } from "./easter.js";
import type { StatutoryHoliday } from "./statutory-holiday-types.js";

/**
 * Returns statutory municipal / local holidays (2 days per town hall / ayuntamiento).
 */
export function getMunicipalHolidays(
  year: number,
  city: string,
): StatutoryHoliday[] {
  const normCity = city.trim().toLowerCase();
  const easter = getEasterSunday(year);
  // Whit Monday / Segona Pasqua is 50 days after Easter Sunday (Pentecost Monday)
  const pentecostMonday = easter.add({ days: 50 }).toString();

  if (normCity.includes("barcelona")) {
    return [
      {
        date: pentecostMonday,
        name: "Dilluns de Pasqua Granada / Segona Pasqua",
        scope: "local",
        city: "Barcelona",
      },
      {
        date: `${year}-09-24`,
        name: "Mare de Déu de la Mercè",
        scope: "local",
        city: "Barcelona",
      },
    ];
  }

  if (normCity.includes("madrid")) {
    return [
      {
        date: `${year}-05-15`,
        name: "San Isidro Labrador",
        scope: "local",
        city: "Madrid",
      },
      {
        date: `${year}-11-09`,
        name: "Virgen de la Almudena",
        scope: "local",
        city: "Madrid",
      },
    ];
  }

  if (normCity.includes("valencia") || normCity.includes("valència")) {
    return [
      {
        date: `${year}-01-22`,
        name: "Sant Vicent Màrtir / San Vicente Mártir",
        scope: "local",
        city: "Valencia",
      },
      {
        date: easter.add({ days: 8 }).toString(), // Monday following Easter Monday (Sant Vicent Ferrer)
        name: "Sant Vicent Ferrer / San Vicente Ferrer",
        scope: "local",
        city: "Valencia",
      },
    ];
  }

  if (normCity.includes("sevilla")) {
    return [
      {
        date: `${year}-04-29`,
        name: "Miércoles de Feria de Abril",
        scope: "local",
        city: "Sevilla",
      },
      {
        date: `${year}-06-11`,
        name: "Corpus Christi",
        scope: "local",
        city: "Sevilla",
      },
    ];
  }

  if (normCity.includes("bilbao")) {
    return [
      {
        date: `${year}-07-04`,
        name: "San Valentín de Berriochoa",
        scope: "local",
        city: "Bilbao",
      },
      {
        date: `${year}-08-28`,
        name: "Viernes de la Semana Grande",
        scope: "local",
        city: "Bilbao",
      },
    ];
  }

  return [];
}
