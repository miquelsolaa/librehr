# DESIGN.md - Design system and UX guidelines

Single source of truth for UI. Tokens live in `packages/ui/src/tokens.css`; components in `packages/ui`. Agents must use tokens and existing components, never raw hex values or ad-hoc styles.

> Originality: our UI is designed from our personas and flows (`PERSONA.md`, `PRD.md`). Do not model screens on screenshots of commercial HR products (`CLEANROOM.md`).

## 1. Design principles

1. **Calm and clear.** HR is stressful and personal. Quiet colors, generous whitespace, obvious next step.
2. **Status is always visible.** Every request, record, and task shows its state (pending, approved, rejected, overdue) with text + icon + color (never color alone).
3. **Explain numbers.** Any balance or total can be expanded to show how it was computed.
4. **Mobile-first for employees, desktop-first for admins.**
5. **Forgiving.** Confirm destructive actions, offer undo where possible, preserve form input on errors.
6. **Accessible by construction.** WCAG 2.2 AA is a baseline, not a polish step.
7. **Privacy-aware UI.** Sensitive values are masked by default with an explicit "reveal" action that is audited.

## 2. Foundations

### 2.1 Stack

Tailwind CSS (utility classes mapped to CSS variables), shadcn/ui primitives (Radix) copied into `packages/ui`, `lucide-react` icons, `next-themes` for light/dark, `next-intl` for i18n. Storybook documents every component with states and a11y checks.

### 2.2 Color tokens (semantic, HSL via CSS variables)

Define light and dark values. Never reference palette steps in feature code; use semantic tokens.

| Token                                             | Purpose                          | Light (calibrated) | Dark (calibrated)  | Contrast Ratio (AA/AAA) |
| ------------------------------------------------- | -------------------------------- | ------------------ | ------------------ | ----------------------- |
| `--background`                                    | App background (pine-tinted)     | 156 18% 97%        | 170 16% 7%         | Base canvas             |
| `--surface`                                       | Cards, panels                    | 150 20% 99%        | 170 13% 10%        | Subtle tier             |
| `--surface-raised`                                | Popovers, dialogs                | 0 0% 100%          | 170 12% 13%        | Raised tier             |
| `--foreground`                                    | Primary text                     | 170 28% 10%        | 150 14% 95%        | >= 14:1 (AAA)           |
| `--muted-foreground`                              | Secondary text                   | 168 8% 36%         | 160 8% 68%         | >= 4.5:1 (AA)           |
| `--border`                                        | Dividers                         | 160 12% 87%        | 170 10% 19%        | UI boundary             |
| `--primary`                                       | Brand/primary action (Pine/Sage) | 168 54% 22%        | 168 55% 55%        | 8.1:1 AAA / 9.7:1 AAA   |
| `--primary-foreground`                            | Text on primary                  | 0 0% 100%          | 168 45% 9%         | 8.1:1 AAA / 10.1:1 AAA  |
| `--accent`                                        | Subtle tint/highlights           | 168 36% 92%        | 168 30% 16%        | Soft backdrop tint      |
| `--brand-accent`                                  | Warm Terracotta Ochre            | 32 68% 51%         | 32 75% 58%         | Warm highlight          |
| `--success` / `--warning` / `--danger` / `--info` | Status                           | WCAG-checked pairs | WCAG-checked pairs | >= 4.5:1 (AA)           |
| `--focus-ring`                                    | Focus outline (3:1 vs adjacent)  | 168 54% 30%        | 168 55% 55%        | >= 3:1 accessible ring  |

Neutrals are tinted toward the pine anchor (hue ~160-170), never pure white or blue-grey. Feature code uses these semantic tokens only; raw Tailwind palette steps (`text-emerald-600`, `bg-indigo-50`) are rejected by `packages/config/test/tailwind-tokens.test.ts`. `--brand-accent` (ochre) is a highlight for one thing per view (for example the morning shift), never body text.

The light warning token is `32 92% 30%`; its pending status text is checked against its tinted surface in the leave cancellation accessibility test.

Leave-type colors come from a fixed, color-blind-safe categorical palette (8 hues) and are always paired with an icon/label.

### 2.3 Typography

- Two self-hosted variable fonts (OFL-1.1, via `@fontsource-variable/*`): **Inter** for text and UI (`font-sans`), **Bricolage Grotesque** for page titles and large figures only (`font-display`). **No Google Fonts or external CDNs.**
- Scale (rem): 12, 14 (base for dense UI), 16 (base for forms/mobile), 18, 20, 24, 30, 36. Line-height 1.5 body, 1.25 headings.
- Headings: every page title comes from `PageHeader` (display face, 24 px on mobile and 30 px from `sm`, semibold, no icons in the title). Section headings (`h2`) are 16 px semibold. Keep semantic order h1 → h2 → h3.
- No arbitrary font sizes (`text-[11px]`); use the scale above. Lint enforces this in `apps/web` and `packages/ui`.
- Numerals: use tabular figures for tables, balances, and timesheets (`font-variant-numeric: tabular-nums`).
- Never truncate meaningful text without a tooltip/expand affordance.

### 2.4 Spacing, radius, elevation, motion

- 4 px spacing grid (4, 8, 12, 16, 24, 32, 48, 64). Page max-width 1280 px; reading width 72ch.
- Radius: 6 (inputs), 10 (cards), 16 (dialogs), full (avatars/badges).
- Elevation: border-first; shadows only for popovers/dialogs.
- Motion: 120-200 ms ease-out for state changes; no parallax; honor `prefers-reduced-motion`.

### 2.5 Iconography and imagery

`lucide-react`, 16/20/24 px, stroke 1.75. Icons accompany, never replace, labels except in universally understood cases (close, search) with `aria-label`. Illustrations are our own, simple, and optional. Avatars show initials fallback.

## 3. Layout

- **App shell (desktop):** left sidebar (modules grouped as **Me**: Home, Time off, Time tracking, Documents; and **Organization**: everything organization-wide, starting with **Approvals** for anyone who decides leave or time corrections, with the pending count as a badge; group labels only appear when a role sees both), top bar (global search, notifications, user menu, org switcher), content area with page header (title, breadcrumbs, primary action right-aligned).
- **User menu:** the avatar button in the top bar, the same at every width. It holds who is signed in (name, translated role), language, theme and sign-out. Nothing else in the shell repeats these.
- **App shell (mobile):** top bar (organization brand, notifications, user menu) + bottom navigation (Home, Time off, Clock, Documents, and "More" only when a role has further destinations; "More" shows the pending approvals count when Approvals is inside it). Admin features are reachable but optimized for desktop.
- **Breakpoints:** 360, 640, 768, 1024, 1280. Test at 360 px.
- **Home dashboards:** Employee: today first. The page header greets the person and shows today's date; the clock widget (current state, since when, next action) is the main block, and the leave balance is a single figure with "Request time off" next to it. Later: upcoming leave, tasks. Manager: approval inbox, who's away today, team alerts. HR: tasks needing attention, upcoming joiners/leavers, compliance warnings.

### Wireframes (ASCII, illustrative)

Clock widget (employee home, mobile):

```
+--------------------------------+
| Good morning, Laia             |
| +----------------------------+ |
| |  Not clocked in            | |
| |  Today: 0h 00m             | |
| |  [   Clock in   ]          | |
| +----------------------------+ |
| Time off      18.5 days left   |
| Next: Fri 6 Nov (approved)     |
| Pending: 1 request             |
+--------------------------------+
```

Leave request (desktop dialog):

```
+------------------ Request time off -------------------+
| Type [Vacation v]     From [2026-12-21] To [2026-12-31]|
| [ ] Half day start    [ ] Half day end                 |
| Working days: 7   Balance after: 11.5   (explain)       |
| Team overlap: Pere (24-28 Dec)  ! coverage OK           |
| Note ____________________   Attachment [+]              |
|                                  [Cancel] [Submit]      |
+---------------------------------------------------------+
```

## 4. Components (in `packages/ui`)

Build on shadcn primitives; every component supports light/dark, RTL-safe logical properties, keyboard, and has Storybook stories.

- **Inputs:** Text, Textarea, Select, Combobox (async), DatePicker (locale-aware, keyboard typing supported), DateRangePicker (with half-day toggles), TimePicker, Switch, Checkbox, RadioGroup, FileDropzone, SecretField (masked + reveal).
- **Feedback:** Toast (non-critical), Alert (inline, persistent), Banner (org-level), Skeleton, Spinner, ProgressBar, EmptyState (left-aligned under the brand ring with no arc; never a dashed box with an icon in a circle), ErrorState.
- **Data display:** DataTable (server pagination/sort/filter, column visibility, density toggle, sticky header, bulk selection, row actions), StatStrip (a period's figures as one strip led by the figure that matters most; use it instead of a row of identical stat cards), Badge/StatusPill (`away` and `inactive` are neutral states: on leave is not a warning and a past employee is not an error), Avatar/AvatarGroup, Timeline, Calendar (month/week/timeline-by-person), OrgChart, DescriptionList, BalanceExplainer.
- **Navigation:** PageHeader (breadcrumb, title, description, actions; the actions drop under the title when both do not fit, and a page has at most one filled or outlined action, the rest are quiet links), Sidebar (groups), Topbar (brand slot), DropdownMenu, BottomNav, Tabs, Breadcrumbs, CommandPalette (Ctrl/Cmd+K).
- **Overlays:** Dialog, Sheet, Popover, Tooltip, ConfirmDialog (typed confirmation for destructive/irreversible). Choose the container by how much room the task needs. A decision or a short form (up to about five fields) is a `Dialog`: it floats in the centre on desktop and docks to the bottom edge on a phone, with full-width actions under the thumb. Long forms and reference content (a holiday calendar, a document template) use `size="panel"`: a panel from the right on desktop, so the page behind stays readable, and the whole screen on a phone. A flow with several steps or its own URL is a page, never an overlay. The veil is the pine `scrim` token with no blur; titles use the display face and sit to the left; the close button is a 44 px target.
- **Domain components:** DayRing (the brand mark as a 12-hour dial: an arc from when the current stretch began to now, over fainter arcs for the stretches already worked today; it shows what was recorded, never a target; decorative, the status sentence carries the state), ClockWidget, LeaveRequestForm, ApprovalCard, TimesheetGrid, CorrectionDialog, ChecklistRunner, DocumentList, AuditLogTable.

## 5. Patterns

### Forms

- Single column; labels above fields; helper text below; required fields marked with text "(required)" not just an asterisk.
- Validate on blur and on submit with Zod messages translated; show a summary at top on submit failure with links to fields; keep entered values.
- Disable submit only while submitting; show progress; prevent double-submit with idempotency keys.
- Autofill attributes set correctly (`autocomplete`).

### Tables

- Default density comfortable; offer compact. Right-align numbers; tabular figures.
- Always show total counts and active filters; filters are removable chips. Persist user's filters/columns per table.
- Row click opens detail; explicit action menu for operations. Bulk actions appear in a sticky bar.

### States

Every async view defines: loading (skeleton), empty (explain + primary action), error (what happened + retry + support hint), partial (stale data warning), offline (PWA banner).

### Destructive and sensitive actions

ConfirmDialog states consequence in plain language. Sensitive reveals (national id, IBAN) require click-to-reveal and are audit-logged; copy buttons announce via live region.

### Notifications

Toasts auto-dismiss after 6 s (not for errors); errors persist. Emails mirror in-app wording; deep links open the relevant item.

## 6. Accessibility checklist (per component/page)

- Keyboard: all interactions reachable, logical tab order, no traps, Esc closes overlays, focus returns to trigger.
- Focus: visible 2-3 px ring using `--focus-ring`; never `outline: none` without replacement.
- Semantics: landmarks (`header`, `nav`, `main`), headings in order, buttons vs links correct, tables with headers/scope, form labels associated.
- ARIA only when native HTML is insufficient; live regions for async results (e.g. clock-in success).
- Contrast: text >= 4.5:1, large text/UI >= 3:1, in both themes.
- Targets: >= 24x24 CSS px minimum (WCAG 2.2), >= 44x44 for primary mobile actions.
- Motion/time: no auto-moving content; respect reduced motion; session timeout warnings.
- Test with axe in Playwright, plus manual keyboard and VoiceOver/NVDA smoke checks for new flows.

## 7. Internationalization in UI

- Source strings in `en`; `ca` and `es` required. Use ICU message format (plurals, select). No string concatenation.
- Allow +35% text expansion; avoid fixed-width buttons. Use `Intl.DateTimeFormat`, `Intl.NumberFormat`, `Intl.RelativeTimeFormat`; first day of week per locale (Monday for es/ca).
- Time zones: show times in the user's/organization's zone and indicate zone when different.
- Names: do not assume first/last name order; support preferred name.
- Formal/informal address: Spanish and Catalan UI uses a neutral, informal-friendly tone ("tu"), consistently.

## 8. Voice and content

- Plain, warm, specific. Say what happened and what to do next. No jargon ("Your request is waiting for Pere's approval").
- Avoid blame in errors ("We couldn't save your changes" not "You entered invalid data").
- Avoid cheerleading and surveillance language; HR tools should feel fair and respectful.
- Legal/compliance copy is reviewed by a maintainer and linked to `COMPLIANCE.md`.

## 9. Theming and branding

Organizations can set name, logo, and an accent color (validated for contrast). Core layout and semantic status colors are not overridable. Dark mode and system preference supported.

## 10. Performance and quality bars

- Largest Contentful Paint < 2.5 s on mid-range mobile over 4G; no layout shift on skeleton -> content; JS per route budget enforced in CI.
- Images optimized and self-hosted; icons tree-shaken.
- Storybook visual regression (Chromatic-free: use Playwright screenshots in CI) for core components.

## 11. Definition of done for UI work

Matches tokens; all states implemented; keyboard + axe clean; 360 px to 1280 px verified; ca/es/en strings; dark mode checked; story added; no third-party runtime requests.
