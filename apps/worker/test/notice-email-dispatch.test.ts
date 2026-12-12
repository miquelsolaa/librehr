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
