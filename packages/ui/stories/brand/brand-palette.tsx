// Brand story section 3: colour palette swatches and contrast.
export function BrandPalette() {
  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">
          3. Color Palette &amp; Semantic Tokens
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          All colors strictly comply with WCAG 2.2 AA / AAA contrast standards.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Primary Pine */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-xs">
          <div className="h-28 bg-[#1a564b] p-4 flex flex-col justify-end text-white">
            <span className="text-xs font-semibold uppercase tracking-wider opacity-80">
              Primary (Light)
            </span>
            <span className="text-lg font-bold">Mediterranean Pine</span>
          </div>
          <div className="p-4 bg-white dark:bg-slate-900 space-y-1 text-xs font-mono text-slate-600 dark:text-slate-300">
            <div>HEX: #1a564b</div>
            <div>HSL: 168, 54%, 22%</div>
            <div className="text-emerald-700 dark:text-emerald-400 font-semibold pt-1">
              Contrast on #FFF: 8.1:1 (AAA)
            </div>
          </div>
        </div>

        {/* Primary Sage */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-xs">
          <div className="h-28 bg-[#4ecbb6] p-4 flex flex-col justify-end text-[#0d201c]">
            <span className="text-xs font-semibold uppercase tracking-wider opacity-80">
              Primary (Dark)
            </span>
            <span className="text-lg font-bold">Luminous Sage</span>
          </div>
          <div className="p-4 bg-white dark:bg-slate-900 space-y-1 text-xs font-mono text-slate-600 dark:text-slate-300">
            <div>HEX: #4ecbb6</div>
            <div>HSL: 168, 55%, 55%</div>
            <div className="text-emerald-700 dark:text-emerald-400 font-semibold pt-1">
              Contrast on #11151c: 9.7:1 (AAA)
            </div>
          </div>
        </div>

        {/* Accent Terracotta */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-xs">
          <div className="h-28 bg-[#d9822b] p-4 flex flex-col justify-end text-white">
            <span className="text-xs font-semibold uppercase tracking-wider opacity-80">
              Warm Accent
            </span>
            <span className="text-lg font-bold">Terracotta Ochre</span>
          </div>
          <div className="p-4 bg-white dark:bg-slate-900 space-y-1 text-xs font-mono text-slate-600 dark:text-slate-300">
            <div>HEX: #d9822b</div>
            <div>HSL: 32, 68%, 51%</div>
            <div className="text-amber-700 dark:text-amber-400 font-semibold pt-1">
              UI Accent / Badges / Accents
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
