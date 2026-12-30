# NLnet OIS / Restack Preparation — Structured Engineering Fact Sheet

> **COMPLIANCE WARNING:** NLnet Foundation automatically rejects AI-written grant applications.
> Do **not** paste sentences from this file into the NLnet submission form. Use these bullet facts, verified metrics, and budget tables strictly as raw reference notes while writing every section in your own words.

---

## 1. Target Program & Deadlines

- **Primary Program:** NLnet Foundation — Open Internet Stack (OIS) / Restack (`https://nlnet.nl/propose/`)
- **Award Band:** EUR 5,000 – EUR 50,000 initial solo R&D grant (up to EUR 150,000 follow-up)
- **Deadlines (12:00 CET, rolling odd months):**
  - Track A target: **March 3, 2027**
  - Track B target: **May 3, 2027**
  - Next rolling cycle: **July 3, 2027**
- **Applicant Profile:** Solo EU developer (Czech Republic), unaffiliated individual eligible (no legal entity required)
- **License Commitment:** 100% permissive FLOSS — MIT (`A11y-BBC` core, CLI, benchmarks, witnesses); zero GPL dependencies

---

## 2. Regulatory & Ecosystem Context (Verified Facts)

- **EU European Accessibility Act (Directive (EU) 2019/882 / EN 301 549):** Live and enforceable across EU Member States since **June 28, 2025**; Czech transposition **Act No. 424/2023 Coll.** (ČOI oversight, fines up to 10M CZK).
- **EU Web Accessibility Directive (Directive (EU) 2016/2102):** Public-sector web accessibility; Czech transposition **Act No. 99/2019 Coll.** (Digital and Information Agency — DIA, maintainer of `designsystem.gov.cz`).
- **U.S. DOJ ADA Title II Rule (WCAG 2.1 AA):** Mandatory compliance deadline **April 26, 2027** for jurisdictions >= 50,000 population.
- **Scale of Static-Linter Blindness:**
  - WebAIM Million 2026: **95.9%** of top 1M homepages had detectable WCAG errors (avg **56.1 errors/page**).
  - Deque empirical audit dataset (>2,000 audits): static snapshot checkers cover only **~20–30% of WCAG 2.1/2.2 AA criteria** because single-snapshot DOM linting cannot check multi-step keyboard state machines or visual compositor occlusion.
- **Explicit Delta vs. Active NLnet Grantees:**
  - **Igalia (WPT AAM):** Tests browser-engine-to-OS platform accessibility mappings.
  - **`zelph`:** Linked Open Data reasoning engine with a UI accessibility milestone.
  - **`A11y-BBC`:** Application-layer formal verification *above* the browser — checks live interactive web-app state machines (modal containment/return, keyboard traps, virtual `aria-activedescendant` integrity, compositor occlusion) and emits replay-verified W3C EARL JSON-LD + executable Playwright tests.

---

## 3. Verified Spike Prototype Numbers (`v0.1.0`)

### Controlled W3C APG Head-to-Head Benchmark (3 Broken + 3 Clean Controls)

| Metric | `axe-core` (initial) | `axe-core` (opened) | `A11y-BBC` (replay-verified) |
| :--- | :--- | :--- | :--- |
| Broken widgets detected (TP) | 0/3 | 0/3 | **3/3** |
| Clean controls false positives (FP) | 0/3 | 0/3 | **0/3** |
| Ground-truth bugs detected (5 total) | 0/5 (0.0%) | 0/5 (0.0%) | **5/5 (100.0%)** |
| Replay verification rate | N/A | N/A | **5/5 (100.0%)** |
| `axe-core` strict WCAG rule passes/page | 15–21 (total 108) | 18–24 (total 124) | N/A |
| 100-option combobox quotienting (`combobox-clean`) | N/A | N/A | **7 canonical states** / 104 concrete (**14.86x**, 4.1 s, 0 FP) |
| 100-option combobox quotienting (`combobox-broken`) | N/A | N/A | **8 canonical states** / 105 concrete (**13.13x**, 5.7 s, 2/2 bugs) |
| Total benchmark runtime (6 widgets) | 1.0 s | 1.4 s | 27.3 s (4.5 s/widget) |

- **Bugs Caught by `A11y-BBC` (and Missed by `axe-core` in Both Initial and Opened Modes):**
  - `WCAG_2_4_3_MODAL_FOCUS_ESCAPE` (`2.4.3` / `2.1.1`)
  - `WCAG_2_4_3_MODAL_FOCUS_RETURN` (`2.4.3`)
  - `WCAG_2_1_2_KEYBOARD_TRAP` (`2.1.2`, Tarjan SCC non-modal trap)
  - `WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT` (`4.1.2`, DOM + CDP `AXTree` verification)
  - `WCAG_2_4_11_FOCUS_OBSCURED` (`2.4.11`, 9-point CDP `DOM.getNodeForLocation` hit-testing)
- **Witness Soundness (`npm run verify:witnesses`):** 3/3 generated Playwright `.spec.ts` suites FAIL 5/5 against broken fixtures and PASS 5/5 when pointed at `-clean` counterparts.
- **Anti-Compliance-Washing:** Every emitted W3C EARL JSON-LD certificate sets `partialScopeVerificationOnly: true`, records exact `exploredBounds`, and emits mandatory `earl:cantTell` entries for human-judgment WCAG criteria (`1.1.1`, `2.4.6`, `3.3.2`).

### Live-Web Read-Only Stress Test Results (`npm run live-scan`, 6 Public Pages)

- **Bounds & Policy:** `maxStates=40`, `maxDepth=16`, `maxTransitions=160`; read-only public pages, strict GET RAM cache, zero form submissions, zero CAPTCHA/login bypasses (initial candidate `praha.eu` served a human-verification CAPTCHA gate and was skipped/replaced with open `dia.gov.cz` and `commission.europa.eu`).
- **Precision on W3C APG Reference Pages:** **0 false positives** across `w3c-apg-dialog` (40 states / 44 nodes) and `w3c-apg-combobox` (40 states / 44 nodes).
- **Precision on Czech Public Portals:** **0 false positives** across `dia.gov.cz` (26 states, transient CookieScript JS fade-out cleanly rejected by 500ms replay persistence check), `designsystem.gov.cz/komponenty/dialog` (33 states), and `portal.gov.cz` (23 states).
- **Real Live Bug Caught Where `axe-core` Found 0 Violations:**
  - **Target:** `https://commission.europa.eu/index_en` (European Commission official homepage)
  - **`axe-core` (strict WCAG 2.0–2.2 AA):** **0 violations** (30 passes, 1 incomplete)
  - **`A11y-BBC`:** **1 replay-verified defect** — `WCAG_2_4_3_MODAL_FOCUS_RETURN` via 3-keystroke witness `Shift+Tab -> Enter -> Escape` (closing the floating "Share feedback" modal jumps focus to header search input `#edit-keys` instead of returning to trigger button).
  - **Reproducible Standalone Witness:** `artifacts/live-witnesses/eu-commission-portal.a11y-bbc.spec.ts` (confirmed failing with exact WCAG 2.4.3 assertion via `npx playwright test`).
  - **Full Live Report:** `artifacts/live-scan-report.md` and `artifacts/live-scan-results.json`.

---

## 4. Architecture Building Blocks (Already Built vs. Grant Roadmap)

- **Built in `v0.1.0` Spike:**
  - Playwright + CDP snapshotter (`DOM.enable`, `Accessibility.enable`, CSS compositor freeze + 2-rAF settling)
  - Effective Focus ($f_{\text{eff}}$) resolving `document.activeElement` + `aria-activedescendant` against DOM & `AXTree`
  - 4-class Data-Symmetry Collection Quotienting (`{FIRST, INTERIOR, LAST, NONE} x {disabled, selected}`)
  - 9-point CDP `DOM.getNodeForLocation` occlusion check (`WCAG 2.4.11`)
  - MIT finite-trace Safety-$\text{LTL}_f$ progression monitor + Tarjan SCC keyboard-trap detector
  - Clean-context replay verification + W3C EARL JSON-LD + standalone Playwright `.spec.ts` emitter + CLI (`a11y-bbc <url>`)
- **Planned Grant Milestones:**
  - Expanded APG pattern suite (Menu, Tabs, Tree, Grid, Disclosure, Live-Region `4.1.3` timing race)
  - Cross-origin OOPIF piercing (`Target.setAutoAttach`) + Z3 translucent `2.4.11` & WCAG `1.4.11` / `2.4.7` focus-visible perimeter contrast delta
  - Optional `AALpy` TTT minimal Mealy state-graph learning (gated by 3-rollout determinism check)
  - Opt-in local 4-bit GUI-grounding VLM (`Qwen3-VL-8B` via `mlx-vlm` / local runtime) + `DOMDebugger.getEventListeners` + zero-egress causal click probe + `MutationObserver` Czech/EU validation toast detection
  - Paid blind & keyboard-only AT user validation (NVDA + VoiceOver) + `@guidepup/playwright` spoken-phrase cross-check

---

## 5. Milestone & EUR Budget Options

### Track A: EUR 25,000 (Target: March 3, 2027 — 6-Month Deterministic Core & Civic Pilot)

| Milestone | Scope & Verifiable Deliverable | Budget (EUR) |
| :--- | :--- | ---: |
| **M1: Deterministic Engine v0.5** | Expand to 10 WAI-ARIA APG patterns, add `4.1.3` live-region timing race, OOPIF piercing (`Target.setAutoAttach`), Z3 translucent `2.4.11` & `2.4.7` focus-visible delta; publish 200-mutation Set A benchmark (target >= 85% recall, >= 95% replay precision) | 6,000 |
| **M2: Standards, CLI & CI Plugin** | Production npm CLI, GitHub Actions / GitLab CI reusable workflow, full W3C EARL JSON-LD / ACT-Rules alignment, gated `AALpy` TTT Mealy minimizer | 5,500 |
| **M3: Cross-Modal Orphan & Toast Oracle** | Deterministic `DOMDebugger.getEventListeners` + zero-egress causal click probe + `MutationObserver` EU/Czech toast detector + opt-in local 4-bit VLM visual-orphan proposer | 5,500 |
| **M4: Blind AT User Validation** | Paid native blind & keyboard-only AT testing (NVDA + VoiceOver across 25 EU/Czech & US flows) + `@guidepup/playwright` spoken-phrase parity benchmark | 5,000 |
| **M5: Release & Upstream Pilots** | Public v1.0 release, documentation, upstream pilot integration with Czech `designsystem.gov.cz` and headless UI maintainers (`Radix` / `Ariakit` / `React Aria`) | 3,000 |
| **Total** | **All code MIT, datasets CC-BY-4.0, $0 marginal run cost** | **25,000** |

### Track B: EUR 40,000 (Target: May 3, 2027 — 9-Month Full Neuro-Symbolic v1.0 & EU Civic Benchmark)

| Milestone | Scope & Verifiable Deliverable | Budget (EUR) |
| :--- | :--- | ---: |
| **M1: Hardened Verification Core** | Full 12-pattern WAI-ARIA APG coverage, RTL/IME input alphabet, OOPIF cookie-banner piercing, Z3 translucent occlusion + `2.4.7` contrast delta, 200-mutation Set A benchmark | 8,500 |
| **M2: Zero-Hallucination Cross-Modal Oracle** | Local 4-bit open-weights VLM (`Qwen3-VL-8B`) layout-delta gate + `DOMDebugger` + ephemeral zero-egress causal click probe + multilingual/Czech `MutationObserver` toast oracle | 8,500 |
| **M3: Proof-Carrying CI & Model Minimization** | Standalone CLI, Playwright/Vitest/CI adapters, W3C EARL JSON-LD + ACT-Rules schema validation, deterministic 3-rollout `AALpy` TTT minimal Mealy exporter | 7,000 |
| **M4: Locked OOD Civic Benchmark & AT Study** | 30-portal Set B evaluation (15 EU/Czech public portals + 15 US ADA Title II portals), head-to-head vs `axe-core` & `A11yNavigator`, paid blind/keyboard AT user study (NVDA + VoiceOver + Orca) | 10,000 |
| **M5: Ecosystem Adoption & Handoff** | Upstream CI PRs & pilot templates for Czech DIA (`designsystem.gov.cz`), W3C ARIA-AT community group alignment, headless UI library regressions, open trace/EARL corpus | 6,000 |
| **Total** | **All code MIT, datasets CC-BY-4.0, $0 marginal run cost** | **40,000** |

---

## 6. NLnet OIS Form Field Prompts (Write in Your Own Voice)

- **Project Name & Short Abstract (~100 words):**
  - State the gap: static checkers see one frozen DOM; interactive keyboard/modal/occlusion bugs break real sites under EAA/WAD/ADA.
  - State the method: bounded symbolic state-space exploration over Chromium CDP + finite-trace Safety-$\text{LTL}_f$ + Tarjan SCC + 9-point hit-testing + replay-verified Playwright/EARL outputs.
  - Link directly to working open-source prototype repo + reproducible `npm run benchmark` numbers.
- **Technical Challenge & Why Existing Tools Fail:**
  - Contrast static DOM linters (`axe-core`: 0/5 on dynamic APG suite despite 15–24 passing rules/page), overlays (FTC enforcement), and non-deterministic cloud LLM browser agents (hallucinations + per-page API cost).
  - Explain how 4-class collection quotienting solves the 100-item combobox state-explosion trap (7 states vs 104 concrete states).
- **Ecosystem Fit & Prior Art:**
  - Explicitly distinguish from Igalia's browser-level WPT AAM work (complementary application-behavior layer above browsers).
  - Name target Day-91 users: Czech DIA (`designsystem.gov.cz`), headless UI libraries (`Radix UI`, `Ariakit`, `React Aria`), W3C ARIA-AT contributors.
- **Openness, Sustainability & Ethics:**
  - Confirm MIT license, zero proprietary APIs, `$0` marginal CI cost, read-only crawl policy, and mandatory `earl:cantTell` + `partialScopeVerificationOnly: true` to prevent compliance washing.
- **Requested Amount & Personal Track Record:**
  - Pick Track A (EUR 25k) or Track B (EUR 40k) based on submission date and realistic personal hours/week.
  - Summarize your own hands-on engineering background in frontend, accessibility, and systems tooling in plain first-person language.
