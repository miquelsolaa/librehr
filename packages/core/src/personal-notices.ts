/**
 * NOT-001: in-app notice text and email messages for time correction requests
 * and documents uploaded for one employee.
 *
 * Copy lives here, not in `@librehr/i18n`, because the API may not import
 * i18n or emails (dependency rule: api -> core, db, contracts, time-export).
 * Same approach as `invitation-email.ts`. Every key exists in ca, es and en.
 *
 * Privacy: the correction reason and the document title or category never
 * appear in these messages. The correction email names the requester and the
 * date only; the document email says nothing about the file.
 */

export type NoticeLocale = "ca" | "es" | "en";

interface CorrectionCopy {
  title: string;
  body: (name: string, date: string) => string;
  subject: string;
  intro: (name: string, date: string) => string;
  action: string;
  outro: string;
}

interface DocumentCopy {
  title: string;
  body: string;
  subject: string;
  intro: string;
  action: string;
  outro: string;
}

const correction: Record<NoticeLocale, CorrectionCopy> = {
  ca: {
    title: "Sol·licitud de correcció horària",
    body: (name, date) =>
      `${name} ha sol·licitat una correcció del seu registre horari del ${date}. Revisa-la a Aprovacions.`,
    subject: "Nova sol·licitud de correcció horària a LibreHR",
    intro: (name, date) =>
      `${name} ha sol·licitat una correcció del seu registre horari del ${date}.`,
    action: "Revisa la sol·licitud",
    outro:
      "Els motius de la sol·licitud només es mostren a LibreHR, no en aquest correu.",
  },
  es: {
    title: "Solicitud de corrección horaria",
    body: (name, date) =>
      `${name} ha solicitado una corrección de su registro horario del ${date}. Revísala en Aprobaciones.`,
    subject: "Nueva solicitud de corrección horaria en LibreHR",
    intro: (name, date) =>
      `${name} ha solicitado una corrección de su registro horario del ${date}.`,
    action: "Revisar la solicitud",
    outro:
      "Los motivos de la solicitud solo se muestran en LibreHR, no en este correo.",
  },
  en: {
    title: "Time correction request",
    body: (name, date) =>
      `${name} requested a time correction for ${date}. Review it in Approvals.`,
    subject: "New time correction request on LibreHR",
    intro: (name, date) => `${name} requested a time correction for ${date}.`,
    action: "Review the request",
    outro:
      "The reasons for the request are only shown in LibreHR, not in this email.",
  },
};

const document: Record<NoticeLocale, DocumentCopy> = {
  ca: {
    title: "Document nou disponible",
    body: "Tens un document nou a LibreHR.",
    subject: "Tens un document nou a LibreHR",
    intro: "Hi ha un document nou disponible per a tu a LibreHR.",
    action: "Veure documents",
    outro: "El contingut del document no s'envia per correu.",
  },
  es: {
    title: "Documento nuevo disponible",
    body: "Tienes un documento nuevo en LibreHR.",
    subject: "Tienes un documento nuevo en LibreHR",
    intro: "Hay un documento nuevo disponible para ti en LibreHR.",
    action: "Ver documentos",
    outro: "El contenido del documento no se envía por correo.",
  },
  en: {
    title: "New document available",
    body: "You have a new document in LibreHR.",
    subject: "You have a new document on LibreHR",
    intro: "A new document is available for you in LibreHR.",
    action: "View documents",
    outro: "The document content is not sent by email.",
  },
};

export function noticeLocale(
  orgLocale: string | null | undefined,
): NoticeLocale {
  return orgLocale === "es" || orgLocale === "en" ? orgLocale : "ca";
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export interface InAppNotice {
  title: string;
  body: string;
}

/** Stored in the approver's inbox. `name` is the requester's display name. */
export function correctionNotice(
  locale: NoticeLocale,
  name: string,
  date: string,
): InAppNotice {
  const t = correction[locale];
  return { title: t.title, body: t.body(name, date) };
}

export function documentNotice(locale: NoticeLocale): InAppNotice {
  const t = document[locale];
  return { title: t.title, body: t.body };
}

export interface NoticeEmail {
  subject: string;
  html: string;
  text: string;
}

export function buildEmail(
  intro: string,
  action: string,
  outro: string,
  subject: string,
  url: string,
): NoticeEmail {
  return {
    subject,
    html: `<p>${escapeHtml(intro)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(action)}</a></p><p>${escapeHtml(outro)}</p>`,
    text: `${intro}\n\n${action}: ${url}\n\n${outro}`,
  };
}

/** Absolute link into the locale's route, as the invitation email builds it. */
export function pageUrl(
  appUrl: string,
  locale: NoticeLocale,
  path: string,
): string {
  return `${appUrl.replace(/\/+$/, "")}/${locale}${path}`;
}

export function correctionEmail(
  appUrl: string,
  locale: NoticeLocale,
  name: string,
  date: string,
): NoticeEmail {
  const t = correction[locale];
  return buildEmail(
    t.intro(name, date),
    t.action,
    t.outro,
    t.subject,
    pageUrl(appUrl, locale, "/approvals"),
  );
}

export function documentEmail(
  appUrl: string,
  locale: NoticeLocale,
): NoticeEmail {
  const t = document[locale];
  return buildEmail(
    t.intro,
    t.action,
    t.outro,
    t.subject,
    pageUrl(appUrl, locale, "/documents"),
  );
}

/**
 * The calendar date of `instant` in the organization's zone (YYYY-MM-DD). An
 * unknown zone falls back to UTC rather than failing the request.
 */
export function localDate(
  instant: Date,
  timeZone: string | null | undefined,
): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timeZone ?? "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(instant);
  } catch {
    return instant.toISOString().slice(0, 10);
  }
}
