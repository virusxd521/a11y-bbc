# A11y-BBC Live-Web Read-Only Stress Test Report

- **Generated:** 2026-12-30T13:39:30.195Z
- **Runtime:** Node v22.22.2, Playwright 1.66.1, @axe-core/playwright 4.14.1
- **Policy:** Strictly read-only public pages (no form submission, no login/CAPTCHA bypass, polite pacing).
- **Exploration Bounds:** `maxStates=40`, `maxDepth=16`, `maxTransitions=160`
- **Summary:** 6/6 sites scanned (0 skipped/error) | `axe-core` strict WCAG rules flagged: **15** | `A11y-BBC` replay-verified dynamic findings: **1** (5 unverified dropped) | Total `A11y-BBC` runtime: **271445 ms**

## Live-Web Results Matrix

| Target | Category | Status | axe-core (initial, strict WCAG) | A11y-BBC Confirmed Findings | Canonical States / Concrete Nodes | Runtime (axe / A11y-BBC) | Artifacts |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `w3c-apg-dialog`<br>https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/examples/dialog/ | w3c-apg-reference | HTTP 200 | 1 viol (32 passes, 0 incomplete, +2 bp) | 0 violations | 40 / 44 (capped) | 1460 ms / 46002 ms | [EARL](./live-earl/w3c-apg-dialog.earl.jsonld) |
| `w3c-apg-combobox`<br>https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-autocomplete-list/ | w3c-apg-reference | HTTP 200 | 0 viol (34 passes, 1 incomplete, +2 bp) | 0 violations | 40 / 44 (capped) | 472 ms / 32601 ms | [EARL](./live-earl/w3c-apg-combobox.earl.jsonld) |
| `czech-dia-portal`<br>https://www.dia.gov.cz/cs | eu-czech-public | HTTP 200 | 7 viol (36 passes, 4 incomplete, +1 bp) | 0 violations | 26 / 23 (capped) | 426 ms / 41373 ms | [EARL](./live-earl/czech-dia-portal.earl.jsonld) |
| `czech-designsystem-dialog`<br>https://designsystem.gov.cz/komponenty/dialog | eu-czech-public | HTTP 200 | 3 viol (27 passes, 2 incomplete, +1 bp) | 0 violations | 33 / 33 (capped) | 327 ms / 22582 ms | [EARL](./live-earl/czech-designsystem-dialog.earl.jsonld) |
| `czech-portal-gov`<br>https://portal.gov.cz/ | eu-czech-public | HTTP 200 | 4 viol (29 passes, 2 incomplete, +3 bp) | 0 violations | 23 / 23 (capped) | 593 ms / 40977 ms | [EARL](./live-earl/czech-portal-gov.earl.jsonld) |
| `eu-commission-portal`<br>https://commission.europa.eu/index_en | eu-czech-public | HTTP 200 | 0 viol (30 passes, 1 incomplete, +1 bp) | 1: `WCAG_2_4_3_MODAL_FOCUS_RETURN` | 40 / 28 (capped) | 558 ms / 87909 ms | [EARL](./live-earl/eu-commission-portal.earl.jsonld) · [Witness](./live-witnesses/eu-commission-portal.a11y-bbc.spec.ts) |

## Detailed Replay-Verified Live Findings

### `eu-commission-portal` — European Commission Official Portal (commission.europa.eu)
- **URL:** https://commission.europa.eu/index_en
- **Playwright Witness:** `artifacts/live-witnesses/eu-commission-portal.a11y-bbc.spec.ts`
- **EARL Certificate:** `artifacts/live-earl/eu-commission-portal.earl.jsonld`
- **`WCAG_2_4_3_MODAL_FOCUS_RETURN` (WCAG 2.4.3 Level A):** WCAG 2.4.3 Modal Focus Return: after closing modal #___w2xtlp0och___, focus landed on #edit-keys instead of returning to invoker body:nth-of-type(1) > div:nth-of-type(4) > button:nth-of-type(1).
  - **Minimal Keystroke Trace:** `Shift+Tab -> Enter -> Escape`
  - **Evidence:** `{"ltlfFormula":"G((modalOpen & X(!modalOpen)) -> X_w(focusOnInvoker))","activeElementSelector":"#edit-keys","activeElementRole":"searchbox","effectiveSelector":"#edit-keys","axRole":"searchbox","predicates":{"modalOpen":false,"focusInsideModal":false,"focusOnInvoker":false,"hasActiveDescendant":false,"activeDescendantValidInAXTree":true,"hasFocusedInteractiveElement":true,"focusFullyObscured":false},"closedModalSelector":"#___w2xtlp0och___","expectedInvokerSelector":"body:nth-of-type(1) > div:nth-of-type(4) > button:nth-of-type(1)","actualFocusSelector":"#edit-keys"}`

## Scope & Anti-Compliance-Washing Statement

Live scans evaluate bounded keyboard, `aria-activedescendant`, and 9-point CDP compositor occlusion invariants starting from initial page load without submitting forms or authenticating. Every emitted EARL JSON-LD certificate sets `partialScopeVerificationOnly: true` and marks human-judgment WCAG criteria (`1.1.1`, `2.4.6`, `3.3.2`) as `earl:cantTell`.
