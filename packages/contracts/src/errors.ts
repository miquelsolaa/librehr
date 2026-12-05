import { z } from "zod";

export const FieldErrorSchema = z.object({
  field: z.string(),
  message: z.string(),
});

export const ProblemDetailsSchema = z.object({
  type: z.string().default("about:blank"),
  title: z.string(),
  status: z.number().int(),
  detail: z.string().optional(),
  instance: z.string().optional(),
  code: z.string().optional(),
  traceId: z.string().optional(),
  errors: z.array(FieldErrorSchema).optional(),
});

export type ProblemDetails = z.infer<typeof ProblemDetailsSchema>;

/** 413 problem code: the request body is larger than the endpoint allows. */
export const PAYLOAD_TOO_LARGE_CODE = "PAYLOAD_TOO_LARGE";

/** 415 problem code: the file type is not allowed or its content does not match. */
export const UNSUPPORTED_MEDIA_TYPE_CODE = "UNSUPPORTED_MEDIA_TYPE";

/** 422 problem code: the malware scan flagged the uploaded file (DOC-004). */
export const MALWARE_DETECTED_CODE = "MALWARE_DETECTED";

/** 503 problem code: the malware scanner gave no verdict, so the upload was refused. */
export const MALWARE_SCAN_UNAVAILABLE_CODE = "MALWARE_SCAN_UNAVAILABLE";

export function createProblemDetails(params: {
  status: number;
  title: string;
  detail?: string | undefined;
  code?: string | undefined;
  traceId?: string | undefined;
  instance?: string | undefined;
  errors?: Array<{ field: string; message: string }> | undefined;
}): ProblemDetails {
  return {
    type: "about:blank",
    status: params.status,
    title: params.title,
    ...(params.detail ? { detail: params.detail } : {}),
    ...(params.code ? { code: params.code } : {}),
    ...(params.traceId ? { traceId: params.traceId } : {}),
    ...(params.instance ? { instance: params.instance } : {}),
    ...(params.errors ? { errors: params.errors } : {}),
  };
}
