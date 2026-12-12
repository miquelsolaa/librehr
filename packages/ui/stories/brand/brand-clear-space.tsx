// Brand story section 2: clear space and minimum sizes.
import { LibreHRMark } from "../../src/icons/index.js";

export function BrandClearSpace() {
  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">
          2. Clear Space &amp; Minimum Sizes
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Clear space prevents visual clutter. Maintain at least 0.5x radius
          padding around the mark.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="p-6 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center">
          <div className="relative p-8 border-2 border-dashed border-emerald-400 rounded-lg inline-flex items-center justify-center">
            <span className="absolute top-2 text-[10px] font-mono text-emerald-600 dark:text-emerald-400">
              min clear space = 0.5r
            </span>
            <LibreHRMark
              size={64}
              className="text-[#1a564b] dark:text-[#4ecbb6]"
            />
          </div>
          <span className="mt-4 text-xs text-slate-500 font-medium">
            Clear Space Safe Zone
          </span>
        </div>

        <div className="p-6 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-slate-500">
            Legibility at Micro Sizes
          </h3>
          <div className="flex items-center gap-6 pt-2">
            <div className="flex flex-col items-center gap-2">
              <LibreHRMark
                size={16}
                className="text-[#1a564b] dark:text-[#4ecbb6]"
              />
              <span className="text-[11px] font-mono text-slate-400">
                16px (Favicon)
              </span>
            </div>
            <div className="flex flex-col items-center gap-2">
              <LibreHRMark
                size={24}
                className="text-[#1a564b] dark:text-[#4ecbb6]"
              />
              <span className="text-[11px] font-mono text-slate-400">
                24px (Dense UI)
              </span>
            </div>
            <div className="flex flex-col items-center gap-2">
              <LibreHRMark
                size={32}
                className="text-[#1a564b] dark:text-[#4ecbb6]"
              />
              <span className="text-[11px] font-mono text-slate-400">
                32px (Navbar)
              </span>
            </div>
            <div className="flex flex-col items-center gap-2">
              <LibreHRMark
                size={48}
                className="text-[#1a564b] dark:text-[#4ecbb6]"
              />
              <span className="text-[11px] font-mono text-slate-400">
                48px (Touch App)
              </span>
            </div>
          </div>
          <p className="text-xs text-slate-500">
            The geometry features a 6px stroke and 7.5px nucleus radius on a
            64px grid, ensuring crisp subpixel rendering even on low-DPI
            displays at 16x16.
          </p>
        </div>
      </div>
    </section>
  );
}
