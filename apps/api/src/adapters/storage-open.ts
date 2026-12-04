import type { StoragePort } from "../ports/storage.js";
import type { ApiEnv } from "../env.js";
import { LocalStorageAdapter, assertStorageWritable } from "./storage-local.js";
import { S3StorageAdapter } from "./storage-s3.js";

/** Why the configured storage cannot be used; safe to log (no secrets). */
export class StorageUnavailableError extends Error {
  constructor(
    readonly driver: "local" | "s3",
    readonly reason: string,
  ) {
    super(`Document storage (${driver}) is unavailable: ${reason}`);
    this.name = "StorageUnavailableError";
  }
}

function errorCode(err: unknown): string {
  const e = err as { code?: unknown; name?: unknown } | null;
  return String(e?.code ?? e?.name ?? "unknown");
}

/**
 * DOC-004: opens the configured storage driver and checks it is usable, so
 * the API refuses to start instead of failing on the first upload.
 */
export async function openStorage(
  env: Pick<ApiEnv, "STORAGE_DRIVER" | "STORAGE_LOCAL_DIR" | "STORAGE_S3">,
): Promise<StoragePort> {
  if (env.STORAGE_DRIVER === "s3") {
    if (!env.STORAGE_S3) {
      throw new StorageUnavailableError("s3", "missing configuration");
    }
    const adapter = S3StorageAdapter.fromConfig(env.STORAGE_S3);
    try {
      await adapter.assertReachable();
    } catch (err) {
      throw new StorageUnavailableError("s3", errorCode(err));
    }
    return adapter;
  }
  // Without STORAGE_LOCAL_DIR the adapter falls back to ./data/storage under
  // the cwd, which in the container is outside the mounted storage volume.
  try {
    const adapter = new LocalStorageAdapter(env.STORAGE_LOCAL_DIR);
    assertStorageWritable(env.STORAGE_LOCAL_DIR);
    return adapter;
  } catch (err) {
    throw new StorageUnavailableError("local", errorCode(err));
  }
}
