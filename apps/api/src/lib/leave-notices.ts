/**
 * NOT-001: email copy for leave requests and leave decisions. Copy lives here,
 * not in `@librehr/i18n`, for the same reason as `personal-notices.ts`: the API
 * may not import the i18n package. Every key exists in ca, es and en.
 *
 * Privacy: the leave reason, the decision comment and the leave type never
 * appear in these messages. They name the requester and the dates only.
 */
import {
  buildEmail,
  pageUrl,
  type NoticeEmail,
  type NoticeLocale,
} from "./personal-notices.js";

export type LeaveDecision = "approve" | "reject";

const requested: Record<
  NoticeLocale,
  {
    subject: string;
    intro: (name: string, range: string) => string;
    action: string;
    outro: string;
  }
> = {
  ca: {
    subject: "Nova sol·licitud de permís a LibreHR",
    intro: (name, range) => `${name} ha sol·licitat un permís del ${range}.`,
    action: "Revisa la sol·licitud",
    outro:
      "Els motius de la sol·licitud només es mostren a LibreHR, no en aquest correu.",
  },
  es: {
    subject: "Nueva solicitud de permiso en LibreHR",
    intro: (name, range) => `${name} ha solicitado un permiso del ${range}.`,
    action: "Revisar la solicitud",
    outro:
      "Los motivos de la solicitud solo se muestran en LibreHR, no en este correo.",
  },
  en: {
    subject: "New leave request in LibreHR",
    intro: (name, range) => `${name} requested leave from ${range}.`,
    action: "Review the request",
    outro:
      "The reason for the request is shown only in LibreHR, not in this email.",
  },
};

const decided: Record<
  NoticeLocale,
  {
    subject: Record<LeaveDecision, string>;
    intro: Record<LeaveDecision, (range: string) => string>;
    action: string;
    outro: string;
  }
> = {
  ca: {
    subject: {
      approve: "La teva sol·licitud de permís ha estat aprovada",
      reject: "La teva sol·licitud de permís ha estat rebutjada",
    },
    intro: {
      approve: (range) =>
        `La teva sol·licitud de permís del ${range} ha estat aprovada.`,
      reject: (range) =>
        `La teva sol·licitud de permís del ${range} ha estat rebutjada.`,
    },
    action: "Veure les meves sol·licituds",
    outro:
      "El comentari de la decisió només es mostra a LibreHR, no en aquest correu.",
  },
  es: {
    subject: {
      approve: "Tu solicitud de permiso ha sido aprobada",
      reject: "Tu solicitud de permiso ha sido rechazada",
    },
    intro: {
      approve: (range) =>
        `Tu solicitud de permiso del ${range} ha sido aprobada.`,
      reject: (range) =>
        `Tu solicitud de permiso del ${range} ha sido rechazada.`,
    },
    action: "Ver mis solicitudes",
    outro:
      "El comentario de la decisión solo se muestra en LibreHR, no en este correo.",
  },
  en: {
    subject: {
      approve: "Your leave request was approved",
      reject: "Your leave request was rejected",
    },
    intro: {
      approve: (range) => `Your leave request for ${range} was approved.`,
      reject: (range) => `Your leave request for ${range} was rejected.`,
    },
    action: "View my requests",
    outro: "The decision comment is shown only in LibreHR, not in this email.",
  },
};

/** "2026-03-02 a 2026-03-06": the calendar range as the locale writes it. */
export function leaveRange(startDate: string, endDate: string): string {
  return startDate === endDate ? startDate : `${startDate} - ${endDate}`;
}

/** Sent to each person who can decide the request (`/v1/approvals/pending`). */
export function leaveRequestedEmail(
  appUrl: string,
  locale: NoticeLocale,
  name: string,
  range: string,
): NoticeEmail {
  const t = requested[locale];
  return buildEmail(
    t.intro(name, range),
    t.action,
    t.outro,
    t.subject,
    pageUrl(appUrl, locale, "/approvals"),
  );
}

/** Sent to the requester when their request is approved or rejected. */
export function leaveDecidedEmail(
  appUrl: string,
  locale: NoticeLocale,
  decision: LeaveDecision,
  range: string,
): NoticeEmail {
  const t = decided[locale];
  return buildEmail(
    t.intro[decision](range),
    t.action,
    t.outro,
    t.subject[decision],
    pageUrl(appUrl, locale, "/time-off"),
  );
}
