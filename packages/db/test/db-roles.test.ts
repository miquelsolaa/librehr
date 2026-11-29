import { describe, expect, it } from "vitest";
import { connectsAsNonRuntimeUser, databaseUser } from "../src/db-roles.js";

describe("db-roles", () => {
  it("reads the URL-decoded user name of postgres URLs only", () => {
    expect(databaseUser("postgres://librehr_worker:x@db/librehr")).toBe(
      "librehr_worker",
    );
    expect(databaseUser("postgresql://a%40b:x@db/librehr")).toBe("a@b");
    expect(databaseUser("mysql://root@db/x")).toBeNull();
    expect(databaseUser("not a url")).toBeNull();
  });

  it("flags the owner and the bootstrap superuser", () => {
    expect(connectsAsNonRuntimeUser("postgres://librehr_owner:x@db/l")).toBe(
      true,
    );
    expect(connectsAsNonRuntimeUser("postgres://postgres:x@db/l")).toBe(true);
    expect(connectsAsNonRuntimeUser("postgres://librehr_worker:x@db/l")).toBe(
      false,
    );
  });

  it("flags the users of privileged URLs and POSTGRES_USER", () => {
    const options = {
      privilegedUrls: ["postgres://acme_owner:y@db/l", undefined],
      postgresUser: "acme_root",
    };
    expect(
      connectsAsNonRuntimeUser("postgres://acme_owner:x@db/l", options),
    ).toBe(true);
    expect(
      connectsAsNonRuntimeUser("postgres://acme_root:x@db/l", options),
    ).toBe(true);
    expect(
      connectsAsNonRuntimeUser("postgres://acme_worker:x@db/l", options),
    ).toBe(false);
  });

  it("does not flag an unparseable URL (the caller reports it separately)", () => {
    expect(connectsAsNonRuntimeUser("postgres://owner:a/b@db/l")).toBe(false);
  });
});
