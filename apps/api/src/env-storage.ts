import { z } from "zod";
import type { S3StorageConfig } from "./adapters/storage-s3.js";

const DEV_STORAGE_LOCAL_DIR = "./data/storage";

const optionalTrimmed = z.preprocess(
  (v) => (typeof v === "string" ? v.trim() || undefined : v),
  z.string().optional(),
);

/**
 * DOC-004 document storage settings, merged into the API env schema. The S3
 * driver talks only to the endpoint the self-hoster configures.
 */
export const storageEnvShape = {
  // `local` writes under STORAGE_LOCAL_DIR; `s3` writes to the configured
  // S3-compatible bucket. Anything else refuses to start.
  STORAGE_DRIVER: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(["local", "s3"]).default("local"),
  ),
  // Where the local driver keeps document files. The compose file mounts
  // the storage volume here; relative paths resolve against the cwd.
  STORAGE_LOCAL_DIR: z.preprocess(
    (v) => (typeof v === "string" ? v.trim() || undefined : v),
    z.string().default(DEV_STORAGE_LOCAL_DIR),
  ),
  STORAGE_S3_ENDPOINT: optionalTrimmed.pipe(
    z
      .string()
      .url()
      .refine((u) => /^https?:\/\//.test(u), "must be an http(s) URL")
      .optional(),
  ),
  STORAGE_S3_REGION: z.preprocess(
    (v) => (typeof v === "string" ? v.trim() || undefined : v),
    z.string().default("us-east-1"),
  ),
  STORAGE_S3_BUCKET: optionalTrimmed,
  STORAGE_S3_ACCESS_KEY_ID: optionalTrimmed,
  STORAGE_S3_SECRET_ACCESS_KEY: optionalTrimmed,
  // Path-style (`endpoint/bucket/key`) is what MinIO and most self-hosted
  // stores expect; set false for virtual-hosted buckets.
  STORAGE_S3_FORCE_PATH_STYLE: z.preprocess(
    (v) => (typeof v === "string" ? v.trim().toLowerCase() || undefined : v),
    z
      .enum(["true", "false", "1", "0"])
      .default("true")
      .transform((v) => v === "true" || v === "1"),
  ),
};

type StorageEnvInput = z.output<z.ZodObject<typeof storageEnvShape>>;

const S3_REQUIRED = [
  "STORAGE_S3_ENDPOINT",
  "STORAGE_S3_BUCKET",
  "STORAGE_S3_ACCESS_KEY_ID",
  "STORAGE_S3_SECRET_ACCESS_KEY",
] as const;

/** With STORAGE_DRIVER=s3 every connection setting must be present. */
export function refineStorageEnv(
  env: StorageEnvInput,
  ctx: z.RefinementCtx,
): void {
  if (env.STORAGE_DRIVER !== "s3") return;
  for (const key of S3_REQUIRED) {
    if (!env[key]) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `is required when STORAGE_DRIVER=s3`,
      });
    }
  }
}

/** The S3 settings, or undefined on the local driver. */
export function s3ConfigFrom(
  env: StorageEnvInput,
): S3StorageConfig | undefined {
  if (env.STORAGE_DRIVER !== "s3") return undefined;
  const {
    STORAGE_S3_ENDPOINT: endpoint,
    STORAGE_S3_BUCKET: bucket,
    STORAGE_S3_ACCESS_KEY_ID: accessKeyId,
    STORAGE_S3_SECRET_ACCESS_KEY: secretAccessKey,
  } = env;
  // refineStorageEnv already rejected a missing value.
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error("Incomplete S3 storage configuration");
  }
  return {
    endpoint,
    region: env.STORAGE_S3_REGION,
    bucket,
    accessKeyId,
    secretAccessKey,
    forcePathStyle: env.STORAGE_S3_FORCE_PATH_STYLE,
  };
}
