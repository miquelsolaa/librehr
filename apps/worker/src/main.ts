// Process entry point of the worker (Docker CMD, `pnpm dev`, `pnpm start`).
// An explicit entry module replaces the old `argv[1].endsWith("index.ts")`
// guard, which would silently start nothing once the worker runs from
// compiled or bundled output.
import { runWorker } from "./index.js";

runWorker();
