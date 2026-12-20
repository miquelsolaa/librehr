import {
  pgTable,
  text,
  timestamp,
  uuid,
  index,
  unique,
} from "drizzle-orm/pg-core";
import { organizationIdCol, primaryId } from "./common.js";
import { users } from "./identity.js";
import { organizations } from "./platform.js";

// AUTH-001: single-use password reset links (0040). Global, like users.
export const passwordResetTokens = pgTable(
  "password_reset_tokens",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // SHA-256 hex of the emailed token (hashBearerToken); never the raw token.
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("password_reset_tokens_user_idx").on(table.userId, table.createdAt),
    index("password_reset_tokens_created_idx").on(table.createdAt),
  ],
);

// AUTH-001: single-use email verification links (0043). Global, like users.
export const emailVerificationTokens = pgTable(
  "email_verification_tokens",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // The address the link was sent to; it verifies only while users.email matches.
    email: text("email").notNull(),
    // SHA-256 hex of the emailed token (hashBearerToken); never the raw token.
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("email_verification_tokens_user_idx").on(
      table.userId,
      table.createdAt,
    ),
    index("email_verification_tokens_created_idx").on(table.createdAt),
  ],
);

// AUTH-001 (#185): global account changes, accessible through guarded functions.
export const loginEmailChangeTokens = pgTable(
  "login_email_change_tokens",
  {
    id: primaryId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    newEmail: text("new_email").notNull(),
    credentialFingerprint: text("credential_fingerprint").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("login_email_change_tokens_user_idx").on(
      table.userId,
      table.createdAt,
    ),
    index("login_email_change_tokens_expiry_idx").on(table.expiresAt),
  ],
);

// LEA-009: one revocable calendar subscription token per user and
// organization (0082). Tenant table; looked up by hash before any tenant
// context through librehr_auth_calendar_feed_token.
export const calendarFeedTokens = pgTable(
  "calendar_feed_tokens",
  {
    id: primaryId(),
    organizationId: organizationIdCol().references(() => organizations.id, {
      onDelete: "cascade",
    }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // SHA-256 hex of the token (hashBearerToken); never the raw token.
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    unique("calendar_feed_tokens_org_user").on(
      table.organizationId,
      table.userId,
    ),
    index("calendar_feed_tokens_user_idx").on(table.userId),
  ],
);
