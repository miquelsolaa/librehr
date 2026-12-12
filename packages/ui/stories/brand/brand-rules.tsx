// Brand story section 4: do and do not rules.
export function BrandRules() {
  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">
          4. Brand Rules: Do&rsquo;s and Don&rsquo;ts
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Preserve the integrity and recognition of the LibreHR mark.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="p-6 rounded-xl border border-emerald-200 bg-emerald-50/50 dark:bg-emerald-950/20 dark:border-emerald-800/40 space-y-3">
          <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300 font-bold text-sm">
            <span className="h-5 w-5 rounded-full bg-emerald-600 text-white flex items-center justify-center text-xs">
              ✓
            </span>
            DO
          </div>
          <ul className="text-xs text-slate-700 dark:text-slate-300 space-y-2 list-disc list-inside">
            <li>
              Use the official SVG paths and specified CSS tokens (
              <code className="font-mono">--primary</code>,{" "}
              <code className="font-mono">currentColor</code>).
            </li>
            <li>Provide ample clear space around all lockups and marks.</li>
            <li>
              Use the dark variant (<code className="font-mono">#4ecbb6</code>)
              when rendering over dark charcoal or slate backgrounds.
            </li>
            <li>Respect the 64x64 geometric proportions when scaling.</li>
          </ul>
        </div>

        <div className="p-6 rounded-xl border border-rose-200 bg-rose-50/50 dark:bg-rose-950/20 dark:border-rose-800/40 space-y-3">
          <div className="flex items-center gap-2 text-rose-800 dark:text-rose-300 font-bold text-sm">
            <span className="h-5 w-5 rounded-full bg-rose-600 text-white flex items-center justify-center text-xs">
              ✕
            </span>
            DON&rsquo;T
          </div>
          <ul className="text-xs text-slate-700 dark:text-slate-300 space-y-2 list-disc list-inside">
            <li>
              Do not rotate or tilt the arc. The opening must always face the
              upper-right (10 o&rsquo;clock to 2 o&rsquo;clock meridian).
            </li>
            <li>
              Do not alter the relative size or offset position of the central
              nucleus dot.
            </li>
            <li>
              Do not apply bevels, heavy drop shadows, or uncalibrated
              multi-color gradients.
            </li>
            <li>
              Do not place low-contrast dark pine marks on dark backgrounds.
            </li>
          </ul>
        </div>
      </div>
    </section>
  );
}
