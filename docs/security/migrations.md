# Security rules for migrations

Migrations in `packages/db/migrations` are hand-written SQL, forward-only, and
run as `librehr_owner`, a `NOSUPERUSER NOCREATEROLE NOBYPASSRLS` role (see
`infra/postgres/init/00-roles.sh`). A migration that has been released is
never edited; a mistake is fixed by a later migration. This page lists the
rules that keep migrations from weakening the database's own protections.

## Rules

1. **No role passwords.** Roles and their passwords come from the bootstrap
   scripts (`infra/postgres/init/00-roles.sh`,
   `infra/scripts/create-worker-role.sh`), which read them from the
   environment. A migration never runs `CREATE ROLE ... PASSWORD '...'` or
   `ALTER ROLE ... PASSWORD '...'` with a literal, because the password would
   be the same on every install and public in the repository.
2. **No swallowed errors.** A migration never catches every error with
   `EXCEPTION WHEN OTHERS THEN NULL`. Catch the specific condition you expect
   (for example `WHEN duplicate_object THEN NULL` around `CREATE TYPE`) or let
   the migration fail, so a skipped `GRANT` or `REVOKE` cannot go unnoticed.
3. **Grants are explicit.** Default privileges give `librehr_app` `SELECT`,
   `INSERT`, `UPDATE` and `DELETE` on every new table. A migration that adds an
   append-only or otherwise restricted table revokes what the runtime role must
   not have, in the same migration.
4. **Missing roles are reported, not created.** When a migration needs a role
   that may not exist (`librehr_app`, `librehr_worker`), it checks
   `pg_roles`, raises a `WARNING` when the role is missing, and skips that
   step.

Rules 1 and 2 are enforced by `packages/db/test/migration-lint.test.ts`, which
runs with `pnpm test` in CI and lints every file in the migrations directory
(`packages/db/src/migration-lint.ts`). SQL comments are ignored, so a
migration can still explain what it replaces.

## Why 0015 is superseded

`0015_tenant_column_defaults_and_roles.sql` broke both rules: it created
`librehr_app` with the development password `librehr_dev_password` when the
role did not exist, and it wrapped that step and every grant in
`EXCEPTION WHEN OTHERS THEN NULL`. It is the only file the lint exempts, and it
stays unedited because installs have already applied it.

It is superseded as follows:

- `0018_append_only_privileges.sql` withdrew the `UPDATE` and `DELETE` that
  0015 granted on the append-only tables.
- `0052_runtime_role_grants_reassert.sql` re-applies the grants that 0015 may
  have skipped, without swallowing errors and without creating a role, and
  puts every restricted table back to the privileges the migrations before it
  intended.
- `pnpm run doctor`, with `NODE_ENV=production`, tries to sign in as
  `librehr_app`, `librehr_owner` and `librehr_worker` with the development
  password and fails if the server accepts it (`packages/db/src/dev-password-probe.ts`). A
  migration cannot do this check: reading or changing passwords needs
  superuser rights.

To rotate a password that doctor flags, follow
[Upgrading: migration 0052](../guides/upgrading.md#runtime-grants-re-asserted-development-password-check-migration-0052).
