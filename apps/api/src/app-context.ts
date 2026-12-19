// Values every route-mounting helper of the app shares, resolved once in createApp.
import type { RateLimitStore } from "./lib/rate-limit-store.js";
import type { RateLimitOverrides } from "./routes/rate-limit-overrides.js";
import type { TimeTrackingConfig } from "./lib/time-tracking-config.js";
import type { createTimeChainSigner } from "./lib/time-chain.js";
import type { AppConfig, AppDependencies } from "./app-config.js";

type TimeChainSigner = ReturnType<typeof createTimeChainSigner>;

export interface AppContext {
  deps: AppDependencies;
  config: AppConfig;
  rateLimitStore: RateLimitStore;
  /** Shared by every route-level limiter; overrides are test-only. */
  limited: { rateLimitStore: RateLimitStore; trustProxy: number | undefined };
  limits: RateLimitOverrides;
  signTimeEvent: TimeChainSigner;
  timeChainKey: string;
  timeTracking: TimeTrackingConfig;
}
