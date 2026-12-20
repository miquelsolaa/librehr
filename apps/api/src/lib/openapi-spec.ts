import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { openApiSpecUrl } from "@librehr/contracts/openapi-spec";
import { logger } from "../middleware/logger.js";

let cached: unknown;

/**
 * Reads the generated OpenAPI document once and keeps it in memory: it is
 * about 1 MB and does not change while the process runs.
 *
 * The file is tracked in git and copied into the API image with `packages/`.
 * If it is missing the endpoint still answers, with a stub, and logs why.
 */
export function loadOpenApiSpec(): unknown {
  if (cached !== undefined) return cached;
  try {
    cached = JSON.parse(
      fs.readFileSync(fileURLToPath(openApiSpecUrl), "utf-8"),
    ) as unknown;
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : "unknown" },
      "generated OpenAPI document could not be read; serving a stub",
    );
    // Not cached, so a file restored later is picked up without a restart.
    return {
      openapi: "3.1.0",
      info: { title: "LibreHR API", version: "0.1.0" },
      paths: {},
    };
  }
  return cached;
}
