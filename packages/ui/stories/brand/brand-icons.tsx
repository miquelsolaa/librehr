// Brand story section 5: module icon set.
import {
  IconEmployees,
  IconOrgChart,
  IconTimeOff,
  IconClockIn,
  IconDocuments,
  IconOnboarding,
  IconReports,
  IconSettings,
} from "../../src/icons/index.js";

export function BrandIcons() {
  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">
          5. Module Iconography (24px Grid, 1.75 Stroke)
        </h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Hand-crafted icons designed to harmonize seamlessly with Lucide
          conventions while maintaining distinct domain character.
        </p>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {[
          {
            name: "Employees",
            component: <IconEmployees size={24} />,
            desc: "People & Org",
          },
          {
            name: "Org Chart",
            component: <IconOrgChart size={24} />,
            desc: "Structure",
          },
          {
            name: "Time Off",
            component: <IconTimeOff size={24} />,
            desc: "Ledger & Balances",
          },
          {
            name: "Clock In",
            component: <IconClockIn size={24} />,
            desc: "Jornada Tracking",
          },
          {
            name: "Documents",
            component: <IconDocuments size={24} />,
            desc: "Vault & Files",
          },
          {
            name: "Onboarding",
            component: <IconOnboarding size={24} />,
            desc: "Checklists & Flows",
          },
          {
            name: "Reports",
            component: <IconReports size={24} />,
            desc: "Audits & Exports",
          },
          {
            name: "Settings",
            component: <IconSettings size={24} />,
            desc: "System Config",
          },
        ].map((icon) => (
          <div
            key={icon.name}
            className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center text-center space-y-2"
          >
            <div className="p-3 rounded-lg bg-white dark:bg-slate-800 text-[#1a564b] dark:text-[#4ecbb6] shadow-xs">
              {icon.component}
            </div>
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              {icon.name}
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {icon.desc}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
