# Accessibility Conformance Report (ACR)

Format: VPAT 2.5 (WCAG edition) layout. Standard evaluated: **WCAG 2.2 level A and AA**. Section 508
(revised, 2017) and EN 301 549 v3.2.1 incorporate WCAG 2.0/2.1 A and AA by reference, so the same
results apply to their web clauses (508 chapter 5/6 web rows, EN 301 549 clause 9, and clause 11
for the web app as software); the mapping is at the end.

This report is a self-assessment by the product team. It is **not a certification and has not been
audited by a third party.** It describes the open-source web app as built from this repository;
an operator who changes the app, its branding, or its languages is responsible for their own
statement.

| | |
|---|---|
| Product | QueueThat web app (guest pages `/q` `/v` `/b`, staff console `/staff`, admin `/admin`, TV board `/display`, kiosk `/kiosk`, sign-in) |
| Report date | 2026-12-12 |
| Evaluated version | `development` at 30392be plus the fixes for issues #334, #335 and #336 |
| Contact | support@queuethat.com |

## How it was evaluated

1. **Automated.** axe-core (WCAG 2.0, 2.1 and 2.2 A/AA rules, every impact level) over the guest
   join page, sign-in, staff console, 44 admin pages and the TV board, plus guest status, booking,
   finder and the kiosk (normal and accessibility mode) at 320 px and 412 px wide. After the fixes
   below there are no findings. `tests/e2e/a11y-conformance.spec.ts` keeps the admin, console, guest
   and TV sweep in CI; about 130 older specs run axe on individual flows.
2. **Keyboard.** Scripted Tab, Shift+Tab, Enter, Space and Escape walks of the "your turn"
   takeover, skip link, kiosk join and dialogs; sorted-list reordering by keyboard.
3. **Layout.** 320 px viewport (reflow, 1.4.10) on guest, staff and admin; WCAG 1.4.12 text-spacing
   overrides on the staff console; kiosk 200 % text.
4. **Source review** of contrast tokens, focus styles, labels, live regions and language handling.

**Not done.** A screen-reader walk-through (VoiceOver, NVDA, TalkBack) and a real-device check of
the TV board and kiosk were not performed by us. Criteria that need them are marked as such. Axe
finds roughly a third of WCAG failures, so "no automated findings" is not a claim of conformance.

Terms: **Supports** = no known failure in the checks above. **Partially Supports** = some content
fails. **Does Not Support** = most content fails. **Not Applicable**. **Not Evaluated**.

## Fixed during this evaluation

| Issue | Criterion | What was wrong | Status |
|---|---|---|---|
| #334 | 2.1.2 / 2.4.3 | The guest "it's your turn" takeover was `aria-modal` but keyboard focus could leave it, and Escape did nothing. | Fixed: focus is trapped, Escape dismisses, focus returns. |
| #335 | 2.4.1 | No skip link in the staff, onboarding and sign-in layouts. | Fixed. |
| #336 | 2.2.1 | Staff sessions ended after 30 idle minutes with no warning. | Fixed: a dialog appears at 28 minutes with "Stay signed in". |

## Table 1: WCAG 2.2 Level A

| Criterion | Level | Remarks |
|---|---|---|
| 1.1.1 Non-text Content | Supports | Decorative images have empty `alt`; icons that carry meaning have names; the countdown ring has `role=img` and a label. |
| 1.2.1 to 1.2.3 Time-based media | Not Applicable | The app has no prerecorded audio or video. |
| 1.3.1 Info and Relationships | Supports | Native headings, lists, tables, fieldsets and landmarks; labels tied to inputs. Screen-reader output not evaluated. |
| 1.3.2 Meaningful Sequence | Supports | DOM order follows visual order. |
| 1.3.3 Sensory Characteristics | Supports | Instructions never rely on shape, colour or position alone. |
| 1.4.1 Use of Color | Supports | Every status has text; the called state also has a thick edge and, on the board, a "called" pill. |
| 1.4.2 Audio Control | Supports | Sound plays only after the guest turns it on, for a few seconds. The TV board's spoken announcements are off unless the venue enables them. |
| 2.1.1 Keyboard | Supports | All functions work from the keyboard. Reordering the waiting list uses a keyboard-operable grip button. |
| 2.1.2 No Keyboard Trap | Supports | Dialogs use native `<dialog>`; the takeover trap was fixed (#334). |
| 2.1.4 Character Key Shortcuts | Supports | No single-character shortcuts on the web app. |
| 2.2.1 Timing Adjustable | Supports | Staff idle warning (#336); kiosk warns 20 s before reset with "I need more time". |
| 2.2.2 Pause, Stop, Hide | Supports | Auto-updating queue data is essential and announced politely; decorative motion stops under `prefers-reduced-motion`. |
| 2.3.1 Three Flashes | Supports | Nothing flashes. |
| 2.4.1 Bypass Blocks | Supports | Skip links (#335) and `<main>` landmarks. |
| 2.4.2 Page Titled | Supports | Axe `document-title`. |
| 2.4.3 Focus Order | Supports | Logical order; focus moves into opened dialogs and returns. |
| 2.4.4 Link Purpose (In Context) | Supports | |
| 2.5.1 Pointer Gestures | Supports | No path-based or multipoint gestures required on the web app. |
| 2.5.2 Pointer Cancellation | Supports | Actions fire on release. |
| 2.5.3 Label in Name | Supports | Visible labels are part of accessible names. Not covered by the automated sweep. |
| 2.5.4 Motion Actuation | Not Applicable | No shake or tilt input. |
| 3.1.1 Language of Page | Supports | `lang` and `dir` follow the chosen language and reset on pages without a translation. |
| 3.2.1 On Focus | Supports | |
| 3.2.2 On Input | Supports | |
| 3.2.6 Consistent Help | Partially Supports | Staff and admin have a help link in the same place on every page; the guest pages do not carry one. |
| 3.3.1 Error Identification | Supports | Errors are text, tied to the field, and announced. |
| 3.3.2 Labels or Instructions | Supports | |
| 3.3.7 Redundant Entry | Supports | Join and booking details are not asked twice in one flow. |
| 4.1.2 Name, Role, Value | Supports | Axe clean; native controls throughout. |

## Table 2: WCAG 2.2 Level AA

| Criterion | Level | Remarks |
|---|---|---|
| 1.2.4, 1.2.5 | Not Applicable | No time-based media. |
| 1.3.4 Orientation | Supports | No orientation lock. The kiosk is designed for a mounted landscape tablet and works in both. |
| 1.3.5 Identify Input Purpose | Supports | `autocomplete` on name, email, phone, passwords and one-time codes. |
| 1.4.3 Contrast (Minimum) | Supports | Text pairs 7.3:1 or better in light and dark; checked by axe in light and on the dark TV board. |
| 1.4.4 Resize Text | Supports | rem-based; no `maximum-scale`; kiosk mode tested at 200 %. |
| 1.4.5 Images of Text | Supports | Only logos. |
| 1.4.10 Reflow | Supports | No horizontal scrolling at 320 px on guest, staff and sampled admin pages. Wide data tables scroll inside their own region, which the criterion allows. |
| 1.4.11 Non-text Contrast | Supports | Control borders 3.4:1; focus ring 7.6:1. The cancelled-state chip border is 2.9:1 against its own fill, but the chip's text identifies it, so no information is lost. |
| 1.4.12 Text Spacing | Supports | Tested on the staff console. |
| 1.4.13 Content on Hover or Focus | Supports | Menus and popovers open on click or Enter, dismiss with Escape. |
| 2.4.5 Multiple Ways | Supports | Admin: navigation and a "Go to" palette. Guest pages are single, directly linked pages. |
| 2.4.6 Headings and Labels | Supports | |
| 2.4.7 Focus Visible | Supports | 3 px focus ring everywhere. |
| 2.4.11 Focus Not Obscured (Min) | Not Evaluated | Toasts sit at the top on phones and the bottom elsewhere; no failure known, not tested with a magnified viewport. |
| 2.5.7 Dragging Movements | Supports | Every drag has a button or keyboard alternative. |
| 2.5.8 Target Size (Minimum) | Supports | Axe `target-size` clean; primary controls 48 px (56 px on the kiosk). |
| 3.1.2 Language of Parts | Partially Supports | The picker's options carry `lang`. Guest pages are available in 12 languages; the translations beyond English and Spanish are machine-drafted and not yet reviewed by native speakers. Staff and admin pages are English only. |
| 3.2.3 Consistent Navigation | Supports | |
| 3.2.4 Consistent Identification | Supports | |
| 3.3.3 Error Suggestion | Supports | |
| 3.3.4 Error Prevention (Legal, Financial, Data) | Supports | Destructive actions confirm or offer undo. |
| 3.3.8 Accessible Authentication (Min) | Partially Supports | Staff sign in with email and password or an emailed code, using standard fields with `autocomplete` set. The guest join form can show a Cloudflare Turnstile check on hosted installs, a third-party widget whose accessibility we do not control; a reload path exists, but there is no alternative method. |
| 4.1.3 Status Messages | Supports | `role=status` and `aria-live` for position, ETA, offline and called changes. Screen-reader announcements not evaluated. |

## Revised Section 508 and EN 301 549

| Standard | Reference | Result |
|---|---|---|
| Section 508 | E205.4 and chapter 5/6 web rows | Same as the WCAG tables (2.0 A/AA subset). |
| EN 301 549 v3.2.1 | Clause 9 (web), clause 11 (software, for the app and kiosk) | Same as the WCAG tables. |
| EN 301 549 | Clause 5.1/5.2, 5.5, 5.6 (closed functionality, operable parts) for the kiosk | Software parts supported; hardware mounting and reach are the venue's. See `kiosk-audit.md`. |
| EN 301 549 | Clause 12 (documentation and support) | Help text and support contact exist; this report and `statement.md` are the accessibility documentation. |
| EN 301 549 | Clauses 6 (two-way voice) and 7 (video) | Not Applicable. |

## Known limitations

- No screen-reader or real-device (TV, kiosk tablet, switch device) pass yet; see `kiosk-audit.md`
  rows 5, 6, 9, 11 and 12.
- Guest translations other than English and Spanish are machine-drafted.
- Staff and admin pages are English only.
- Turnstile on the guest join form (hosted).
- The marketing site is a separate product and is reported on its own page.

Report accessibility problems to support@queuethat.com. We aim to reply within 5 business days.
