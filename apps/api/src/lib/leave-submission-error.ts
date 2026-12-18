import { AppError, type AppErrorInit } from "../errors/index.js";

class LeaveSubmissionError extends AppError {
  constructor(init: AppErrorInit) {
    super({ ...init, includeRequestContext: false });
  }
}

/** Preserve the public LEA-003 error details while using the shared handler. */
export function leaveSubmissionError(result: {
  error: string;
  message?: string | undefined;
}): AppError {
  const { error: code, message } = result;
  switch (code) {
    case "FORBIDDEN":
      return new LeaveSubmissionError({
        status: 403,
        title: "Forbidden",
        code,
        detail: "Cannot request leave on behalf of another employee",
      });
    case "TARGET_EMPLOYEE_NOT_FOUND":
      return new LeaveSubmissionError({
        status: 404,
        title: "Not Found",
        code,
        detail: "Employee not found",
      });
    case "LEAVE_TYPE_NOT_FOUND":
      return new LeaveSubmissionError({
        status: 404,
        title: "Not Found",
        code,
        detail: "Leave type not found",
      });
    case "COVERAGE_UNVERIFIABLE":
      return new LeaveSubmissionError({
        status: 409,
        title: "Coverage cannot be verified",
        code,
        detail: message,
      });
    case "COVERAGE_NOT_CONFIGURED":
      return new LeaveSubmissionError({
        status: 409,
        title: "Coverage policy not configured",
        code,
        detail: message,
      });
    case "HOLIDAY_CALENDAR_MISSING":
      return new LeaveSubmissionError({
        status: 409,
        title: "Holiday calendar not set up",
        code,
        detail: message,
      });
    case "OVERLAPPING_REQUEST":
      return new LeaveSubmissionError({
        status: 409,
        title: "Conflict",
        code,
        detail: message,
      });
    default:
      return new LeaveSubmissionError({
        status: 400,
        title: "Validation Error",
        code,
        detail: message ?? "Invalid leave request",
      });
  }
}
