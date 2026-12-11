import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

// Repository root: the web app imports workspace packages (and the i18n
// catalogs) from outside apps/web, so file tracing must start here.
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Directory requests carry session credentials, including during dev HMR.
  experimental: {
    serverComponentsHmrCache: false,
    // Both workspace packages are consumed through one barrel file; this
    // lets a page load only the modules it names. `lucide-react` is on
    // Next's default list already.
    optimizePackageImports: ["@librehr/ui", "@librehr/contracts"],
  },
  // The production image runs the self-contained server in
  // .next/standalone instead of `next start`, so it ships only the files the
  // server actually needs (no pnpm, no full node_modules, no sources).
  output: "standalone",
  outputFileTracingRoot: repoRoot,
  transpilePackages: ["@librehr/ui", "@librehr/i18n", "@librehr/contracts"],
  poweredByHeader: false,
  webpack: (config) => {
    config.resolve.extensionAlias = {
      ".js": [".ts", ".tsx", ".js", ".jsx"],
      ".jsx": [".tsx", ".jsx"],
    };
    return config;
  },
};

export default withNextIntl(nextConfig);
