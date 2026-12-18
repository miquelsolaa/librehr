import { describe, expect, it, vi } from "vitest";
import { handleNoticeEmailDispatch } from "../src/queues/notice-email.dispatch.js";

describe("notice email dispatch job boundary", () => {
  it("runs an empty payload and rejects unexpected payload data before dispatch", async () => {
    const dispatch = vi.fn(async () => undefined);
    await handleNoticeEmailDispatch({ data: {} }, dispatch);
    expect(dispatch).toHaveBeenCalledOnce();
    await expect(
      handleNoticeEmailDispatch(
        { data: { recipient: "private@example.invalid" } },
        dispatch,
      ),
    ).rejects.toThrow();
    expect(dispatch).toHaveBeenCalledOnce();
  });
});

describe("smtpErrorFields", () => {
  it("keeps the error class and codes and drops the server text", async () => {
    const { smtpErrorFields } = await import("../src/lib/smtp-error.js");
    const err = Object.assign(new Error("535 auth failed for a@b.example"), {
      code: "EAUTH",
      responseCode: 535,
      response: "535 5.7.8 a@b.example rejected",
    });
    expect(smtpErrorFields(err)).toEqual({
      errorName: "Error",
      errorCode: "EAUTH",
      responseCode: 535,
    });
    expect(
      smtpErrorFields(
        Object.assign(new Error("x"), { code: "a@b.example", responseCode: 1 }),
      ),
    ).toEqual({ errorName: "Error" });
    expect(smtpErrorFields("boom")).toEqual({ errorName: "UnknownError" });
  });
});

describe("notice payload schema", () => {
  it("accepts every core template and rejects an unknown one", async () => {
    const { NoticePayloadSchema } =
      await import("../src/lib/notice-payload.js");
    const base = { appUrl: "https://example.invalid", locale: "en" };
    for (const payload of [
      {
        ...base,
        template: "correction",
        employeeName: "A",
        date: "2026-01-01",
      },
      { ...base, template: "document" },
      { ...base, template: "leave-requested", employeeName: "A", range: "r" },
      { ...base, template: "leave-decided", decision: "approve", range: "r" },
    ]) {
      expect(NoticePayloadSchema.safeParse(payload).success).toBe(true);
    }
    expect(
      NoticePayloadSchema.safeParse({ ...base, template: "unknown" }).success,
    ).toBe(false);
  });
});
