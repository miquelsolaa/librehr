// Brand story section 1: primary mark and lockup on light and dark canvases.
import { LibreHRMark, LibreHRLogo } from "../../src/icons/index.js";

export function BrandMarks() {
  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">
          1. Brand Marks &amp; Lockups
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Rendered using pure vector geometry. Always maintain clear contrast
          against the background.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Light Theme */}
        <div className="p-8 rounded-xl bg-white border border-slate-200 shadow-xs space-y-6">
          <span className="text-xs font-semibold uppercase text-slate-400 tracking-wider">
            Light Canvas (Mediterranean Pine #1a564b)
          </span>
          <div className="flex items-center gap-6 py-4">
            <LibreHRMark size={56} className="text-[#1a564b]" />
            <div className="h-10 w-px bg-slate-200" />
            <LibreHRLogo height={42} className="text-[#1a564b]" />
          </div>
          <p className="text-xs text-slate-500 font-mono">
            Mark: 64x64 viewBox • Primary: hsl(168, 54%, 22%)
          </p>
        </div>

        {/* Dark Theme */}
        <div className="p-8 rounded-xl bg-[#11151c] border border-slate-800 shadow-xs space-y-6">
          <span className="text-xs font-semibold uppercase text-slate-400 tracking-wider">
            Dark Canvas (Luminous Sage #4ecbb6)
          </span>
          <div className="flex items-center gap-6 py-4">
            <LibreHRMark size={56} className="text-[#4ecbb6]" />
            <div className="h-10 w-px bg-slate-800" />
            <LibreHRLogo height={42} className="text-[#4ecbb6]" />
          </div>
          <p className="text-xs text-slate-400 font-mono">
            Mark: 64x64 viewBox • Primary Dark: hsl(168, 55%, 55%)
          </p>
        </div>
      </div>
    </section>
  );
}
