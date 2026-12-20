import type { EmployeeListItem } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";

/** The largest page the employee directory serves. */
const PAGE_SIZE = 100;
/** Stops a directory that never reports its end (50 000 employees). */
const MAX_PAGES = 500;

/**
 * TIM-004: every employee the directory lists for the viewer, page by page.
 * The roster grid and the roster generator must cover the whole team, not
 * the directory's first page.
 */
export async function loadAllEmployees(): Promise<EmployeeListItem[]> {
  const all: EmployeeListItem[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await apiClient.listEmployees({ page, pageSize: PAGE_SIZE });
    all.push(...res.items);
    if (res.items.length === 0 || all.length >= res.total) break;
  }
  return all;
}
