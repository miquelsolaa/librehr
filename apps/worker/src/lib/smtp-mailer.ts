import nodemailer from "nodemailer";
import { smtpTransportOptions } from "@librehr/db/outbound/smtp";
import type { SmtpConfig } from "../env.js";
import type { MailMessage, MailSender } from "../queues/email.send.js";

/**
 * nodemailer-backed transport, built from the same options as the API's
 * (apps/api/src/adapters/mail-smtp.ts): SMTP_TLS, TLS 1.2+ and short
 * connection, greeting and socket timeouts.
 */
export function createSmtpMailer(config: SmtpConfig): MailSender {
  const transporter = nodemailer.createTransport(smtpTransportOptions(config));
  return {
    async sendMail(message: MailMessage): Promise<void> {
      await transporter.sendMail({
        from: config.from,
        to: message.to,
        subject: message.subject,
        html: message.html,
        ...(message.text ? { text: message.text } : {}),
      });
    },
  };
}
