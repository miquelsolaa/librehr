import { AppError } from "../errors/index.js";

/** Preserve the existing problem response while converting route failures to typed errors. */
export function legacyRouteError(
  status: number,
  title: string,
  code: string,
  detail: string,
): AppError {
  return new AppError({
    status,
    title,
    code,
    detail,
    includeRequestContext: false,
  });
}
