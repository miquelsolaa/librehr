import { cookies, headers } from "next/headers";
import {
  ListEmployeesResponseSchema,
  MeResponseSchema,
} from "@librehr/contracts";
import { z } from "zod";
import { PAGE_SIZE, type InitialDirectory } from "./directory-data";
import { PeopleDirectory } from "./people-directory";
import { forwardedClientAddress, webTrustProxy } from "@/lib/forwarded-client";

export const dynamic = "force-dynamic";

// The destination is an operator-controlled origin on the web server's
// private network. Request headers and public browser URLs cannot change it.
const InternalOrigin = z
  .url({ protocol: /^https?$/ })
  .transform((value) => new URL(value))
  .refine(
    ({ username, password, pathname, search, hash }) =>
      !username && !password && pathname === "/" && !search && !hash,
  );

async function loadInitialDirectory(): Promise<InitialDirectory> {
  const configuredOrigin = process.env["INTERNAL_API_URL"];
  if (!configuredOrigin) return "browser";
  const origin = InternalOrigin.safeParse(configuredOrigin);
  if (!origin.success) return "unavailable";

  const session = (await cookies()).get("librehr_session")?.value;
  if (!session) return "signedOut";

  // The API rate-limits anonymous and bad-credential traffic per address.
  // Without the browser's address every render would count against the web
  // server's own, so junk cookies from one client could lock everyone out.
  const client = forwardedClientAddress(
    (await headers()).get("x-forwarded-for"),
    webTrustProxy(process.env["TRUST_PROXY"]),
  );
  const options = {
    cache: "no-store",
    redirect: "error",
    headers: {
      Cookie: `librehr_session=${encodeURIComponent(session)}`,
      ...(client ? { "X-Forwarded-For": client } : {}),
    },
    signal: AbortSignal.timeout(5_000),
  } satisfies RequestInit;
  try {
    const [directory, profile] = await Promise.all([
      fetch(
        new URL(`/v1/employees?page=1&pageSize=${PAGE_SIZE}`, origin.data),
        options,
      ).catch(() => null),
      fetch(new URL("/v1/me", origin.data), options),
    ]);
    if (directory?.status === 401 || profile.status === 401) return "signedOut";
    // Rate limited, failing or slow: the browser loads the directory on its
    // own connection instead of showing an error.
    if (!profile.ok) return "browser";

    const { user } = MeResponseSchema.parse(await profile.json());
    const page = directory?.ok
      ? (ListEmployeesResponseSchema.safeParse(
          await directory.json().catch(() => null),
        ).data ?? null)
      : null;
    return {
      viewer: { id: user.id, organizationId: user.organizationId },
      page,
    };
  } catch {
    return "browser";
  }
}

export default async function PeoplePage() {
  const initial = await loadInitialDirectory();
  // A new server-verified account must never inherit the old page state.
  const key =
    typeof initial === "object"
      ? `${initial.viewer.organizationId}:${initial.viewer.id}`
      : initial;
  return <PeopleDirectory key={key} initial={initial} />;
}
