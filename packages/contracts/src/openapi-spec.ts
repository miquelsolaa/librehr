/**
 * Location of the generated OpenAPI document (`pnpm contracts:generate`).
 *
 * Resolved relative to this module so it holds wherever the consumer runs
 * from (dev, tests, the API image). Kept out of the package index so bundlers
 * of the web app never see the 1 MB asset reference.
 */
export const openApiSpecUrl = new URL(
  "../generated/openapi.json",
  import.meta.url,
);
