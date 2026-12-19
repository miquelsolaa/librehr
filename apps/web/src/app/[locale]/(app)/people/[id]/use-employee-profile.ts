"use client";

import * as React from "react";
import type {
  CustomFieldDefinition,
  CustomFieldValue,
  EmergencyContact,
  EmployeeProfile,
} from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";

export interface EmployeeProfileState {
  employee: EmployeeProfile | null;
  loading: boolean;
  /** "We could not ask" (retry) is not "there is no such employee" (404). */
  loadFailure: "notFound" | "error" | null;
  retry: () => void;
  /** Replaces the profile with the API's answer to an action. */
  setEmployee: (employee: EmployeeProfile) => void;
  /** Re-reads the profile, keeping the one shown if that fails. */
  refreshEmployee: () => void;
  contacts: EmergencyContact[];
  contactsError: boolean;
  customFields: CustomFieldValue[];
  allDefinitions: CustomFieldDefinition[];
  /** Re-reads emergency contacts and custom fields. */
  reloadExtras: () => void;
}

/**
 * Loads one employee's profile with its emergency contacts and custom
 * fields. An answer for a previous employee never lands on the current one.
 */
export function useEmployeeProfile(id: string): EmployeeProfileState {
  const [employee, setEmployee] = React.useState<EmployeeProfile | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadFailure, setLoadFailure] =
    React.useState<EmployeeProfileState["loadFailure"]>(null);
  const [reloadKey, setReloadKey] = React.useState(0);
  const activeEmployeeId = React.useRef<string | null>(null);
  const profileGeneration = React.useRef(0);
  const [contacts, setContacts] = React.useState<EmergencyContact[]>([]);
  const [contactsError, setContactsError] = React.useState(false);
  const [customFields, setCustomFields] = React.useState<CustomFieldValue[]>(
    [],
  );
  const [allDefinitions, setAllDefinitions] = React.useState<
    CustomFieldDefinition[]
  >([]);

  const loadExtraData = React.useCallback(async (empId: string) => {
    const generation = profileGeneration.current;
    const [cts, cfs, defs] = await Promise.allSettled([
      apiClient.listEmergencyContacts(empId),
      apiClient.getEmployeeCustomFields(empId),
      apiClient.listCustomFields(),
    ]);
    if (
      activeEmployeeId.current !== empId ||
      profileGeneration.current !== generation
    )
      return;
    if (cts.status === "fulfilled") {
      setContacts(cts.value);
      setContactsError(false);
    } else {
      setContactsError(true);
    }
    if (cfs.status === "fulfilled") setCustomFields(cfs.value);
    if (defs.status === "fulfilled") setAllDefinitions(defs.value);
  }, []);

  React.useEffect(() => {
    if (!id) return;
    const generation = ++profileGeneration.current;
    activeEmployeeId.current = id;
    setLoading(true);
    setLoadFailure(null);
    setEmployee(null);
    setContacts([]);
    setContactsError(false);
    setCustomFields([]);
    setAllDefinitions([]);
    apiClient
      .getEmployee(id)
      .then((emp) => {
        if (profileGeneration.current !== generation) return;
        setEmployee(emp);
      })
      .catch((err: unknown) => {
        if (profileGeneration.current !== generation) return;
        setEmployee(null);
        const status =
          typeof err === "object" && err !== null && "status" in err
            ? err.status
            : null;
        setLoadFailure(status === 404 ? "notFound" : "error");
      })
      .finally(() => {
        if (profileGeneration.current === generation) setLoading(false);
      });

    void loadExtraData(id);
    return () => {
      if (profileGeneration.current === generation) {
        activeEmployeeId.current = null;
        profileGeneration.current++;
      }
    };
  }, [id, loadExtraData, reloadKey]);

  // A new employment period changes the job data shown here (#131).
  const refreshEmployee = React.useCallback(() => {
    const target = activeEmployeeId.current;
    const generation = profileGeneration.current;
    if (!target) return;
    void apiClient
      .getEmployee(target)
      .then((emp) => {
        if (profileGeneration.current === generation) setEmployee(emp);
      })
      .catch(() => {
        // Keep the profile shown; the history list itself is up to date.
      });
  }, []);

  const retry = React.useCallback(() => setReloadKey((key) => key + 1), []);
  const reloadExtras = React.useCallback(() => {
    if (activeEmployeeId.current) void loadExtraData(activeEmployeeId.current);
  }, [loadExtraData]);

  return {
    employee,
    loading,
    loadFailure,
    retry,
    setEmployee,
    refreshEmployee,
    contacts,
    contactsError,
    customFields,
    allDefinitions,
    reloadExtras,
  };
}
