import { expect, type APIRequestContext } from "@playwright/test";

/**
 * Reads mail from the local Mailpit container (`pnpm infra:up`) through its
 * HTTP API. Mailpit runs on the developer's machine or the CI runner; this is
 * not an outbound service.
 */
export interface MailpitMessage {
  id: string;
  subject: string;
  text: string;
}

interface SearchResponse {
  messages: { ID: string; Subject: string }[];
}

interface MessageResponse {
  ID: string;
  Subject: string;
  Text: string;
}

/**
 * Waits for the newest message sent to `address` and returns it. Use a
 * recipient unique to the run: Mailpit keeps messages from earlier runs.
 */
export async function waitForMessageTo(
  request: APIRequestContext,
  mailpitUrl: string,
  address: string,
): Promise<MailpitMessage> {
  const query = encodeURIComponent(`to:"${address}"`);
  let id = "";
  await expect
    .poll(
      async () => {
        const res = await request.get(
          `${mailpitUrl}/api/v1/search?query=${query}`,
        );
        if (!res.ok()) return "";
        const body = (await res.json()) as SearchResponse;
        id = body.messages[0]?.ID ?? "";
        return id;
      },
      { message: `an email to ${address} in Mailpit`, timeout: 15_000 },
    )
    .not.toBe("");
  const res = await request.get(`${mailpitUrl}/api/v1/message/${id}`);
  expect(res.ok()).toBe(true);
  const message = (await res.json()) as MessageResponse;
  return { id: message.ID, subject: message.Subject, text: message.Text };
}
