import type * as React from "react";

/** One labelled value in a profile card. */
export function ProfileField({
  label,
  valueClassName = "text-foreground",
  children,
}: {
  label: string;
  valueClassName?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <span className="text-xs text-muted-foreground block">{label}</span>
      <span className={valueClassName}>{children}</span>
    </div>
  );
}
