// Shared shape of the setup wizard form and the zone list it offers.
export interface SetupFormData {
  orgName: string;
  orgSlug: string;
  adminName: string;
  adminEmail: string;
  adminPassword: string;
  defaultLocale: "ca" | "es" | "en";
  timezone: string;
  legalEntityName: string;
  legalEntityCif: string;
  locationName: string;
  locationCity: string;
  locationRegion: string;
}

export type SetupFieldUpdater = (
  field: keyof SetupFormData,
  value: string,
) => void;

/** ORG-001: common zones offered in the wizard; the API accepts any IANA name. */
export const TIME_ZONES = [
  "Europe/Madrid",
  "Atlantic/Canary",
  "Europe/Lisbon",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "UTC",
];
