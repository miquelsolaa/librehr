// The raw env schema, composed from the topical fragments in their original
// order (issue order in start-up errors follows key order).
import { z } from "zod";
import { malwareScanEnvShape } from "./env-malware-scan.js";
import { storageEnvShape } from "./env-storage.js";
import { connectionEnvShape } from "./env-shape-connection.js";
import { runtimeEnvShape } from "./env-shape-runtime.js";
import { secretsEnvShape } from "./env-shape-secrets.js";

export const RawEnvObject = z.object({
  ...connectionEnvShape,
  ...secretsEnvShape,
  ...runtimeEnvShape,
  // DOC-004 document storage (local disk or S3-compatible), env-storage.ts.
  ...storageEnvShape,
  // DOC-004 malware scan hook (off by default), env-malware-scan.ts.
  ...malwareScanEnvShape,
});

export type RawEnv = z.infer<typeof RawEnvObject>;
