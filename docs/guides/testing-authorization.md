# Testing authorization and tenant isolation

Every API route must prove that it refuses the people it should refuse and
never shows one organization's data to another (AGENTS.md §6, PRD security
NFR "RLS tenant isolation verified by tests", REVIEW.md). This guide covers
the shared test helper, how known bugs are marked, and the route inventory
that keeps new routes from skipping these tests.

## The matrix helper

`apps/api/test/support/authz-matrix.ts` turns one spec per route into the
standard set of cases:

| Case         | What it checks                                                                                                                                              |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 401          | No session gives `401`.                                                                                                                                     |
| 403 per role | Each persona in `deny` gets `403`, and the body has no tenant B identifiers.                                                                                |
| Success      | Each persona in `allow` gets `success.status`. `success.assert` can check the body.                                                                         |
| Validation   | `invalidBody` gives `400` or `422`. `malformedJson: true` sends `{` and expects `400 MALFORMED_JSON`, never `500`.                                          |
| Cross-tenant | Tenant A's caller addresses or references a tenant B row. Expects `404` by default (no existence oracle), or `200` for a list that must leave B's rows out. |
| No leak      | Every response is searched for tenant B's org id, people, employee ids, emails and seeded rows.                                                             |

`bootTwoTenantApp()` migrates a fresh database and seeds two tenants, A
(caller) and B (victim). Each tenant has the personas `admin`, `manager`,
`report` (the manager's direct report), `peer` (outside the manager's team)
and `auditor`, plus one of each common resource (`seedTenantResources`). The
app runs on the RLS-bound `librehr_app` pool, as in production. It never
falls back to fake SQL: without Docker or `DATABASE_TEST_URL` the suite
fails rather than passing without checking anything.

```ts
let ctx: TwoTenantContext;
beforeAll(async () => {
  ctx = await bootTwoTenantApp();
});
afterAll(async () => {
  if (ctx) await ctx.db.close();
});
const get = () => ctx;

describeEndpoint(get, {
  method: "POST",
  route: "/v1/org/departments",
  path: () => "/v1/org/departments",
  validBody: () => ({ name: "Sales" }),
  invalidBody: () => ({ name: "" }),
  malformedJson: true,
  allow: ["admin"],
  deny: ["manager", "report", "peer", "auditor"],
  success: { status: 201 },
  crossTenant: [
    {
      label: "parentId of tenant B",
      request: (c) => ({
        body: { name: "Child", parentId: c.rb.departmentId },
      }),
      verify: async (c) => {
        // Read through the superuser pool (c.db.sql): B's rows are unchanged.
      },
    },
  ],
});
```

Conventions:

- Name matrix suites `<area>-authz.int.test.ts` and seed both tenants once
  in `beforeAll`.
- Keep `method` and `route` as string literals in the spec, in that order.
  The route inventory reads them from the source.
- Write cases also check, in `verify`, that tenant B's rows are unchanged.
  Read them through the superuser pool (`ctx.db.sql`).
- Use `403` for a cross-tenant case only when the role check runs before any
  lookup, and say so in a comment.
- Fixtures stay synthetic: `.invalid` emails, and generated identifiers with
  valid check digits. Never use real personal data.

A route that does not fit the helper (for example one with no 403
dimension) can use hand-written cases in a matrix suite. Put them under a
`describe("METHOD /v1/route ...")` block so the inventory finds them.

## Known failures: `knownFailing`

A case that fails today because of a known bug lands as `it.fails`, never
as `skip` or `todo`:

```ts
const FOREIGN_REFS = {
  issue: "https://github.com/miquelsolaa/librehr/issues/269",
  reason: "parentId of another tenant is stored",
};
crossTenant: [
  { label: "parentId of tenant B", request, knownFailing: FOREIGN_REFS },
];
```

- `it.fails` passes while the bug is there and fails once it is fixed. The
  fix PR then has to turn the case into a plain one, so nothing is quietly
  forgotten.
- Each known failure links an open issue and states the wrong behaviour.
- The helper adds a companion case that checks the request reached the
  handler (not `401`, not `5xx`). This way a known failure cannot be
  "failing" because of a broken fixture.

## Route inventory

As of the 8 December 2026 snapshot, `BACKLOG_CEILING` is zero: every authenticated route in the inventory has registered matrix coverage. Public routes retain explicit exemptions. This ratchet checks registered coverage, not whether every possible scenario has been tested.

`apps/api/test/route-inventory.test.ts` is a unit test with no database. It
builds the app on stub dependencies and lists every `/v1` route Hono
registers. It runs once for Community, and once more for Business through
`test/support/business-edition.ts` when `ee/` is present. Each route must
be one of:

1. registered by a matrix suite (a `*-authz.int.test.ts` file that imports
   the helper), or
2. listed in `apps/api/test/support/authz-exemptions.ts` with a reason.

The test also fails when:

- an exemption is stale (the route now has a matrix or is no longer
  registered),
- an exemption is listed twice,
- an exemption that is not public has no issue link,
- the number of non-public exempted routes differs from `BACKLOG_CEILING`
  in the test (it can only go down: lower it when you cover a route),
- a matrix file holds a skipped, `todo`, focused or conditional block
  (`describe.skip`, `it.only`, `skipIf`, ...).

Only `*-authz.int.test.ts` files earn coverage, and comments are stripped
before the specs are read, so a commented-out spec or a `describe("GET
/v1/...")` title in an older suite does not count. So the list only
shrinks.

Exemption policy:

- **Public routes** (`public: true`) answer without a session by design:
  sign-in, password reset, invitation acceptance, first-run setup, SSO
  callbacks, the OpenAPI document. They need a reason, but no issue.
- **Historical backlog:** [#289](https://github.com/miquelsolaa/librehr/issues/289)
  tracked authenticated routes that lacked registered matrix coverage. It is
  closed after the backlog reached zero. A future non-public exemption still
  needs a reason and issue link, and must not raise the ceiling.
- **New routes are never added to the backlog.** A new authenticated route
  ships with its matrix suite. `BACKLOG_CEILING` enforces this.
- The suites migrated in [#296](https://github.com/miquelsolaa/librehr/issues/296)
  use the `librehr_app` pool for requests that touch tenant data. The auth and
  SSO route-contract unit tests cover HTTP validation, licence gating and
  session response behavior with test doubles. Tenancy coverage comes from
  the integration tests. The health suite tests readiness with the runtime
  role.

## Route registration order

The route inventory also compares the Community registration sequence with
`apps/api/test/fixtures/community-route-order.txt`. A route split should leave
the fixture unchanged. For an intentional change to the API surface, review
the registration diff after updating the fixture:

```bash
pnpm --filter @librehr/api exec vitest run test/route-inventory.test.ts --update
```

## Employee records

The employee record matrix runs through the restricted application role. It
covers directory reads, profile fields by relationship, employment history
reads and writes, secondary membership reads, emergency-contact reads and
writes, custom-field values, and data-subject exports. It checks that foreign employee records
cannot be read and that denied writes leave the other tenant unchanged.
Endpoint-specific suites still cover details such as overlapping employment
periods and decrypted fields in a data-subject export.

## Checklists and notifications

The checklist matrix tests direct-report and employee ownership, validates
foreign employee and template handling, and checks that denied task updates
leave persisted data unchanged. The notification matrix checks recipient-only
reads and updates, including the 404 response for a notification sent to
another user and tenant isolation for the bulk read operation.

## Working-time records

The time-record matrix checks clock requests, current status, timesheets
and the time bank through the restricted application role. It verifies
that an offline punch associated with a different account or organization
cannot add an event. Inspector and manager reads still follow their
existing scopes, and an inspector without an employee record has no
personal clock status.

## Headcount reporting

The headcount matrix checks both JSON and downloadable CSV. Each response
contains only the administrator's organization, including when a request
names another organization. The CSV audit row identifies the requesting
administrator and organization.

## Document access

The document access matrix covers folder listing, downloads, receipts, and
deletion. It checks that employees only see their own receipt even if another
employee has acknowledged the same file. Template rendering refuses foreign
templates and foreign employees. Idempotent template deletion returns the
same result for an absent ID and a foreign ID, and the test checks that the
foreign row remains intact.

## Configuration reads

The role rules in [#295](https://github.com/miquelsolaa/librehr/issues/295)
keep schedules, shift templates and rotation patterns available to roles
that record their own working time. These endpoints list definitions.
Employee assignments use separate scoped routes. Read-only auditors do
not use these definition endpoints.

Document templates require organization-level document write access.
Checklist templates are available to roles that can assign checklists.
Custom field definitions follow the strongest employee visibility the
role can hold. Reading values for a particular employee still requires
access to that employee and the field.

To run the tests:

```bash
pnpm --filter @librehr/api exec vitest run test/route-inventory.test.ts
pnpm --filter @librehr/api exec vitest run test/departments-authz.int.test.ts --fileParallelism=false
```
