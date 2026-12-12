// Process, database and public URL settings (first fragment of the env schema).
import { z } from "zod";
import {
  DEV_APP_URL,
  DEV_BETTER_AUTH_SECRET,
  DEV_BETTER_AUTH_URL,
  DEV_DATABASE_MIGRATION_URL,
  DEV_DATABASE_URL,
} from "./env-values.js";
import { optionalString, origin, secret } from "./env-primitives.js";

export const connectionEnvShape = {
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().default(3001),
  DATABASE_URL: z.string().min(1).default(DEV_DATABASE_URL),
  DATABASE_MIGRATION_URL: z.string().min(1).default(DEV_DATABASE_MIGRATION_URL),
  BETTER_AUTH_SECRET: secret(DEV_BETTER_AUTH_SECRET),
  BETTER_AUTH_URL: z.string().default(DEV_BETTER_AUTH_URL),
  // Public URL of the web app, normalised to an origin: it is always an
  // allowed CORS origin.
  APP_URL: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().default(DEV_APP_URL).pipe(origin),
  ),
  // Only used to recognise the bootstrap superuser in DATABASE_URL.
  POSTGRES_USER: optionalString,
};
