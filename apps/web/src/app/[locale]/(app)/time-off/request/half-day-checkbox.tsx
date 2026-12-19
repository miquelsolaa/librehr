"use client";

export interface HalfDayCheckboxProps {
  id: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/** A half-day toggle under a date field of the leave request form. */
export function HalfDayCheckbox({
  id,
  label,
  checked,
  onChange,
}: HalfDayCheckboxProps) {
  return (
    <div className="mt-2 flex items-center gap-2">
      <input
        type="checkbox"
        id={id}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="rounded-sm border-border text-primary focus:ring-focus-ring"
      />
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
    </div>
  );
}
