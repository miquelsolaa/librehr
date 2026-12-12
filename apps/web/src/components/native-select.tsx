// A native <select> carrying the form-control class string that many forms
// repeated verbatim. Keeps the platform picker (keyboard and mobile friendly).
import * as React from "react";

const NATIVE_SELECT_CLASS =
  "flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring";

export function NativeSelect({
  className,
  ...props
}: React.ComponentPropsWithoutRef<"select">) {
  return (
    <select
      className={
        className ? `${NATIVE_SELECT_CLASS} ${className}` : NATIVE_SELECT_CLASS
      }
      {...props}
    />
  );
}
