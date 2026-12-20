import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mockRoute, seedProfile } from "./support/mock-api";

// AUTH-003: while the organization requires 2FA and the account has none,
// the API answers TWO_FACTOR_ENROLMENT_REQUIRED everywhere but enrolment and
// sign-out. The shell follows: it sends the person to the security page,
// explains why, and opens the rest once 2FA is on.

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const ORG_ID = "00000000-0000-4000-8000-000000000001";
const USER_ID = "00000000-0000-4000-8000-000000000004";
const VALID_CODE = "123456";
const NOTICE = "Set up two-factor authentication to continue";
// The sidebar on desktop, the bottom bar on a phone.
const TIME_OFF_LINK = 'a[href="/en/time-off"]:visible';

interface State {
  /** What GET /v1/me reports until 2FA is on. */
  meSaysRequired: boolean;
  enrolled: boolean;
  enableAttempts: string[];
}

const refusal = {
  status: 403,
  contentType: "application/problem+json",
  json: {
    type: "about:blank",
    title: "Forbidden",
    status: 403,
    code: "TWO_FACTOR_ENROLMENT_REQUIRED",
  },
};

/** The API of an organization that requires 2FA, for an account without it. */
async function mockEnforcingApi(
  page: Page,
  options: { role?: string; meSaysRequired?: boolean | "afterFirst" } = {},
): Promise<State> {
  const role = options.role ?? "employee";
  let meAnswers = 0;
  const firstOff = options.meSaysRequired === "afterFirst" ? 1 : 0;
  // With "afterFirst", refusals wait until the stale first answer is in, as
  // when the setting changes while the app is open.
  let firstMeServed = () => {};
  const firstMe = new Promise<void>((resolve) => {
    firstMeServed = resolve;
  });
  const state: State = {
    meSaysRequired: options.meSaysRequired !== false,
    enrolled: false,
    enableAttempts: [],
  };
  await mockRoute(page, "**/v1/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/v1/me") {
      await route.fulfill({
        json: {
          user: {
            id: USER_ID,
            email: "sample@example.invalid",
            name: "Sample Person",
            role,
            organizationId: ORG_ID,
            twoFactorEnabled: state.enrolled,
          },
          organization: {
            id: ORG_ID,
            name: "Example Org",
            slug: "example-org",
            defaultLocale: "en",
            timezone: "Europe/Madrid",
            requireTwoFactor: true,
          },
          permissions: [],
          emailVerified: true,
          twoFactorEnrolmentRequired:
            !state.enrolled && state.meSaysRequired && meAnswers++ >= firstOff,
        },
      });
      firstMeServed();
      return;
    }
    if (pathname === "/v1/auth/2fa/setup") {
      return route.fulfill({
        json: {
          secret: "JBSWY3DPEHPK3PXP",
          qrUri: "otpauth://totp/LibreHR:sample?secret=JBSWY3DPEHPK3PXP",
          recoveryCodes: ["aaaa-bbbb", "cccc-dddd"],
        },
      });
    }
    if (pathname === "/v1/auth/2fa/enable") {
      const code = String(request.postDataJSON()?.code ?? "");
      state.enableAttempts.push(code);
      if (code !== VALID_CODE) {
        return route.fulfill({
          status: 400,
          contentType: "application/problem+json",
          json: {
            type: "about:blank",
            title: "Invalid Code",
            status: 400,
            code: "INVALID_TOTP_CODE",
          },
        });
      }
      state.enrolled = true;
      return route.fulfill({ json: { success: true, revokedTokens: 0 } });
    }
    if (pathname === "/v1/auth/sessions") {
      return route.fulfill({ json: { items: [] } });
    }
    if (!state.enrolled) {
      if (firstOff) await firstMe;
      return route.fulfill(refusal);
    }
    if (pathname === "/v1/notifications") {
      return route.fulfill({ json: { items: [], unreadCount: 0 } });
    }
    return route.fulfill({
      status: 404,
      json: { type: "about:blank", title: "Not Found", status: 404 },
    });
  });
  return state;
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  // Next.js streams page metadata after the shell, so under load the <title>
  // can arrive after the redirect settles; scan once it is there.
  await expect(page).toHaveTitle(/\S/);
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations).toEqual([]);
}

/** Opens the setup dialog and submits `code`. */
async function submitSetupCode(page: Page, code: string): Promise<void> {
  await page.getByRole("button", { name: "Enable Two-Factor" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Enter the 6-Digit Code to Verify").fill(code);
  await dialog.getByRole("button", { name: "Verify & Activate" }).click();
}

test.describe("organization 2FA enforcement (AUTH-003)", () => {
  test("sends a member without 2FA to enrolment, then opens the app", async ({
    page,
  }) => {
    await seedProfile(page, { userId: USER_ID, organizationId: ORG_ID });
    const state = await mockEnforcingApi(page);

    await page.goto("/en/home");
    await expect(page).toHaveURL(/\/en\/settings\/security$/);
    await expect(page.getByRole("heading", { name: NOTICE })).toBeVisible();
    await expect(
      page.getByText(
        "Example Org requires two-factor authentication for every member.",
        { exact: false },
      ),
    ).toBeVisible();
    // Nothing else is reachable: no navigation, only sign-out.
    await expect(page.locator('a[href="/en/time-off"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expectNoAxeViolations(page);

    await submitSetupCode(page, VALID_CODE);
    await expect(page.getByRole("heading", { name: NOTICE })).toHaveCount(0);
    await expect(page.locator(TIME_OFF_LINK).first()).toBeVisible();
    await expect(page.getByText("Enabled", { exact: true })).toBeVisible();
    expect(state.enableAttempts).toEqual([VALID_CODE]);
  });

  test("a wrong code keeps the person on enrolment", async ({ page }) => {
    await seedProfile(page, { userId: USER_ID, organizationId: ORG_ID });
    const state = await mockEnforcingApi(page);

    await page.goto("/en/settings/security");
    await submitSetupCode(page, "000000");
    // The dialog stays open and says why, inside the dialog, where focus
    // and screen readers are; the code field points at the error.
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("alert")).toHaveText(
      "The 6-digit code entered is not valid.",
    );
    const codeField = dialog.getByLabel("Enter the 6-Digit Code to Verify");
    await expect(codeField).toHaveAttribute("aria-invalid", "true");
    await expect(codeField).toHaveAccessibleDescription(/not valid/);
    await expectNoAxeViolations(page);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: NOTICE })).toBeVisible();
    await page.goto("/en/time-off");
    await expect(page).toHaveURL(/\/en\/settings\/security$/);
    expect(state.enableAttempts).toEqual(["000000"]);
  });

  test("a refusal from any screen leads to enrolment", async ({ page }) => {
    await seedProfile(page, { userId: USER_ID, organizationId: ORG_ID });
    // The first GET /v1/me predates the setting: only a refused call can
    // make the shell ask again and find out.
    await mockEnforcingApi(page, { meSaysRequired: "afterFirst" });
    await page.goto("/en/home");
    await expect(page).toHaveURL(/\/en\/settings\/security$/);
    await expect(page.getByRole("heading", { name: NOTICE })).toBeVisible();
  });

  test("an admin without 2FA cannot switch the requirement on", async ({
    page,
  }) => {
    await seedProfile(page, {
      userId: USER_ID,
      organizationId: ORG_ID,
      role: "admin",
    });
    const patches: unknown[] = [];
    await mockRoute(page, "**/v1/**", async (route) => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      if (pathname === "/v1/me") {
        return route.fulfill({
          json: {
            user: {
              id: USER_ID,
              email: "sample@example.invalid",
              name: "Sample Admin",
              role: "admin",
              organizationId: ORG_ID,
              twoFactorEnabled: false,
            },
            organization: {
              id: ORG_ID,
              name: "Example Org",
              slug: "example-org",
              defaultLocale: "en",
              timezone: "Europe/Madrid",
              requireTwoFactor: false,
            },
            permissions: [],
            emailVerified: true,
            twoFactorEnrolmentRequired: false,
          },
        });
      }
      if (
        pathname === "/v1/settings/security" &&
        request.method() === "PATCH"
      ) {
        patches.push(request.postDataJSON());
        return route.fulfill({
          status: 409,
          contentType: "application/problem+json",
          json: {
            type: "about:blank",
            title: "Conflict",
            status: 409,
            code: "TWO_FACTOR_REQUIRED_TO_ENFORCE",
          },
        });
      }
      if (pathname === "/v1/settings/security") {
        return route.fulfill({
          json: {
            requireTwoFactor: false,
            auditorAccessMaxDays: 90,
            secondaryLeadVisibility: "calendar",
          },
        });
      }
      if (pathname === "/v1/auth/sessions") {
        return route.fulfill({ json: { items: [] } });
      }
      return route.fulfill({
        status: 404,
        json: { type: "about:blank", title: "Not Found", status: 404 },
      });
    });

    await page.goto("/en/settings/security");
    const toggle = page.getByRole("checkbox", {
      name: "Require 2FA for all members",
    });
    await expect(toggle).toBeEnabled();
    await toggle.click();
    await expect(
      page.getByRole("alert").filter({
        hasText:
          "Set up two-factor authentication on your own account before requiring it for everyone.",
      }),
    ).toBeVisible();
    await expect(toggle).not.toBeChecked();
    expect(patches).toEqual([{ requireTwoFactor: true }]);
  });
});
