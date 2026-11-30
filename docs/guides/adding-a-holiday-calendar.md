# Adding a Holiday Calendar

LibreHR supports location-specific and regional public holiday calendars.

## 1. Domain Types (`packages/core/src/calendar/holidays.ts`)

A holiday is represented by:

```typescript
export interface PublicHoliday {
  date: string; // ISO 8601 YYYY-MM-DD
  name: string;
  scope: "national" | "regional" | "local";
}
```

## 2. Adding Calendar Data

1. Add new regional or national entries in `packages/db/seeds/holidays-es.ts` or create a new seed file `holidays-<country>.ts`.
2. Seed data must reference official state gazettes (e.g. Boletín Oficial del Estado - BOE, Diari Oficial de la Generalitat de Catalunya - DOGC).
3. Do not assume midnights or perform UTC arithmetic; calendar days are stored strictly as `date` strings in the location's timezone.

## 3. Seeding a location through the API

`POST /v1/calendar/seed-statutory` and `POST /v1/calendar/holidays` need `org.write` and a `locationId` of the caller's organization. An unknown location, or one of another organization, gets `404 LOCATION_NOT_FOUND` and no calendar is created. When `region` or `city` is omitted, the location's own region and city are used.

A location has at most one calendar per year (unique index, migration 0048), so concurrent seeds or holiday additions for the same location and year all write to the same calendar.

`GET /v1/calendar/holidays` is read-only: it never creates a calendar. A location with no calendar for the year returns `[]`, and an unknown location, or one of another organization, gets the same `404 LOCATION_NOT_FOUND`. Submitting a leave request also only reads the location's holidays, so a location without a calendar counts every weekday as a working day until an administrator adds holidays or seeds the statutory ones.

## 4. Testing

Add unit tests in `packages/core/test/calendar.test.ts` verifying working-day computations for the new calendar dates.
