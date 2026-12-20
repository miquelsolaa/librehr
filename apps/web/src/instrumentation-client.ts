import { z } from "zod";

// Runs in the browser before any application code (Next's client
// instrumentation hook), so it is in effect before the first schema exists.
//
// Zod speeds up object parsing by generating code with `new Function`, after
// probing whether that is allowed. The page's Content-Security-Policy forbids
// eval (SEC-2), so the probe always fails in the browser and is reported as a
// policy violation on every page load. Saying so up front skips the probe;
// parsing behaves exactly as it already did under the policy.
z.config({ jitless: true });
