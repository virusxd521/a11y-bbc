# A11y-BBC vs. axe-core: Week-1 Head-to-Head Benchmark Report

- **Generated:** 2026-12-30T13:34:17.585Z
- **Runtime:** Node v22.22.2, Playwright 1.66.1, @axe-core/playwright 4.14.1
- **axe-core Strict WCAG Tags:** `wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa` (`best-practice` reported separately)
- **Benchmark Suite:** 6 W3C APG widgets (3 broken + 3 spec-compliant clean controls)

## Aggregate Head-to-Head Scorecard

| Metric | axe-core (initial) | axe-core (opened) | A11y-BBC (replay-verified) |
| :--- | :--- | :--- | :--- |
| Broken Widgets Detected (TP) | 0/3 | 0/3 | **3/3** |
| Clean Controls False Positives (FP) | 0/3 | 0/3 | **0/3** |
| Widget-Level Recall | 0.0% | 0.0% | **100.0%** |
| Widget-Level Precision | N/A (0 detections) | N/A (0 detections) | **100.0%** |
| Ground-Truth Bug Recall (5 bugs) | 0/5 (0.0%) | 0/5 (0.0%) | **5/5 (100.0%)** |
| Ground-Truth Bug Precision | N/A (0 detections) | N/A (0 detections) | **100.0%** (0 FP) |
| Replay Verification Rate | N/A (static snapshot) | N/A (static snapshot) | **5/5 (100.0%)** |
| axe-core Strict Rule Passes / Page | 15-21 (total 108) | 18-24 (total 124) | N/A |
| axe-core Best-Practice Violations | 0 | 0 | N/A |
| Total / Mean Runtime | 1016 ms (169 ms/widget) | 1351 ms (225 ms/widget) | 27275 ms (4546 ms/widget) |

## Per-Fixture Head-to-Head Comparison

| Fixture | Variant | Expected Bugs (WCAG) | axe-core (initial) | axe-core (opened) | A11y-BBC Detections | Replay Verified | Canonical States vs Concrete Nodes (Quotient) | Runtime (axe init / axe open / A11y-BBC) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `modal-broken` | broken | 2: WCAG_2_4_3_MODAL_FOCUS_ESCAPE, WCAG_2_4_3_MODAL_FOCUS_RETURN | 0 viol (15 passes, 0 incomplete) | 0 viol (20 passes, 0 incomplete) | 2: WCAG_2_4_3_MODAL_FOCUS_ESCAPE, WCAG_2_4_3_MODAL_FOCUS_RETURN | 2/2 (100%) | 11 canonical / 7 concrete | 175 ms / 168 ms / 4797 ms |
| `modal-clean` | clean | 0 (clean, WCAG 2.4.3, 2.1.1) | 0 viol (15 passes, 0 incomplete) | 0 viol (20 passes, 0 incomplete) | 0 violations | 0/0 (clean) | 7 canonical / 7 concrete | 161 ms / 170 ms / 2770 ms |
| `toolbar-trap-broken` | broken | 1: WCAG_2_1_2_KEYBOARD_TRAP | 0 viol (18 passes, 0 incomplete) | 0 viol (18 passes, 0 incomplete) | 1: WCAG_2_1_2_KEYBOARD_TRAP | 1/1 (100%) | 7 canonical / 7 concrete | 171 ms / 163 ms / 5740 ms |
| `toolbar-trap-clean` | clean | 0 (clean, WCAG 2.1.2) | 0 viol (18 passes, 0 incomplete) | 0 viol (18 passes, 0 incomplete) | 0 violations | 0/0 (clean) | 7 canonical / 7 concrete | 167 ms / 164 ms / 4135 ms |
| `combobox-broken` | broken | 2: WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT, WCAG_2_4_11_FOCUS_OBSCURED | 0 viol (21 passes, 0 incomplete) | 0 viol (24 passes, 0 incomplete) | 2: WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT, WCAG_2_4_11_FOCUS_OBSCURED | 2/2 (100%) | 8 canonical / 105 concrete (100 items abstracted, 13.13x; 10 visited nodes) | 167 ms / 354 ms / 5740 ms |
| `combobox-clean` | clean | 0 (clean, WCAG 4.1.2, 2.4.11) | 0 viol (21 passes, 0 incomplete) | 0 viol (24 passes, 0 incomplete) | 0 violations | 0/0 (clean) | 7 canonical / 104 concrete (100 items abstracted, 14.86x; 9 visited nodes) | 175 ms / 332 ms / 4093 ms |

## Collection Quotienting (100-Option Combobox Compression)

- **`combobox-clean` (100 options):** explored **7** canonical states (budget `<= 64`) while abstracting **100** collection items (104 represented concrete states, **14.86x** compression) in **4093 ms** with **0 false positives**.
- **`combobox-broken` (100 options):** explored **8** canonical states (budget `<= 64`) while abstracting **100** collection items (105 represented concrete states, **13.13x** compression) in **5740 ms**, detecting both `WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT` and `WCAG_2_4_11_FOCUS_OBSCURED`.

## Confirmed Violation Witnesses & Generated Artifacts

| Fixture | Confirmed Violations & Minimal Keystroke Traces | EARL JSON-LD Certificate | Playwright Witness |
| :--- | :--- | :--- | :--- |
| `modal-broken` | `WCAG_2_4_3_MODAL_FOCUS_ESCAPE` (WCAG 2.4.3): `Tab -> Tab -> Enter -> Shift+Tab`<br>`WCAG_2_4_3_MODAL_FOCUS_RETURN` (WCAG 2.4.3): `Tab -> Tab -> Enter -> Escape` | [`artifacts/earl/modal-broken.earl.jsonld`](./earl/modal-broken.earl.jsonld) | [`artifacts/witnesses/modal-broken.a11y-bbc.spec.ts`](./witnesses/modal-broken.a11y-bbc.spec.ts) |
| `modal-clean` | None (all bounded invariants passed) | [`artifacts/earl/modal-clean.earl.jsonld`](./earl/modal-clean.earl.jsonld) | None (clean control) |
| `toolbar-trap-broken` | `WCAG_2_1_2_KEYBOARD_TRAP` (WCAG 2.1.2): `Tab -> Tab` | [`artifacts/earl/toolbar-trap-broken.earl.jsonld`](./earl/toolbar-trap-broken.earl.jsonld) | [`artifacts/witnesses/toolbar-trap-broken.a11y-bbc.spec.ts`](./witnesses/toolbar-trap-broken.a11y-bbc.spec.ts) |
| `toolbar-trap-clean` | None (all bounded invariants passed) | [`artifacts/earl/toolbar-trap-clean.earl.jsonld`](./earl/toolbar-trap-clean.earl.jsonld) | None (clean control) |
| `combobox-broken` | `WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT` (WCAG 4.1.2): `Tab -> Tab -> Enter -> ArrowDown`<br>`WCAG_2_4_11_FOCUS_OBSCURED` (WCAG 2.4.11): `Shift+Tab` | [`artifacts/earl/combobox-broken.earl.jsonld`](./earl/combobox-broken.earl.jsonld) | [`artifacts/witnesses/combobox-broken.a11y-bbc.spec.ts`](./witnesses/combobox-broken.a11y-bbc.spec.ts) |
| `combobox-clean` | None (all bounded invariants passed) | [`artifacts/earl/combobox-clean.earl.jsonld`](./earl/combobox-clean.earl.jsonld) | None (clean control) |

## Scope & Anti-Compliance-Washing Guarantees

Every emitted W3C EARL JSON-LD certificate sets `partialScopeVerificationOnly: true`, records exact `exploredBounds` (`maxStates`, `maxDepth`, `maxTransitions`, `exploredStates`), and includes mandatory `earl:cantTell` assertions for human-judgment WCAG criteria (`1.1.1`, `2.4.6`, `3.3.2`). Passing bounded `A11y-BBC` checks proves only that the checked keyboard, active-descendant, and compositor occlusion invariants held within the explored state bounds.
