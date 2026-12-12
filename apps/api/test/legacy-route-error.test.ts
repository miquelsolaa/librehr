import { expect, it } from "vitest";
import { legacyRouteError } from "../src/lib/legacy-route-error.js";
import { AppError } from "../src/errors/index.js";

it("retains the established public error fields without request-specific additions", () => {
  const error = legacyRouteError(
    403,
    "Forbidden",
    "FORBIDDEN",
    "Access denied",
  );
  expect(error).toBeInstanceOf(AppError);
  expect(error).toMatchObject({
    status: 403,
    title: "Forbidden",
    code: "FORBIDDEN",
    detail: "Access denied",
    includeRequestContext: false,
  });
});
