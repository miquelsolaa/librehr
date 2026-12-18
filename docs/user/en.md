# LibreHR user guide

[Català](ca.md) · [Español](es.md)

Use the LibreHR address provided by your organization. The navigation shows the sections available to your role. On a phone, look under **More** for sections that do not fit in the navigation bar.

## Sign in

Open your invitation link to join the organization. Accepting it usually signs you in straight away (a kiosk device goes to the kiosk screen). Later, sign in with your login email and password, or use single sign-on if your organization provides it. Enter the code from your authenticator when prompted. If you have lost access, use the password-reset link on the sign-in page. If you lost your authenticator and recovery codes, ask an administrator to reset your two-factor authentication from your profile; you then sign in with your password and set it up again. To sign out of every other device, open **Settings > Security & 2FA** and choose **Sign out of other sessions**.

If your account can confirm its current password, open the **Account menu** and choose **Change login email**. Enter the new address and your current password. LibreHR sends the confirmation link to the new address and a notice to the old one. Use the link within one hour while signed in to the same account. If it opens in another browser, sign in with your current address and reopen the link. Once confirmed, sign in with your new address and create replacement personal access tokens if needed. Your HR contact address is maintained separately.

## Record your working time

1. Open **Time tracking** and select **Clock In** when you start work.
2. Select **Start Break** when you stop for a break and **End Break** when you resume work.
3. Select **Clock Out** when you finish. Check the displayed status after each action. If the screen reports an error, check the status before repeating the action.
4. Review the daily entries in your timesheet. Days with a missing clock-out are marked. To fix a punch, open the corrections page from **Time tracking**, choose the punch that is wrong under **Punch to correct** (or leave it on adding a missing punch), enter the proposed time and explain the change. The request awaits approval; once approved, the new time replaces the original in your totals and the original stays on record.

LibreHR only accepts a punch that fits your current status: you cannot clock in twice, or clock in while on a break. At a shared kiosk, use **End break** when you resume work; the confirmation screen shows what was recorded and your new status. If a punch is refused, the kiosk says why: a wrong ID or PIN, too many failed attempts (with how long to wait), no network connection, or a kiosk that is no longer signed in, which an administrator must sign in again.

If LibreHR is unavailable, you can reopen the installed app or revisit Home or Time in the same browser and record punches offline. Open LibreHR online first so the browser can prepare the offline screen and check your clock status. That status is available offline for 24 hours after the last successful online check. Saved punches stay on this device until you return to Time online with the same account.

## Request time off

Open **Time off**, review your remaining balance for the relevant leave type, and select **Request Time Off**. Choose the type and dates. Use a half day where the form offers it. Select **Submit Request** and check its status under **My Leave Requests**. Use the cancellation action on the request if your plans change.

The team calendar shows the absences you are allowed to see. Details depend on your relationship to the employee and your role.

## Review requests

If you manage or administer approvals, open **Approvals** for pending leave and time corrections you can decide. Open the request details before approving or rejecting it. Include a reason when rejecting a request. If another approver has already acted, refresh the inbox to see what remains.

## Find documents and tasks

Open **Documents** to see the files shared with you, including any payslips your organization has uploaded for you. Select **Download** to save the current file. Administrators can open **Version history** for a document to upload a replacement or download an earlier version. In **Onboarding**, if available, open your checklist to see due dates and update tasks you own. Use the bell to check notifications about requests, documents and tasks.

## Administer the organization

Use **People** for employee records and **Settings** for invitations, leave policies and other organization settings. Configure employment dates and schedules before relying on working-time totals. In **Reports**, choose dates for headcount or the HR summary. To export monthly working-time and absence figures, choose a month and download a CSV or XLSX. The [self-hosting guide](../guides/self-hosting.md), [schedule and coverage guide](../guides/schedules-and-coverage.md), and [working-time export guide](../guides/time-exports.md) cover operator configuration and exports.
