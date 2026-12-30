# Upstream Accessibility Bug Reports & Maintainer Outreach Drafts

Every defect listed below was discovered automatically by `A11y-BBC` (read-only public scan, zero form submissions) and manually verified in headless Chromium after full `load` and `networkidle` settling.

---

## 1. European Commission (`commission.europa.eu`) — WCAG 2.4.3 Modal Focus Return

- **Target:** European Commission WebTools / Europa Component Library (`ECL`) accessibility contact form (`https://commission.europa.eu/about/contact_en`, linked from `https://commission.europa.eu/accessibility-statement_en` — confirmed NOT listed in their published Known Issues)
- **Repository:** `https://github.com/virusxd521/a11y-bbc`
- **URL:** `https://commission.europa.eu/index_en`
- **WCAG Criterion:** WCAG 2.1 / 2.2 SC `2.4.3` Focus Order (Level A) & WAI-ARIA APG Modal Dialog Pattern
- **Static Linter Blind Spot:** `@axe-core/playwright` (strict WCAG 2.0–2.2 A/AA) reported **0 violations** (30 passing rules) on initial load of this page.
- **Automated Artifacts:**
  - Executable Playwright witness: `artifacts/live-witnesses/eu-commission-portal.a11y-bbc.spec.ts`
  - W3C EARL JSON-LD certificate: `artifacts/live-earl/eu-commission-portal.earl.jsonld`

### Ready-to-Send Issue / Email Template

**Subject:** Accessibility bug report (WCAG 2.4.3): Closing "Share feedback" modal on commission.europa.eu jumps focus to header search box

Hello European Commission Web Accessibility / WebTools team,

While testing keyboard focus management on `https://commission.europa.eu/index_en` using an open-source Playwright accessibility verifier (`A11y-BBC`), I found a reproducible keyboard focus-restoration bug in the floating **"Share feedback"** modal dialog (`wt-dff--dialog`).

**Minimal Reproduction Steps (Chromium / Playwright, 1280x720 viewport):**
1. Open `https://commission.europa.eu/index_en` and wait for page load to finish.
2. Press `Shift+Tab` once to focus the floating **"Share feedback"** trigger button (`button[data-action="toggle"][aria-haspopup="dialog"]`).
3. Press `Enter` to open the modal dialog (`div[role="dialog"][aria-modal="true"].wt-dff--dialog`). Focus moves inside the dialog to its **Close** button.
4. Press `Escape` to close the modal dialog.

**Actual Result:**
The modal dialog closes, and keyboard focus jumps to the top-of-page search input (`input#edit-keys[type="search"]`) instead of returning to the **"Share feedback"** trigger button. Keyboard and screen-reader users lose their reading position at the end of the page.

**Expected Result (WAI-ARIA APG Dialog Pattern / WCAG 2.4.3):**
When a modal dialog is dismissed via `Escape`, keyboard focus should return to the element that invoked the dialog (the **"Share feedback"** button).

**Automated Reproducer:**
A standalone Playwright test reproducing this 3-keystroke sequence is available at `https://github.com/virusxd521/a11y-bbc/blob/main/artifacts/live-witnesses/eu-commission-portal.a11y-bbc.spec.ts` (`npx playwright test artifacts/live-witnesses/eu-commission-portal.a11y-bbc.spec.ts`).

Best regards,
Daniel Benisti
https://github.com/virusxd521/a11y-bbc

---

## 2. Czech Digital & Information Agency (DIA) — `designsystem.gov.cz` Pilot Interest Note

- **Recipient Email:** `design@dia.gov.cz` (verified from `https://designsystem.gov.cz/`)
- **Repository:** `https://github.com/virusxd521/a11y-bbc`

*Context:* Our bounded read-only scans of `https://designsystem.gov.cz/komponenty/dialog`, `https://www.dia.gov.cz/cs`, and `https://portal.gov.cz/` recorded **0 replay-verified keyboard-trap, modal-focus, or persistent occlusion failures** within the initial bounded exploration window (while `axe-core` flagged static markup items such as `button-name`, `label-content-name-mismatch`, and `select-name`). Rather than reporting a non-existent dynamic bug, this short note proposes a zero-cost Playwright CI pilot for the Czech eGov component library.

### Ready-to-Send Maintainer Note

**Subject:** Open-source Playwright keyboard & focus verification pilot for `designsystem.gov.cz`

Hello `designsystem.gov.cz` maintainers,

I am building an open-source MIT tool called **A11y-BBC** that automatically verifies interactive WCAG 2.1/2.2 AA behaviors (modal focus containment and focus return, roving-tabindex keyboard traps, `aria-activedescendant` AXTree validity, and 9-point compositor focus occlusion) directly in Playwright + Chromium CDP and outputs replay-verified Playwright `.spec.ts` tests and W3C EARL JSON-LD certificates.

Static linters like `axe-core` miss these multi-step keyboard regressions (0/5 caught in our W3C APG benchmark vs. 5/5 caught by `A11y-BBC` with 0 false positives on clean controls). I recently ran a read-only smoke test against `designsystem.gov.cz/komponenty/dialog` and `dia.gov.cz`, and I would be glad to contribute a small, non-invasive Playwright regression suite covering your interactive Dialog, Autocomplete, Dropdown, and Tabs components under Act No. 99/2019 Coll. / EN 301 549.

If this is useful for your roadmap, let me know which component stories or test harness you prefer and I will open a minimal PR.

Best regards,
Daniel Benisti
