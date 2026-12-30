# A11y-BBC

Deterministic bounded model checking for interactive web accessibility (WCAG 2.1 and 2.2 Level AA) using Playwright and Chromium DevTools Protocol (CDP).

Static accessibility linters inspect a single frozen DOM snapshot and miss multi-step keyboard, focus-management, virtual-focus, and compositor-occlusion defects. `A11y-BBC` explores a page's interactive keyboard state machine within explicit bounds, checks formal finite-trace safety specifications and strongly connected components (SCCs), replays every candidate violation in a clean browser context, and outputs W3C EARL JSON-LD certificates alongside standalone executable Playwright `.spec.ts` regression tests.

## Quick Start

Install dependencies (and Chromium if not already cached):

```bash
npm install
npx playwright install chromium
```

Scan any URL with the CLI (exits `0` if clean, `1` if replay-verified violations are found, `2` on error):

```bash
npm run scan -- https://example.com --axe
```

Common CLI options:

```bash
npm run scan -- <url> [--out <dir>] [--max-states <n>] [--max-depth <n>] [--max-transitions <n>] [--axe]
```

Run the controlled W3C APG head-to-head benchmark (`A11y-BBC` vs. `@axe-core/playwright`):

```bash
npm run benchmark
```

Run the generated Playwright regression witnesses against the local fixture server:

```bash
npm run test:witnesses
```

Verify witness soundness (confirm each generated witness fails on its broken fixture and passes when pointed at its clean counterpart):

```bash
npm run verify:witnesses
```

Run the read-only live-web stress test across six public W3C APG and EU/Czech portals:

```bash
npm run live-scan
```

Type-check the codebase:

```bash
npm run typecheck
```

## Checked Interactive Invariants

- **WCAG 2.1.1 / 2.4.3 (Modal Containment & Focus Return):** Finite-trace Safety-LTLf monitor verifying that focus stays inside an open `aria-modal="true"` / `dialog:modal` dialog and returns to its keyboard invoker on close.
- **WCAG 2.1.2 (No Keyboard Trap):** Tarjan SCC analysis over the explored transition graph flagging non-modal traps that have no structural exit (`Tab`, `Shift+Tab`, `Escape`) when focusable controls exist outside the widget.
- **WCAG 4.1.2 (ActiveDescendant AXTree Integrity):** Effective-focus resolution dereferencing `aria-activedescendant` and checking both the live DOM (`isConnected`, visibility, `aria-hidden`) and Chromium's `Accessibility.getFullAXTree`.
- **WCAG 2.4.11 (Focus Not Obscured, Minimum):** 9-point inset CDP compositor hit-testing (`DOM.getNodeForLocation`) with persistence re-verification to catch 100% opaque occlusion behind sticky headers or fixed banners without false alarms from transient fade-out animations or `sr-only` links.
- **4-Class Collection Quotienting:** Collapses homogeneous collection items (`option`, `menuitem`, `tab`, `gridcell`, `treeitem`, `row`) into `{FIRST, INTERIOR, LAST, NONE} x {disabled, selected}` equivalence classes so a 100-option combobox verifies within bounded state budgets (`<= 64` states).

## Controlled W3C APG Benchmark Scorecard (`A11y-BBC` vs. `axe-core`)

Benchmarked across six W3C APG widgets (three broken + three spec-compliant clean controls: Modal Dialog, Roving-Tabindex Toolbar, and 100-Option Combobox). Every fixture uses valid static HTML and ARIA at rest so `axe-core` sees clean markup on initial load and after opening each widget.

| Metric | `axe-core` (initial) | `axe-core` (opened) | `A11y-BBC` (replay-verified) |
| :--- | :--- | :--- | :--- |
| Broken Widgets Detected (TP) | 0/3 | 0/3 | **3/3** |
| Clean Controls False Positives (FP) | 0/3 | 0/3 | **0/3** |
| Ground-Truth Bug Recall (5 bugs) | 0/5 (0.0%) | 0/5 (0.0%) | **5/5 (100.0%)** |
| Ground-Truth Bug Precision | N/A (0 detections) | N/A (0 detections) | **100.0%** (0 FP) |
| Replay Verification Rate | N/A (static snapshot) | N/A (static snapshot) | **5/5 (100.0%)** |
| `axe-core` Strict WCAG Rule Passes / Page | 15–21 (total 108) | 18–24 (total 124) | N/A |
| 100-Option Combobox Quotienting (`combobox-clean`) | N/A | N/A | **7 canonical states** / 104 concrete (**14.86x**, 4.1 s, 0 FP) |
| 100-Option Combobox Quotienting (`combobox-broken`) | N/A | N/A | **8 canonical states** / 105 concrete (**13.13x**, 5.7 s, 2/2 bugs) |
| Total Runtime (6 widgets) | 1.0 s | 1.4 s | 27.3 s (4.5 s/widget) |

Witness soundness (`npm run verify:witnesses`): **3/3** generated `.spec.ts` suites fail **5/5** tests against the broken widgets and pass **5/5** tests against the clean counterparts.

Full report: `artifacts/comparison-report.md` and `artifacts/comparison-results.json`.

## Live-Web Read-Only Stress Test (6 Public Pages)

Read-only public scan (`maxStates=40`, `maxDepth=16`, `maxTransitions=160`; zero form submissions, zero login or CAPTCHA bypasses; strict `GET` RAM cache for deterministic replay):

| Target | Category | `axe-core` (initial, strict WCAG) | `A11y-BBC` Replay-Verified Findings | Explored States / Concrete Nodes | Runtime (`axe` / `A11y-BBC`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `w3c-apg-dialog` (`w3.org`) | W3C APG reference | 1 viol (32 passes) | **0** | 40 / 44 | 1.5 s / 46.0 s |
| `w3c-apg-combobox` (`w3.org`) | W3C APG reference | 0 viol (34 passes) | **0** | 40 / 44 | 0.5 s / 32.6 s |
| `czech-dia-portal` (`dia.gov.cz`) | EU/Czech public | 7 viol (36 passes) | **0** | 26 / 23 | 0.4 s / 41.4 s |
| `czech-designsystem-dialog` (`designsystem.gov.cz`) | EU/Czech design system | 3 viol (27 passes) | **0** | 33 / 33 | 0.3 s / 22.6 s |
| `czech-portal-gov` (`portal.gov.cz`) | EU/Czech public | 4 viol (29 passes) | **0** | 23 / 23 | 0.6 s / 41.0 s |
| `eu-commission-portal` (`commission.europa.eu`) | EU public | **0 viol** (30 passes) | **1 (`WCAG_2_4_3_MODAL_FOCUS_RETURN`)** | 40 / 28 | 0.6 s / 87.9 s |

On `https://commission.europa.eu/index_en`, `@axe-core/playwright` reported **0 strict WCAG violations** (30 passing rules), while `A11y-BBC` detected and replay-verified a real WCAG 2.4.3 modal focus-return defect in 3 keystrokes (`Shift+Tab -> Enter -> Escape`): closing the floating "Share feedback" modal jumps keyboard focus to the top-of-page `#edit-keys` search box instead of returning to the trigger button. Reproduce directly with:

```bash
npx playwright test artifacts/live-witnesses/eu-commission-portal.a11y-bbc.spec.ts
```

Full live report: `artifacts/live-scan-report.md` and `artifacts/live-scan-results.json`.

## Repository Layout & Artifacts

- `src/a11y-bbc/` — Generic CDP snapshotter, 4-class collection quotienting, Safety-LTLf monitor, Tarjan SCC detector, bounded BFS verifier, replay verifier, EARL JSON-LD & Playwright witness emitters.
- `src/cli.ts` — Standalone CLI (`npm run scan -- <url>`).
- `src/benchmark/` — `axe-runner.ts`, `run-benchmark.ts`, `verify-witnesses.ts`, `live-scan.ts`.
- `fixtures/` — Local HTTP fixture server, manifest, and six W3C APG HTML widgets.
- `artifacts/` — Generated comparison reports, live-scan reports, W3C EARL JSON-LD certificates (`earl/`, `live-earl/`), and executable Playwright witnesses (`witnesses/`, `live-witnesses/`).
- `docs/` — Upstream outreach drafts (`docs/outreach/bug-reports.md`) and NLnet preparation fact sheet (`docs/nlnet-prep-facts.md`).

## Scope & Limitations

`A11y-BBC` checks bounded interactive keyboard, `aria-activedescendant`, and compositor occlusion invariants only. Passing a bounded check does not prove full WCAG, EN 301 549, or ADA compliance. Every emitted W3C EARL JSON-LD certificate sets `partialScopeVerificationOnly: true`, records exact `exploredBounds`, and emits mandatory `earl:cantTell` entries for human-judgment WCAG criteria (`1.1.1`, `2.4.6`, `3.3.2`).

## License

MIT — see `LICENSE`.
