"use client";

import * as React from "react";
import type { EmployeeListItem } from "@librehr/contracts";
import { Input } from "@librehr/ui";
import type { EmployeeSearch } from "@/lib/use-employee-search";

export interface EmployeePickerProps {
  /** From `useEmployeeSearch`; the caller owns it to show load state. */
  directory: EmployeeSearch;
  value: string;
  onChange: (employeeId: string) => void;
  /** Prefix of the two control ids: `<id>-search` and `<id>-employee`. */
  id: string;
  searchLabel: string;
  selectLabel: string;
  /** Empty first option; omit to preselect the first person listed. */
  placeholder?: string;
  /** Shown when more people match than are listed. */
  truncatedHint: (shown: number, total: number) => string;
  optionLabel?: (employee: EmployeeListItem) => string;
  required?: boolean;
  disabled?: boolean;
  labelClassName?: string;
  fieldClassName?: string;
  selectClassName?: string;
}

const defaultOptionLabel = (employee: EmployeeListItem) =>
  `${employee.firstName} ${employee.lastName}`;

/**
 * Picks one employee from the whole directory: a search box that queries the
 * API and a select with the matches. Renders two fields, so it can sit in a
 * grid or a stack.
 */
export function EmployeePicker({
  directory,
  value,
  onChange,
  id,
  searchLabel,
  selectLabel,
  placeholder,
  truncatedHint,
  optionLabel = defaultOptionLabel,
  required = false,
  disabled = false,
  labelClassName = "text-sm font-medium",
  fieldClassName = "space-y-1",
  selectClassName = "min-h-11 w-full rounded-input border border-border bg-background px-3 text-sm",
}: EmployeePickerProps) {
  const { employees, total, loading, failed } = directory;
  // The chosen person stays listed when a new search no longer matches them.
  const [chosen, setChosen] = React.useState<EmployeeListItem | null>(null);
  const listed = employees.find((employee) => employee.id === value);
  React.useEffect(() => {
    if (listed) setChosen(listed);
  }, [listed]);

  const preselect = placeholder === undefined;
  const first = employees[0]?.id;
  React.useEffect(() => {
    if (preselect && !value && first) onChange(first);
  }, [preselect, value, first, onChange]);

  const options =
    value && !listed && chosen?.id === value
      ? [chosen, ...employees]
      : employees;
  const hintId = `${id}-hint`;
  const truncated = !failed && total > employees.length;

  return (
    <>
      <div className={fieldClassName}>
        <label htmlFor={`${id}-search`} className={labelClassName}>
          {searchLabel}
        </label>
        <Input
          id={`${id}-search`}
          type="search"
          autoComplete="off"
          value={directory.search}
          onChange={(e) => directory.setSearch(e.target.value)}
          aria-describedby={truncated ? hintId : undefined}
        />
        {truncated && (
          <p
            id={hintId}
            role="status"
            className="text-xs text-muted-foreground"
          >
            {truncatedHint(employees.length, total)}
          </p>
        )}
      </div>
      <div className={fieldClassName}>
        <label htmlFor={`${id}-employee`} className={labelClassName}>
          {selectLabel}
        </label>
        <select
          id={`${id}-employee`}
          required={required}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled || loading || failed}
          className={selectClassName}
        >
          {placeholder !== undefined && <option value="">{placeholder}</option>}
          {options.map((employee) => (
            <option key={employee.id} value={employee.id}>
              {optionLabel(employee)}
            </option>
          ))}
        </select>
      </div>
    </>
  );
}
