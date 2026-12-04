import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  StorageUnavailableError,
  openStorage,
} from "../src/adapters/storage-open.js";
import { LocalStorageAdapter } from "../src/adapters/storage-local.js";

describe("openStorage (DOC-004)", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "librehr-open-storage-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("opens the local driver on a writable directory", async () => {
    const storage = await openStorage({
      STORAGE_DRIVER: "local",
      STORAGE_LOCAL_DIR: path.join(root, "volume"),
    });
    expect(storage).toBeInstanceOf(LocalStorageAdapter);
  });

  it("refuses a local directory it cannot create", async () => {
    const file = path.join(root, "not-a-dir");
    fs.writeFileSync(file, "x");
    await expect(
      openStorage({
        STORAGE_DRIVER: "local",
        STORAGE_LOCAL_DIR: path.join(file, "volume"),
      }),
    ).rejects.toBeInstanceOf(StorageUnavailableError);
  });

  it("refuses the s3 driver without its settings", async () => {
    await expect(
      openStorage({ STORAGE_DRIVER: "s3", STORAGE_LOCAL_DIR: root }),
    ).rejects.toMatchObject({ driver: "s3", reason: "missing configuration" });
  });
});
