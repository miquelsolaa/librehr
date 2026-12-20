import * as React from "react";
import type { EmployeeListItem } from "@librehr/contracts";
import { getApiClient } from "@/lib/api-client";

const PAGE_SIZE = 50;
const DEBOUNCE_MS = 250;

export interface EmployeeSearch {
  search: string;
  setSearch: (value: string) => void;
  /** The first page of people matching `search`. */
  employees: EmployeeListItem[];
  /** How many people match in all; more than `employees` when truncated. */
  total: number;
  loading: boolean;
  failed: boolean;
  reload: () => void;
}

/**
 * Search-as-you-type over the paginated employee directory. A picker built on
 * a single page would silently hide everyone past it; here the caller gets
 * `total` to say so, and the search reaches the whole directory.
 */
export function useEmployeeSearch(enabled = true): EmployeeSearch {
  const [search, setSearch] = React.useState("");
  const [employees, setEmployees] = React.useState<EmployeeListItem[]>([]);
  const [total, setTotal] = React.useState(0);
  const [loading, setLoading] = React.useState(enabled);
  const [failed, setFailed] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  // Only the latest request may update the list, and none after unmount.
  const sequence = React.useRef(0);

  const term = search.trim();
  React.useEffect(() => {
    if (!enabled) return;
    const request = ++sequence.current;
    setLoading(true);
    setFailed(false);
    const timer = window.setTimeout(
      () => {
        getApiClient()
          .listEmployees({
            pageSize: PAGE_SIZE,
            ...(term ? { search: term } : {}),
          })
          .then((response) => {
            if (request !== sequence.current) return;
            setEmployees(response.items);
            setTotal(response.total);
          })
          .catch(() => {
            if (request !== sequence.current) return;
            setEmployees([]);
            setTotal(0);
            setFailed(true);
          })
          .finally(() => {
            if (request === sequence.current) setLoading(false);
          });
      },
      term ? DEBOUNCE_MS : 0,
    );
    return () => {
      sequence.current++;
      window.clearTimeout(timer);
    };
  }, [enabled, term, attempt]);

  const reload = React.useCallback(() => setAttempt((n) => n + 1), []);

  return { search, setSearch, employees, total, loading, failed, reload };
}
