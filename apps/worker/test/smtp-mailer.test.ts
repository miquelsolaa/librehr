import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createSmtpMailer } from "../src/lib/smtp-mailer.js";
import type { SmtpConfig } from "../src/env.js";

/**
 * A relay that never offers STARTTLS, as seen through an on-path attacker
 * who strips the offer. Records every command it receives.
 */
async function strippedRelay(): Promise<{
  port: number;
  commands: string[];
  close: () => Promise<void>;
}> {
  const commands: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.write("220 relay.test ESMTP\r\n");
    let buffer = "";
    let inData = false;
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let nl: number;
      while ((nl = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            socket.write("250 queued\r\n");
          }
          continue;
        }
        commands.push(line.split(" ")[0]!.toUpperCase());
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === "EHLO")
          socket.write("250-relay.test\r\n250 AUTH PLAIN\r\n");
        else if (verb === "AUTH") socket.write("235 ok\r\n");
        else if (verb === "DATA") {
          inData = true;
          socket.write("354 go\r\n");
        } else if (verb === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    port,
    commands,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

const message = {
  to: "someone@example.invalid",
  subject: "s",
  html: "<p>h</p>",
};

describe("SMTP mailer TLS (audit finding 30)", () => {
  let relay: Awaited<ReturnType<typeof strippedRelay>> | undefined;
  afterEach(async () => {
    await relay?.close();
    relay = undefined;
  });

  const config = (port: number, tls: SmtpConfig["tls"]): SmtpConfig => ({
    host: "127.0.0.1",
    port,
    tls,
    user: "relay-user",
    pass: "relay-secret",
    from: "LibreHR <noreply@example.invalid>",
  });

  it("refuses to authenticate or send when STARTTLS is required but not offered", async () => {
    relay = await strippedRelay();
    const mailer = createSmtpMailer(config(relay.port, "starttls"));
    await expect(mailer.sendMail(message)).rejects.toThrow();
    expect(relay.commands).not.toContain("AUTH");
    expect(relay.commands).not.toContain("MAIL");
    expect(relay.commands).not.toContain("DATA");
  });

  it("still talks plaintext to a local relay when explicitly opted out", async () => {
    relay = await strippedRelay();
    const mailer = createSmtpMailer(config(relay.port, "none"));
    await mailer.sendMail(message);
    expect(relay.commands).toContain("AUTH");
    expect(relay.commands).toContain("DATA");
  });
});
