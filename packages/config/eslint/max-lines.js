// File-size guard for AGENTS.md section 4 ("keep files under ~300 lines").
//
// Review alone did not hold the line, so `max-lines` is an error for source
// files. Files that were already over the limit when the rule landed are
// listed in `MAX_LINES_ALLOWLIST` and exempt. The list is a ratchet: it only
// shrinks. When you split a listed file below the limit, delete its entry in
// the same PR and lower the ceiling in test/max-lines.test.ts. Never add a
// new entry; split the file instead (issue #37).
//
// Tests, e2e specs, seeds, generated code and migrations are out of scope:
// their length follows the data or the cases they cover.

export const MAX_LINES = 300;

/**
 * Source files over the limit when the rule landed, as plain repo-relative
 * paths. Only remove entries.
 */
export const MAX_LINES_ALLOWLIST = [
  "packages/contracts/scripts/generate-openapi.ts",
];

/**
 * Next.js route segments use `[id]` and `(app)`, which are glob syntax.
 * Backslash is escaped too, so an escape already in the path cannot pair
 * with the one added here and leave a metacharacter live.
 */
export const literalGlob = (path) => path.replace(/[\\[\]()]/g, "\\$&");

export const maxLinesConfigs = [
  {
    files: ["**/*.{ts,tsx,js,jsx,mjs,cjs}"],
    ignores: [
      "**/*.test.{ts,tsx}",
      "**/*.spec.{ts,tsx}",
      "**/test/**",
      "**/e2e/**",
      "**/seeds/**",
      "**/generated/**",
      "**/migrations/**",
      ...MAX_LINES_ALLOWLIST.map(literalGlob),
    ],
    rules: {
      "max-lines": [
        "error",
        { max: MAX_LINES, skipBlankLines: true, skipComments: true },
      ],
    },
  },
];
