import nodemailer, { type Transporter } from "nodemailer";
import {
  smtpTransportOptions,
  type SmtpTlsMode,
} from "@librehr/db/outbound/smtp";
import type { MailPort, MailMessage } from "../ports/mail.js";

export interface SmtpConfig {
  host: string;
  port: number;
  /** SMTP_TLS; the worker's transport uses the same options. */
  tls: SmtpTlsMode;
  user?: string | undefined;
  pass?: string | undefined;
  from: string;
}

export class SmtpMailAdapter implements MailPort {
  private transporter: Transporter;
  private from: string;

  constructor(config: SmtpConfig) {
    this.from = config.from;
    this.transporter = nodemailer.createTransport(smtpTransportOptions(config));
  }

  async sendMail(message: MailMessage): Promise<void> {
    await this.transporter.sendMail({
      from: this.from,
      to: message.to,
      subject: message.subject,
      html: message.html,
      ...(message.text ? { text: message.text } : {}),
    });
  }
}
