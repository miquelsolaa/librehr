# Screenshots

![Home screen](images/screens/home.png)

These screenshots show a captured version of the application signed in as the administrator of the **fictional organization** created by the development seed (`pnpm db:seed`). No real person's data appears. They are illustrations of the interface, not evidence that all workflows or integrations are complete. The reports screenshot is historical and may not show the current reports screen. See the [functionality inventory](functionality.md) for limitations and planned screens.

Some captured time and reports screens contain existing compliance and official-export wording that has not been verified; it should not be read as a compliance claim.

To regenerate the gallery, start a local development stack with seeded data (`pnpm infra:up && pnpm db:migrate && pnpm db:seed && pnpm dev`), then run `node scripts/capture-readme.cjs` from the repository root. The script signs in with the development credentials, refuses any address that is not local, and accepts `SCREENSHOT_BASE_URL` for another local port.

<details>
<summary>Getting started</summary>

**Sign in**

[![Sign in screen](images/screens/sign-in.png)](images/screens/sign-in.png)

</details>

<details>
<summary>Home, people and organization</summary>

**Home**

[![Home screen](images/screens/home.png)](images/screens/home.png)

**People directory**

[![People directory screen](images/screens/people.png)](images/screens/people.png)

**Employee profile**

[![Employee profile screen](images/screens/profile.png)](images/screens/profile.png)

**Organization chart**

[![Organization chart screen](images/screens/org-chart.png)](images/screens/org-chart.png)

</details>

<details>
<summary>Time off and working time</summary>

**Time off**

[![Time off screen](images/screens/time-off.png)](images/screens/time-off.png)

**Request time off**

[![Request time off screen](images/screens/leave-request.png)](images/screens/leave-request.png)

**Team absence calendar**

[![Team absence calendar screen](images/screens/calendar.png)](images/screens/calendar.png)

**Time tracking**

[![Time tracking screen](images/screens/time.png)](images/screens/time.png)

**Time corrections**

[![Time corrections screen](images/screens/time-corrections.png)](images/screens/time-corrections.png)

**Time export**

[![Time export screen](images/screens/time-export.png)](images/screens/time-export.png)

**Shift roster**

[![Shift roster screen](images/screens/shifts.png)](images/screens/shifts.png)

**Kiosk**

[![Kiosk screen](images/screens/kiosk.png)](images/screens/kiosk.png)

</details>

<details>
<summary>Documents, onboarding and reports</summary>

**Documents**

[![Documents screen](images/screens/documents.png)](images/screens/documents.png)

**Onboarding**

[![Onboarding screen](images/screens/onboarding.png)](images/screens/onboarding.png)

**Reports (historical capture)**

[![Reports screen (historical capture)](images/screens/reports.png)](images/screens/reports.png)

</details>

<details>
<summary>Administration</summary>

**Settings**

[![Settings screen](images/screens/settings.png)](images/screens/settings.png)

**Departments and coverage**

[![Departments and coverage screen](images/screens/settings-departments.png)](images/screens/settings-departments.png)

**Legal entities and locations**

[![Legal entities and locations screen](images/screens/settings-locations.png)](images/screens/settings-locations.png)

**Schedules**

[![Schedules screen](images/screens/settings-time.png)](images/screens/settings-time.png)

**Custom fields**

[![Custom fields screen](images/screens/settings-custom-fields.png)](images/screens/settings-custom-fields.png)

**Security**

[![Security screen](images/screens/settings-security.png)](images/screens/settings-security.png)

**Single sign-on**

[![Single sign-on screen](images/screens/settings-sso.png)](images/screens/settings-sso.png)

**API tokens**

[![API tokens screen](images/screens/settings-tokens.png)](images/screens/settings-tokens.png)

**Webhooks**

[![Webhooks screen](images/screens/settings-webhooks.png)](images/screens/settings-webhooks.png)

**Auditor access**

[![Auditor access screen](images/screens/settings-auditors.png)](images/screens/settings-auditors.png)

</details>

<details>
<summary>Dialogs and panels</summary>

**Invite a person (dialog)**

[![Invite a person (dialog) screen](images/screens/dialog-invite.png)](images/screens/dialog-invite.png)

**Add a department (dialog)**

[![Add a department (dialog) screen](images/screens/dialog-department.png)](images/screens/dialog-department.png)

**Add a work center (dialog)**

[![Add a work center (dialog) screen](images/screens/dialog-location.png)](images/screens/dialog-location.png)

**Holiday calendar (side panel)**

[![Holiday calendar (side panel) screen](images/screens/panel-holidays.png)](images/screens/panel-holidays.png)

</details>

<details>
<summary>Dark theme</summary>

**Sign in**

[![Sign in screen](images/screens/sign-in-dark.png)](images/screens/sign-in-dark.png)

**Home**

[![Home screen](images/screens/home-dark.png)](images/screens/home-dark.png)

**People directory**

[![People directory screen](images/screens/people-dark.png)](images/screens/people-dark.png)

**Time off**

[![Time off screen](images/screens/time-off-dark.png)](images/screens/time-off-dark.png)

**Time tracking**

[![Time tracking screen](images/screens/time-dark.png)](images/screens/time-dark.png)

**Invite a person**

[![Invite a person screen](images/screens/dialog-invite-dark.png)](images/screens/dialog-invite-dark.png)

</details>

<details>
<summary>On a phone</summary>

**Home**

[![Home screen](images/screens/home-phone.png)](images/screens/home-phone.png)

**Time off**

[![Time off screen](images/screens/time-off-phone.png)](images/screens/time-off-phone.png)

**Time tracking**

[![Time tracking screen](images/screens/time-phone.png)](images/screens/time-phone.png)

**Invite a person (docked dialog)**

[![Invite a person (docked dialog) screen](images/screens/dialog-invite-phone.png)](images/screens/dialog-invite-phone.png)

**Holiday calendar (full screen)**

[![Holiday calendar (full screen) screen](images/screens/panel-holidays-phone.png)](images/screens/panel-holidays-phone.png)

</details>
