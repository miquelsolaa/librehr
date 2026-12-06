import type { LoginEmailChangeRequest } from "@librehr/contracts";
import { logger } from "../middleware/logger.js";
import type { MailMessage, MailPort } from "../ports/mail.js";

type Locale = NonNullable<LoginEmailChangeRequest["locale"]>;

const copy = {
  ca: {
    subject: "Confirma la teva nova adreça de LibreHR",
    intro: "Has demanat canviar l'adreça amb què inicies sessió a LibreHR.",
    action: "Confirma la nova adreça",
    outro:
      "L'enllaç caduca al cap d'una hora i només es pot fer servir una vegada. Obre'l amb la sessió del mateix compte iniciada.",
    noticeSubject: "S'ha demanat un canvi d'adreça a LibreHR",
    notice:
      "S'ha demanat canviar l'adreça amb què inicies sessió a LibreHR. El canvi quedarà pendent fins que es confirmi la nova adreça. Si no ho has demanat tu, posa't en contacte amb l'administració de la teva organització.",
  },
  es: {
    subject: "Confirma tu nueva dirección de LibreHR",
    intro:
      "Has solicitado cambiar la dirección con la que inicias sesión en LibreHR.",
    action: "Confirmar la nueva dirección",
    outro:
      "El enlace caduca en una hora y solo puede usarse una vez. Ábrelo con la sesión de la misma cuenta iniciada.",
    noticeSubject: "Se ha solicitado un cambio de dirección en LibreHR",
    notice:
      "Se ha solicitado cambiar la dirección con la que inicias sesión en LibreHR. El cambio quedará pendiente hasta que se confirme la nueva dirección. Si no lo has solicitado, contacta con la administración de tu organización.",
  },
  en: {
    subject: "Confirm your new LibreHR email address",
    intro:
      "You requested a change to the email address you use to sign in to LibreHR.",
    action: "Confirm new email address",
    outro:
      "The link expires in one hour and can be used once. Open it while signed in to the same account.",
    noticeSubject: "A LibreHR login email change was requested",
    notice:
      "A change to the email address you use to sign in to LibreHR was requested. Your sign-in address stays the same until the new address is confirmed. If you did not request this, contact your organization's administrator.",
  },
} satisfies Record<Locale, Record<string, string>>;

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function send(mailPort: MailPort, message: MailMessage): void {
  // Both attempts are independent. SMTP errors can contain the address.
  void mailPort
    .sendMail(message)
    .catch((error: unknown) =>
      logger.error(
        { errName: error instanceof Error ? error.name : "unknown" },
        "login email change mail failed",
      ),
    );
}

export function sendLoginEmailChangeMail(
  mailPort: MailPort,
  appUrl: string,
  locale: Locale,
  {
    newEmail,
    previousEmail,
    token,
  }: { newEmail: string; previousEmail: string; token: string },
): void {
  const t = copy[locale];
  const link = `${appUrl.replace(/\/+$/, "")}/${locale}/confirm-login-email#token=${encodeURIComponent(token)}`;
  send(mailPort, {
    to: newEmail,
    subject: t.subject,
    text: `${t.intro}\n\n${t.action}: ${link}\n\n${t.outro}`,
    html: `<p>${escapeHtml(t.intro)}</p><p><a href="${escapeHtml(link)}">${escapeHtml(t.action)}</a></p><p>${escapeHtml(t.outro)}</p>`,
  });
  send(mailPort, {
    to: previousEmail,
    subject: t.noticeSubject,
    text: t.notice,
    html: `<p>${escapeHtml(t.notice)}</p>`,
  });
}
