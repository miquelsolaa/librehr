// Decorative left panel of the sign-in page: the day so far as the brand ring.
"use client";

import * as React from "react";
import { DayRing } from "@librehr/ui";

export function DayRingPanel({ locale }: { locale: string }) {
  // Read in the browser: the panel shows the viewer's own day and hour.
  const [now, setNow] = React.useState<Date | null>(null);
  React.useEffect(() => {
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <div
      aria-hidden="true"
      className="relative hidden overflow-hidden bg-primary text-primary-foreground lg:block"
    >
      <div className="absolute -bottom-48 -left-48 h-184 w-184">
        <DayRing
          size="100%"
          tone="working"
          from={now ? 0 : null}
          span={now ? ((now.getHours() % 12) * 60 + now.getMinutes()) / 720 : 0}
          className="text-primary-foreground"
          trackClassName="stroke-primary-foreground/15"
        />
      </div>
      {now && (
        <div className="relative p-12 xl:p-16">
          <p className="font-display text-6xl font-semibold tabular-nums tracking-tight">
            {new Intl.DateTimeFormat(locale, {
              hour: "2-digit",
              minute: "2-digit",
            }).format(now)}
          </p>
          <p className="mt-3 text-lg text-primary-foreground/80">
            {new Intl.DateTimeFormat(locale, {
              weekday: "long",
              day: "numeric",
              month: "long",
            }).format(now)}
          </p>
        </div>
      )}
    </div>
  );
}
