// Autonomous community holiday data (Comunitats Autonomes), apart from the
// resolver algorithm.
import { getEasterSunday } from "./easter.js";
import type { StatutoryHoliday } from "./statutory-holiday-types.js";

/**
 * Returns regional holidays for Spanish Autonomous Communities (Comunitats Autònomes).
 */
export function getRegionalHolidays(
  year: number,
  region: string,
): StatutoryHoliday[] {
  const normRegion = region.trim().toUpperCase();
  const easter = getEasterSunday(year);
  const holyThursday = easter.subtract({ days: 3 }).toString();
  const easterMonday = easter.add({ days: 1 }).toString();

  switch (normRegion) {
    case "CT": // Catalunya
      return [
        {
          date: easterMonday,
          name: "Dilluns de Pasqua",
          scope: "regional",
          region: "CT",
        },
        {
          date: `${year}-06-24`,
          name: "Sant Joan",
          scope: "regional",
          region: "CT",
        },
        {
          date: `${year}-09-11`,
          name: "Diada Nacional de Catalunya",
          scope: "regional",
          region: "CT",
        },
        {
          date: `${year}-12-26`,
          name: "Sant Esteve",
          scope: "regional",
          region: "CT",
        },
      ];
    case "MD": // Comunidad de Madrid
      return [
        {
          date: holyThursday,
          name: "Jueves Santo",
          scope: "regional",
          region: "MD",
        },
        {
          date: `${year}-05-02`,
          name: "Fiesta de la Comunidad de Madrid",
          scope: "regional",
          region: "MD",
        },
        {
          date: `${year}-07-25`,
          name: "Santiago Apóstol",
          scope: "regional",
          region: "MD",
        },
      ];
    case "VC": // Comunitat Valenciana
      return [
        {
          date: `${year}-03-19`,
          name: "Sant Josep / San José",
          scope: "regional",
          region: "VC",
        },
        {
          date: easterMonday,
          name: "Lunes de Pascua",
          scope: "regional",
          region: "VC",
        },
        {
          date: `${year}-06-24`,
          name: "Sant Joan",
          scope: "regional",
          region: "VC",
        },
        {
          date: `${year}-10-09`,
          name: "Dia de la Comunitat Valenciana",
          scope: "regional",
          region: "VC",
        },
      ];
    case "AN": // Andalucía
      return [
        {
          date: `${year}-02-28`,
          name: "Día de Andalucía",
          scope: "regional",
          region: "AN",
        },
        {
          date: holyThursday,
          name: "Jueves Santo",
          scope: "regional",
          region: "AN",
        },
      ];
    case "PV": // País Vasco / Euskadi
      return [
        {
          date: holyThursday,
          name: "Jueves Santo",
          scope: "regional",
          region: "PV",
        },
        {
          date: easterMonday,
          name: "Lunes de Pascua",
          scope: "regional",
          region: "PV",
        },
        {
          date: `${year}-07-25`,
          name: "Santiago Apóstol",
          scope: "regional",
          region: "PV",
        },
      ];
    default:
      return [];
  }
}
