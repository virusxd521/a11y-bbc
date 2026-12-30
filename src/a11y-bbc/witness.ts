/**
 * Counterexample Replay Verification, W3C EARL JSON-LD Certificate Emitter,
 * and Standalone Executable Playwright (.spec.ts) Witness Emitter.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { dispatchKeyAction, isLocalhostUrl, resolveVerifyOptions } from './bfs-verifier.js';
import { COMPOSITOR_FREEZE_CSS, attachCdpSnapshotter } from './cdp-snapshot.js';
import { WCAG_SAFETY_SPECS, evaluateSafetySpecOnTrace } from './ltlf-monitor.js';
import {
  WCAG_CRITERIA_META,
  type A11yBbcResult,
  type ArtifactSummary,
  type CanonicalState,
  type KeyAction,
  type StatePredicates,
  type VerifyOptions,
  type Violation,
  type ViolationCode,
} from './types.js';

export interface ReplayVerificationOutcome {
  verified: boolean;
  reason?: string;
  replayedState?: CanonicalState;
}

/**
 * Opens a brand-new isolated Playwright BrowserContext + Page, replays
 * `violation.trace` key-by-key, and independently re-evaluates the exact WCAG
 * invariant via CDP to confirm `replayVerified: true`.
 */
export async function replayAndVerifyViolation(
  browser: Browser,
  url: string,
  violation: Violation,
  options?: VerifyOptions,
): Promise<ReplayVerificationOutcome> {
  const opts = resolveVerifyOptions(options);
  const context = await browser.newContext({ viewport: opts.viewport });
  const page = await context.newPage();
  const externalTarget = !isLocalhostUrl(url);
  if (externalTarget) {
    await page.route('**/*', async (route) => {
      const m = route.request().method().toUpperCase();
      if (m !== 'GET' && m !== 'HEAD') {
        await route.abort('blockedbyclient');
        return;
      }
      await route.continue();
    });
  }
  const snapshotter = await attachCdpSnapshotter(page);

  try {
    await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: opts.actionTimeoutMs,
    });
    await page.waitForLoadState('load', { timeout: externalTarget ? 6000 : 1500 }).catch(() => {});
    if (externalTarget) {
      await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
    }
    await snapshotter.ensureCompositorFreeze();
    await snapshotter.settleFrames(externalTarget ? Math.max(4, opts.settleFrames) : opts.settleFrames);

    let invokerDomPath: string | null = null;
    let invokerSelector: string | null = null;

    const firstState = await snapshotter.captureSnapshot({
      invokerDomPath: null,
      invokerSelector: null,
    });
    const firstPredicates: StatePredicates = {
      ...firstState.predicates,
      focusInsideModal:
        firstState.modal.modalOpen && firstState.focus.activeElement.isBody
          ? true
          : firstState.predicates.focusInsideModal,
    };
    const valuations: StatePredicates[] = [firstPredicates];
    let currentState = firstState;

    for (const key of violation.trace) {
      const prevState = currentState;
      const prevModalOpen = prevState.modal.modalOpen;
      const nextInvokerCandidate: {
        invokerDomPath: string | null;
        invokerSelector: string | null;
      } = prevModalOpen
        ? { invokerDomPath, invokerSelector }
        : {
            invokerDomPath: prevState.focus.activeElement.isBody
              ? null
              : prevState.focus.activeElement.domPath,
            invokerSelector: prevState.focus.activeElement.isBody
              ? null
              : prevState.focus.activeElement.selector,
          };

      await dispatchKeyAction(page, key);
      await snapshotter.settleFrames(opts.settleFrames);

      currentState = await snapshotter.captureSnapshot(nextInvokerCandidate);

      let predicates: StatePredicates = {
        ...currentState.predicates,
        focusOnInvoker:
          prevModalOpen && !currentState.modal.modalOpen
            ? invokerDomPath === null
              ? true
              : !currentState.focus.activeElement.isBody &&
                currentState.focus.activeElement.domPath === invokerDomPath
            : currentState.predicates.focusOnInvoker,
      };

      // Persistence check for WCAG 2.4.11: confirm occlusion persists after 500ms so
      // transient JS setInterval fade-out dismissals (unaffected by CSS freeze) are rejected.
      if (
        violation.code === 'WCAG_2_4_11_FOCUS_OBSCURED' &&
        predicates.hasFocusedInteractiveElement &&
        !(predicates.modalOpen && !predicates.focusInsideModal) &&
        predicates.focusFullyObscured
      ) {
        await page.waitForTimeout(500);
        await snapshotter.settleFrames(opts.settleFrames);
        currentState = await snapshotter.captureSnapshot(nextInvokerCandidate);
        predicates = {
          ...currentState.predicates,
          focusOnInvoker:
            prevModalOpen && !currentState.modal.modalOpen
              ? invokerDomPath === null
                ? true
                : !currentState.focus.activeElement.isBody &&
                  currentState.focus.activeElement.domPath === invokerDomPath
              : currentState.predicates.focusOnInvoker,
        };
      }
      valuations.push(predicates);

      if (!prevModalOpen && currentState.modal.modalOpen) {
        invokerDomPath = nextInvokerCandidate.invokerDomPath;
        invokerSelector = nextInvokerCandidate.invokerSelector;
      } else if (!currentState.modal.modalOpen) {
        invokerDomPath = null;
        invokerSelector = null;
      }
    }

    // Special structural trap replay check for WCAG 2.1.2
    if (violation.code === 'WCAG_2_1_2_KEYBOARD_TRAP') {
      if (currentState.modal.modalOpen || currentState.focus.activeElement.isBody) {
        violation.replayVerified = false;
        violation.replayError = 'Replay entry state is modal or document.body.';
        return { verified: false, reason: violation.replayError, replayedState: currentState };
      }

      if (!currentState.pageHasFocusableOutsideWidget) {
        violation.replayVerified = false;
        violation.replayError = 'No focusable controls exist outside widget container.';
        return { verified: false, reason: violation.replayError, replayedState: currentState };
      }

      const trappedContainer =
        currentState.focus.activeElement.widgetContainerDomPath ??
        currentState.focus.activeElement.domPath;

      const staysInsideContainer = (st: CanonicalState): boolean => {
        if (st.focus.activeElement.isBody || st.modal.modalOpen) return false;
        const container =
          st.focus.activeElement.widgetContainerDomPath ?? st.focus.activeElement.domPath;
        return container === trappedContainer;
      };

      const maxProbeSteps = 12;
      const attemptKeys: Array<{ key: KeyAction; steps: number }> = [
        { key: 'Tab', steps: maxProbeSteps },
        { key: 'Shift+Tab', steps: maxProbeSteps },
        { key: 'Escape', steps: 2 },
      ];

      for (const probe of attemptKeys) {
        // Reload fresh to entry state for each independent exit strategy
        await page.goto(url, {
          waitUntil: 'domcontentloaded',
          timeout: opts.actionTimeoutMs,
        });
        await page.waitForLoadState('load', { timeout: externalTarget ? 6000 : 1500 }).catch(() => {});
        if (externalTarget) {
          await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
        }
        await snapshotter.ensureCompositorFreeze();
        await snapshotter.settleFrames(externalTarget ? Math.max(4, opts.settleFrames) : opts.settleFrames);
        for (const k of violation.trace) {
          await dispatchKeyAction(page, k);
          await snapshotter.settleFrames(1);
        }
        await snapshotter.settleFrames(opts.settleFrames);

        for (let step = 0; step < probe.steps; step += 1) {
          await dispatchKeyAction(page, probe.key);
          await snapshotter.settleFrames(opts.settleFrames);
          const after = await snapshotter.captureSnapshot({
            invokerDomPath: null,
            invokerSelector: null,
          });
          if (!staysInsideContainer(after)) {
            violation.replayVerified = false;
            violation.replayError = `Escaped widget on ${probe.key} step ${step + 1} to ${after.focus.activeElement.selector}.`;
            return { verified: false, reason: violation.replayError, replayedState: after };
          }
        }
      }

      violation.replayVerified = true;
      violation.replayError = undefined;
      return { verified: true, replayedState: currentState };
    }

    // Safety-LTL_f replay verification for the 4 temporal/cross-modal safety criteria
    const spec = WCAG_SAFETY_SPECS.find((s) => s.code === violation.code);
    if (!spec) {
      violation.replayVerified = false;
      violation.replayError = `Unknown safety specification code: ${violation.code}`;
      return { verified: false, reason: violation.replayError, replayedState: currentState };
    }

    const check = evaluateSafetySpecOnTrace(spec, valuations);
    if (check.violated) {
      violation.replayVerified = true;
      violation.replayError = undefined;
      return { verified: true, replayedState: currentState };
    }

    violation.replayVerified = false;
    violation.replayError = `Safety-LTL_f spec ${spec.formulaText} held on fresh replay.`;
    return { verified: false, reason: violation.replayError, replayedState: currentState };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    violation.replayVerified = false;
    violation.replayError = `Replay threw error: ${msg}`;
    return { verified: false, reason: violation.replayError };
  } finally {
    await snapshotter.detach();
    await context.close();
  }
}

interface CheckedCriterionGroup {
  criterionId: string;
  criterionNumber: string;
  level: 'A' | 'AA';
  title: string;
  url: string;
  codes: ViolationCode[];
}

const CHECKED_CRITERIA_GROUPS: readonly CheckedCriterionGroup[] = [
  {
    criterionId: 'wcag:no-keyboard-trap',
    criterionNumber: '2.1.2',
    level: 'A',
    title: 'No Keyboard Trap',
    url: 'https://www.w3.org/TR/WCAG22/#no-keyboard-trap',
    codes: ['WCAG_2_1_2_KEYBOARD_TRAP'],
  },
  {
    criterionId: 'wcag:focus-order',
    criterionNumber: '2.4.3',
    level: 'A',
    title: 'Focus Order (Modal Containment & Focus Return)',
    url: 'https://www.w3.org/TR/WCAG22/#focus-order',
    codes: ['WCAG_2_4_3_MODAL_FOCUS_ESCAPE', 'WCAG_2_4_3_MODAL_FOCUS_RETURN'],
  },
  {
    criterionId: 'wcag:name-role-value',
    criterionNumber: '4.1.2',
    level: 'A',
    title: 'Name, Role, Value (ActiveDescendant AXTree Integrity)',
    url: 'https://www.w3.org/TR/WCAG22/#name-role-value',
    codes: ['WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT'],
  },
  {
    criterionId: 'wcag:focus-not-obscured-minimum',
    criterionNumber: '2.4.11',
    level: 'AA',
    title: 'Focus Not Obscured (Minimum)',
    url: 'https://www.w3.org/TR/WCAG22/#focus-not-obscured-minimum',
    codes: ['WCAG_2_4_11_FOCUS_OBSCURED'],
  },
];

const MANDATORY_CANT_TELL_CRITERIA = [
  {
    criterionId: 'wcag:non-text-content',
    criterionNumber: '1.1.1',
    level: 'A',
    title: 'Non-text Content (Alt-text semantic quality)',
    url: 'https://www.w3.org/TR/WCAG22/#non-text-content',
    reason:
      'Evaluating whether text alternatives faithfully convey equivalent purpose and meaning requires human judgment and cannot be certified automatically.',
  },
  {
    criterionId: 'wcag:headings-and-labels',
    criterionNumber: '2.4.6',
    level: 'AA',
    title: 'Headings and Labels (Semantic clarity & descriptiveness)',
    url: 'https://www.w3.org/TR/WCAG22/#headings-and-labels',
    reason:
      'Judging whether headings and labels clearly describe their topic or purpose in domain context requires human evaluation.',
  },
  {
    criterionId: 'wcag:labels-or-instructions',
    criterionNumber: '3.3.2',
    level: 'A',
    title: 'Labels or Instructions (Comprehension adequacy)',
    url: 'https://www.w3.org/TR/WCAG22/#labels-or-instructions',
    reason:
      'Determining whether user instructions are clear and sufficient for real users requires human/AT evaluation.',
  },
] as const;

/**
 * Builds and writes a standards-compliant W3C EARL 1.0 JSON-LD certificate
 * with explicit exploration bounds, `partialScopeVerificationOnly: true`,
 * replay-verified assertions, and mandatory `earl:cantTell` anti-washing entries.
 */
export async function emitEarlCertificate(
  fixtureId: string,
  result: A11yBbcResult,
  outDir: string,
): Promise<string> {
  const earlDir = join(outDir, 'earl');
  await mkdir(earlDir, { recursive: true });
  const earlPath = join(earlDir, `${fixtureId}.earl.jsonld`);

  const generatedAt = new Date().toISOString();
  const verifiedViolations = result.violations.filter((v) => v.replayVerified !== false);

  const assertions: Array<Record<string, unknown>> = [];

  for (const group of CHECKED_CRITERIA_GROUPS) {
    const matching = verifiedViolations.filter((v) => group.codes.includes(v.code));
    if (matching.length > 0) {
      for (const v of matching) {
        assertions.push({
          '@type': 'earl:Assertion',
          'earl:assertedBy': '#a11y-bbc-assertor',
          'earl:subject': '#test-subject',
          'earl:test': {
            '@id': group.criterionId,
            'dct:identifier': `WCAG-${group.criterionNumber}`,
            'dct:title': `${v.wcagTitle} (WCAG ${v.wcagCriterion} Level ${v.wcagLevel})`,
            'dct:source': group.url,
          },
          'earl:mode': 'earl:automatic',
          'earl:result': {
            '@type': 'earl:TestResult',
            'earl:outcome': 'earl:failed',
            'dct:date': generatedAt,
            'dct:description': v.message,
            'a11ybbc:violationCode': v.code,
            'a11ybbc:replayVerified': Boolean(v.replayVerified),
            'a11ybbc:witnessTrace': v.trace,
            'a11ybbc:cdpEvidence': v.evidence,
          },
        });
      }
    } else {
      assertions.push({
        '@type': 'earl:Assertion',
        'earl:assertedBy': '#a11y-bbc-assertor',
        'earl:subject': '#test-subject',
        'earl:test': {
          '@id': group.criterionId,
          'dct:identifier': `WCAG-${group.criterionNumber}`,
          'dct:title': `${group.title} (WCAG ${group.criterionNumber} Level ${group.level})`,
          'dct:source': group.url,
        },
        'earl:mode': 'earl:automatic',
        'earl:result': {
          '@type': 'earl:TestResult',
          'earl:outcome': 'earl:passed',
          'dct:date': generatedAt,
          'dct:description': `No violation observed within bounded symbolic exploration (exploredStates=${result.stats.exploredStates}/${result.bounds.maxStates}, maxDepth=${result.stats.maxDepthReached}/${result.bounds.maxDepth}, transitions=${result.stats.totalTransitions}/${result.bounds.maxTransitions}).`,
        },
      });
    }
  }

  // Mandatory anti-compliance-washing earl:cantTell entries for human-judgment criteria
  for (const item of MANDATORY_CANT_TELL_CRITERIA) {
    assertions.push({
      '@type': 'earl:Assertion',
      'earl:assertedBy': '#a11y-bbc-assertor',
      'earl:subject': '#test-subject',
      'earl:test': {
        '@id': item.criterionId,
        'dct:identifier': `WCAG-${item.criterionNumber}`,
        'dct:title': `${item.title} (WCAG ${item.criterionNumber} Level ${item.level})`,
        'dct:source': item.url,
      },
      'earl:mode': 'earl:automatic',
      'earl:result': {
        '@type': 'earl:TestResult',
        'earl:outcome': 'earl:cantTell',
        'dct:date': generatedAt,
        'dct:description': item.reason,
      },
    });
  }

  const document = {
    '@context': {
      earl: 'http://www.w3.org/ns/earl#',
      dct: 'http://purl.org/dc/terms/',
      doap: 'http://usefulinc.com/ns/doap#',
      wcag: 'https://www.w3.org/TR/WCAG22/#',
      a11ybbc: 'https://a11y-bbc.org/ns#',
    },
    '@type': 'earl:EvaluationReport',
    'dct:title': `A11y-BBC Verification Certificate: ${fixtureId}`,
    'dct:date': generatedAt,
    partialScopeVerificationOnly: true,
    'a11ybbc:partialScopeVerificationOnly': true,
    exploredBounds: {
      maxStates: result.bounds.maxStates,
      maxDepth: result.bounds.maxDepth,
      maxTransitions: result.bounds.maxTransitions,
      exploredStates: result.stats.exploredStates,
      rawDistinctConcreteNodes: result.stats.rawDistinctConcreteNodes,
      collectionItemsAbstracted: result.stats.collectionItemsAbstracted,
      quotientCompressionRatio: result.stats.quotientCompressionRatio,
      totalTransitions: result.stats.totalTransitions,
      maxDepthReached: result.stats.maxDepthReached,
      budgetExhausted: result.stats.budgetExhausted,
    },
    'earl:Assertor': {
      '@id': '#a11y-bbc-assertor',
      '@type': ['earl:Assertor', 'earl:Software'],
      'doap:name': 'A11y-BBC Deterministic Bounded Model Checker',
      'doap:release': {
        '@type': 'doap:Version',
        'doap:revision': '0.1.0-week1',
      },
      'dct:description':
        'Bounded symbolic keyboard/ARIA state-space verifier using Effective Focus, 4-class Collection Quotienting, 9-point CDP DOM.getNodeForLocation occlusion checks, Safety-LTL_f progression, and Tarjan SCC trap detection.',
    },
    'earl:TestSubject': {
      '@id': '#test-subject',
      '@type': 'earl:TestSubject',
      'dct:identifier': fixtureId,
      'dct:source': result.url,
      'dct:date': generatedAt,
    },
    assertions,
  };

  await writeFile(earlPath, `${JSON.stringify(document, null, 2)}\n`, 'utf-8');
  return earlPath;
}

/**
 * Emits a standalone executable `@playwright/test` `.spec.ts` witness file for
 * all replay-verified violations on a fixture.
 *
 * The generated test is 100% generic (zero hardcoded element IDs or widget classes):
 * it navigates to `targetUrl` (parameterized via A11Y_BBC_TARGET_URL / A11Y_BBC_BASE_URL),
 * replays the exact witness keystroke trace, and asserts the WCAG invariant directly
 * via DOM + CDP so it FAILS on the broken page and PASSES when pointed at a fixed page.
 */
export async function emitPlaywrightWitness(
  fixtureId: string,
  url: string,
  verifiedViolations: readonly Violation[],
  outDir: string,
): Promise<string | null> {
  if (verifiedViolations.length === 0) {
    return null;
  }

  const witnessDir = join(outDir, 'witnesses');
  await mkdir(witnessDir, { recursive: true });
  const witnessPath = join(witnessDir, `${fixtureId}.a11y-bbc.spec.ts`);

  const parsed = new URL(url);
  const isLocalhost = isLocalhostUrl(url);
  const parsedPath = `${parsed.pathname}${parsed.search}`;

  const testBlocks = verifiedViolations.map((v) => generateTestBlockForViolation(v)).join('\n\n');

  const source = `/**
 * Auto-generated A11y-BBC Replay-Verified Regression Witness.
 * Fixture: ${fixtureId}
 * Verified Violations: ${verifiedViolations.map((v) => v.code).join(', ')}
 *
 * This test asserts generic WAI-ARIA / WCAG invariants along the minimal counterexample
 * keystroke trace. It FAILS while the defect is present and PASSES once fixed.
 */

import { expect, test, type CDPSession, type Page } from '@playwright/test';

const VERIFIED_URL = ${JSON.stringify(url)};
const IS_LOCALHOST_URL = ${JSON.stringify(isLocalhost)};
const VERIFIED_PATHNAME = ${JSON.stringify(parsedPath)};
const COMPOSITOR_FREEZE_CSS = ${JSON.stringify(COMPOSITOR_FREEZE_CSS)};

function resolveTargetUrl(baseURL?: string): string {
  if (process.env.A11Y_BBC_TARGET_URL) {
    return process.env.A11Y_BBC_TARGET_URL;
  }
  if (!IS_LOCALHOST_URL) {
    return VERIFIED_URL;
  }
  const baseUrl = process.env.A11Y_BBC_BASE_URL ?? baseURL ?? 'http://127.0.0.1:4173';
  return \`\${baseUrl.replace(/\\/$/, '')}\${VERIFIED_PATHNAME}\`;
}

async function preparePage(page: Page, targetUrl: string): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 720 });
  if (!IS_LOCALHOST_URL) {
    await page.route('**/*', async (route) => {
      const m = route.request().method().toUpperCase();
      if (m !== 'GET' && m !== 'HEAD') {
        await route.abort('blockedbyclient');
        return;
      }
      await route.continue();
    });
  }
  await page.addInitScript(\`(() => {
    const inject = () => {
      if (document.getElementById('__a11y_bbc_compositor_freeze__')) return;
      const style = document.createElement('style');
      style.id = '__a11y_bbc_compositor_freeze__';
      style.textContent = \${JSON.stringify(COMPOSITOR_FREEZE_CSS)};
      (document.head || document.documentElement).appendChild(style);
    };
    if (document.documentElement) inject();
    else document.addEventListener('DOMContentLoaded', inject, { once: true });
  })()\`);
  await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForLoadState('load', { timeout: IS_LOCALHOST_URL ? 1500 : 6000 }).catch(() => {});
  if (!IS_LOCALHOST_URL) {
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
  }
  await settleTwoFrames(page);
}

async function settleTwoFrames(page: Page): Promise<void> {
  await page.evaluate(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))',
  );
}

async function pressTraceKey(page: Page, key: string): Promise<void> {
  await page.keyboard.press(key);
  await settleTwoFrames(page);
}

interface GenericModalAndFocusSnapshot {
  isBody: boolean;
  activeDomPath: string;
  activeSelector: string;
  widgetContainerDomPath: string | null;
  pageHasFocusableOutsideWidget: boolean;
  modalOpen: boolean;
  modalSelector: string | null;
  focusInsideModal: boolean;
  ariaActiveDescendant: string;
  activeDescendantDomValid: boolean;
  activeDescendantDomReason: string | null;
  hasFocusedInteractive: boolean;
  targetRect: { x: number; y: number; width: number; height: number };
  targetInViewport: boolean;
  scroll: { x: number; y: number };
  viewport: { width: number; height: number };
}

async function inspectGenericState(page: Page): Promise<GenericModalAndFocusSnapshot> {
  return page.evaluate(\`(() => {
    const WIDGET_ROLES = new Set([
      'toolbar', 'tablist', 'menu', 'menubar', 'listbox', 'tree',
      'grid', 'treegrid', 'radiogroup', 'combobox', 'dialog', 'alertdialog',
    ]);
    const getDomPath = (el) => {
      if (!el) return 'null';
      if (el === document.body) return 'body';
      if (el === document.documentElement) return 'html';
      const parts = [];
      let cur = el;
      while (cur && cur !== document.documentElement) {
        const tag = cur.tagName.toLowerCase();
        const parent = cur.parentElement;
        if (parent) {
          let idx = 1;
          let sib = cur.previousElementSibling;
          while (sib) {
            if (sib.tagName === cur.tagName) idx += 1;
            sib = sib.previousElementSibling;
          }
          parts.unshift(tag + ':nth-of-type(' + idx + ')');
        } else {
          parts.unshift(tag);
        }
        cur = parent;
      }
      return parts.join(' > ');
    };
    const isHidden = (el) => {
      let cur = el;
      while (cur) {
        if (cur.hasAttribute('hidden') || cur.hasAttribute('inert')) return true;
        const st = getComputedStyle(cur);
        if (st.display === 'none' || st.visibility === 'hidden') return true;
        cur = cur.parentElement;
      }
      return false;
    };
    const hasAriaHidden = (el) => {
      let cur = el;
      while (cur) {
        if (cur.getAttribute('aria-hidden') === 'true') return true;
        cur = cur.parentElement;
      }
      return false;
    };

    const active = document.activeElement ?? document.body;
    const isBody = !active || active === document.body || active === document.documentElement;
    const activeSelector =
      !isBody && active.id && document.querySelectorAll('#' + CSS.escape(active.id)).length === 1
        ? '#' + active.id
        : getDomPath(active);

    let widgetContainer = null;
    if (!isBody) {
      let cur = active;
      while (cur && cur !== document.body) {
        const role = (cur.getAttribute('role') || '').trim().toLowerCase().split(/\\\\s+/)[0];
        if (WIDGET_ROLES.has(role) || cur.tagName === 'DIALOG') {
          widgetContainer = cur;
          break;
        }
        cur = cur.parentElement;
      }
    }

    const tabbable = Array.from(
      document.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => {
      if (isHidden(el) || el.getAttribute('aria-disabled') === 'true') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const scope = widgetContainer ?? (isBody ? null : active);
    const pageHasFocusableOutsideWidget =
      scope === null ? tabbable.length > 0 : tabbable.some((el) => !scope.contains(el));

    const modals = Array.from(
      document.querySelectorAll(
        '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], dialog',
      ),
    ).filter((el) => {
      if (el.tagName === 'DIALOG') {
        let isModal = false;
        try { isModal = el.matches('dialog:modal'); } catch { isModal = false; }
        if (!isModal && !(el.getAttribute('aria-modal') === 'true' && el.hasAttribute('open'))) {
          return false;
        }
      }
      if (isHidden(el) || hasAriaHidden(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const openModal = modals.length > 0 ? modals[modals.length - 1] : null;

    const adId = (!isBody ? active.getAttribute('aria-activedescendant') : null)?.trim() ?? '';
    let adEl = null;
    let activeDescendantDomValid = true;
    let activeDescendantDomReason = null;
    if (adId.length > 0) {
      adEl = document.getElementById(adId);
      if (!adEl) {
        activeDescendantDomValid = false;
        activeDescendantDomReason = 'DANGLING_ID';
      } else if (!adEl.isConnected) {
        activeDescendantDomValid = false;
        activeDescendantDomReason = 'DISCONNECTED';
      } else if (hasAriaHidden(adEl)) {
        activeDescendantDomValid = false;
        activeDescendantDomReason = 'ARIA_HIDDEN';
      } else if (isHidden(adEl)) {
        activeDescendantDomValid = false;
        activeDescendantDomReason = 'DISPLAY_NONE_OR_HIDDEN';
      }
    }

    const target = adId.length > 0 && activeDescendantDomValid && adEl ? adEl : active;
    let r = target.getBoundingClientRect();
    if (target.getClientRects) {
      const rects = Array.from(target.getClientRects()).filter((cr) => cr.width > 2 && cr.height > 2);
      if (rects.length > 1) {
        rects.sort((a, b) => b.width * b.height - a.width * a.height);
        r = rects[0];
      }
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let visLeft = Math.max(0, r.left);
    let visRight = Math.min(vw, r.right);
    let visTop = Math.max(0, r.top);
    let visBottom = Math.min(vh, r.bottom);
    let visuallyHiddenOrClipped = r.width <= 2 || r.height <= 2;
    let effectiveOpacity = 1;
    let cCur = target;
    while (cCur && cCur !== document.documentElement) {
      const st = getComputedStyle(cCur);
      if (st.display === 'none' || st.visibility === 'hidden') { visuallyHiddenOrClipped = true; break; }
      const op = parseFloat(st.opacity);
      if (!Number.isNaN(op)) effectiveOpacity *= op;
      if (cCur === target && st.pointerEvents === 'none') visuallyHiddenOrClipped = true;
      if (st.clip && st.clip !== 'auto') {
        const cm = st.clip.match(/rect\\\\(([^)]+)\\\\)/i);
        if (cm) {
          const vals = cm[1].split(/[,\\\\s]+/).map((v) => parseFloat(v));
          if (vals.length === 4 && vals.every((n) => !Number.isNaN(n)) && (vals[1] - vals[3] <= 2 || vals[2] - vals[0] <= 2)) {
            visuallyHiddenOrClipped = true;
          }
        }
      }
      if (st.clipPath && st.clipPath !== 'none' && /inset\\\\(\\\\s*(50|100)%|circle\\\\(\\\\s*0(?:px|%|\\\\s|\\\\))/i.test(st.clipPath)) {
        visuallyHiddenOrClipped = true;
      }
      if (cCur !== target && cCur !== document.body) {
        const cx = st.overflowX === 'hidden' || st.overflowX === 'clip' || st.overflowX === 'scroll' || st.overflowX === 'auto';
        const cy = st.overflowY === 'hidden' || st.overflowY === 'clip' || st.overflowY === 'scroll' || st.overflowY === 'auto';
        if (cx || cy) {
          const cr = cCur.getBoundingClientRect();
          if (cx) { visLeft = Math.max(visLeft, cr.left); visRight = Math.min(visRight, cr.right); }
          if (cy) { visTop = Math.max(visTop, cr.top); visBottom = Math.min(visBottom, cr.bottom); }
        }
      }
      cCur = cCur.parentElement;
    }
    if (effectiveOpacity <= 0.05 || visRight - visLeft <= 2 || visBottom - visTop <= 2) {
      visuallyHiddenOrClipped = true;
    }
    const targetInViewport = !visuallyHiddenOrClipped && r.width > 2 && r.height > 2 && visRight - visLeft > 2 && visBottom - visTop > 2;

    return {
      isBody,
      activeDomPath: getDomPath(active),
      activeSelector,
      widgetContainerDomPath: widgetContainer ? getDomPath(widgetContainer) : null,
      pageHasFocusableOutsideWidget,
      modalOpen: openModal !== null,
      modalSelector: openModal ? getDomPath(openModal) : null,
      focusInsideModal: openModal !== null && !isBody && openModal.contains(active),
      ariaActiveDescendant: adId,
      activeDescendantDomValid,
      activeDescendantDomReason,
      hasFocusedInteractive: !isBody && !visuallyHiddenOrClipped && r.width > 2 && r.height > 2,
      targetRect: { x: r.left, y: r.top, width: r.width, height: r.height },
      targetInViewport,
      scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
      viewport: { width: vw, height: vh },
    };
  })()\`) as Promise<GenericModalAndFocusSnapshot>;
}

async function checkActiveDescendantInAxTree(cdp: CDPSession): Promise<{ valid: boolean; reason?: string }> {
  const objectGroup = 'witness-ad';
  try {
    const evalRes = (await cdp.send('Runtime.evaluate', {
      expression: \`(() => {
        const active = document.activeElement;
        const id = (active?.getAttribute?.('aria-activedescendant') || '').trim();
        return id ? document.getElementById(id) : null;
      })()\`,
      objectGroup,
      returnByValue: false,
    })) as { result?: { objectId?: string } };
    if (!evalRes.result?.objectId) return { valid: false, reason: 'DANGLING_ID' };
    const desc = (await cdp.send('DOM.describeNode', {
      objectId: evalRes.result.objectId,
      depth: 0,
    })) as { node?: { backendNodeId?: number } };
    const backendId = desc.node?.backendNodeId;
    if (typeof backendId !== 'number') return { valid: false, reason: 'NOT_IN_AXTREE' };
    const axTree = (await cdp.send('Accessibility.getFullAXTree')) as {
      nodes: Array<{ backendDOMNodeId?: number; ignored: boolean; role?: { value?: string } }>;
    };
    const match = axTree.nodes.find(
      (n) =>
        n.backendDOMNodeId === backendId &&
        n.role?.value !== 'StaticText' &&
        n.role?.value !== 'InlineTextBox',
    );
    if (!match) return { valid: false, reason: 'NOT_IN_AXTREE' };
    if (match.ignored || match.role?.value === 'Ignored' || match.role?.value === 'none') {
      return { valid: false, reason: 'AX_IGNORED' };
    }
    return { valid: true };
  } finally {
    await cdp.send('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
  }
}

async function checkNinePointFullyObscured(
  cdp: CDPSession,
  rect: { x: number; y: number; width: number; height: number },
  scroll: { x: number; y: number },
  viewport: { width: number; height: number },
): Promise<{ fullyObscured: boolean; obscuredPoints: number }> {
  const objectGroup = 'witness-occ';
  try {
    const evalRes = (await cdp.send('Runtime.evaluate', {
      expression: \`(() => {
        const active = document.activeElement;
        if (!active) return null;
        const id = (active.getAttribute('aria-activedescendant') || '').trim();
        if (id) {
          const t = document.getElementById(id);
          if (t && t.isConnected) return t;
        }
        return active;
      })()\`,
      objectGroup,
      returnByValue: false,
    })) as { result?: { objectId?: string } };
    const targetObjId = evalRes.result?.objectId;
    if (!targetObjId) return { fullyObscured: false, obscuredPoints: 0 };

    const desc = (await cdp.send('DOM.describeNode', {
      objectId: targetObjId,
      depth: 0,
    })) as { node?: { backendNodeId?: number } };
    const targetBackendId = desc.node?.backendNodeId;
    if (typeof targetBackendId !== 'number') return { fullyObscured: false, obscuredPoints: 0 };

    let obscuredPoints = 0;
    const fractions = [0.15, 0.5, 0.85];
    for (const fy of fractions) {
      for (const fx of fractions) {
        const vx = Math.max(0, Math.min(viewport.width - 1, Math.round(rect.x + rect.width * fx)));
        const vy = Math.max(0, Math.min(viewport.height - 1, Math.round(rect.y + rect.height * fy)));
        const x = Math.round(vx + scroll.x);
        const y = Math.round(vy + scroll.y);
        const loc = (await cdp.send('DOM.getNodeForLocation', {
          x,
          y,
          includeUserAgentShadowDOM: true,
        })) as { backendNodeId?: number };
        if (!loc.backendNodeId || loc.backendNodeId === targetBackendId) continue;

        let hitObjId: string | null = null;
        try {
          const r = (await cdp.send('DOM.resolveNode', {
            backendNodeId: loc.backendNodeId,
            objectGroup,
          })) as { object?: { objectId?: string } };
          hitObjId = r.object?.objectId ?? null;
        } catch {
          const fallback = (await cdp.send('DOM.getNodeForLocation', {
            x,
            y,
            includeUserAgentShadowDOM: false,
          })) as { backendNodeId?: number };
          if (fallback.backendNodeId === targetBackendId) continue;
          if (fallback.backendNodeId) {
            const r2 = (await cdp.send('DOM.resolveNode', {
              backendNodeId: fallback.backendNodeId,
              objectGroup,
            })) as { object?: { objectId?: string } };
            hitObjId = r2.object?.objectId ?? null;
          }
        }
        if (!hitObjId) continue;

        const cls = (await cdp.send('Runtime.callFunctionOn', {
          objectId: hitObjId,
          arguments: [{ objectId: targetObjId }],
          returnByValue: true,
          functionDeclaration: \`function(targetEl) {
            const hitNode = this;
            const up = (n) => (n ? (n.parentNode || n.host || null) : null);
            let c = hitNode;
            while (c) { if (c === targetEl) return false; c = up(c); }
            const hitEl = hitNode.nodeType === 1 ? hitNode : hitNode.parentElement;
            if (!hitEl) return false;
            const lbl = hitEl.closest ? hitEl.closest('label') : null;
            if (lbl && (lbl.control === targetEl || (targetEl.id && lbl.htmlFor === targetEl.id))) return false;
            const ancestors = new Set();
            let t = targetEl;
            while (t) { ancestors.add(t); t = up(t); }
            if (ancestors.has(hitEl)) return false;
            let op = 1;
            let o = hitEl;
            while (o && o.nodeType === 1) {
              const st = getComputedStyle(o);
              if (st.display === 'none' || st.visibility === 'hidden') return false;
              op *= parseFloat(st.opacity || '1');
              o = o.parentElement;
            }
            if (op <= 0.05) return false;
            let w = hitEl;
            while (w && w.nodeType === 1 && !ancestors.has(w) && w !== document.body && w !== document.documentElement) {
              const st = getComputedStyle(w);
              const bg = st.backgroundColor;
              const m = bg && bg !== 'transparent' ? bg.match(/rgba?\\\\(([^)]+)\\\\)/i) : null;
              const parts = m ? m[1].split(/[,\\\\/\\\\s]+/).filter(Boolean) : [];
              const alpha = !m ? 0 : parts.length < 4 ? 1 : parseFloat(parts[3]);
              if (alpha > 0.05 || (st.backgroundImage && st.backgroundImage !== 'none')) return true;
              w = w.parentElement;
            }
            return hitNode.nodeType === 3 && (hitNode.textContent || '').trim().length > 0;
          }\`,
        })) as { result?: { value?: boolean } };

        if (cls.result?.value === true) {
          obscuredPoints += 1;
        }
      }
    }

    return { fullyObscured: obscuredPoints === 9, obscuredPoints };
  } finally {
    await cdp.send('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
  }
}

${testBlocks}
`;

  await writeFile(witnessPath, source, 'utf-8');
  return witnessPath;
}

function generateTestBlockForViolation(v: Violation): string {
  const meta = WCAG_CRITERIA_META[v.code];
  const traceJson = JSON.stringify(v.trace);
  const testName = `WCAG ${meta.criterion} (${v.code}): ${meta.title}`;

  switch (v.code) {
    case 'WCAG_2_4_3_MODAL_FOCUS_ESCAPE':
      return `test(${JSON.stringify(testName)}, async ({ page, baseURL }) => {
  const targetUrl = resolveTargetUrl(baseURL);
  await preparePage(page, targetUrl);
  const trace: string[] = ${traceJson};

  for (let i = 0; i < trace.length; i += 1) {
    await pressTraceKey(page, trace[i]);
    const st = await inspectGenericState(page);
    if (st.modalOpen) {
      expect(
        st.focusInsideModal,
        \`WCAG 2.4.3 Modal Focus Escape at step \${i + 1} (\${trace[i]}): focus escaped open modal to \${st.activeSelector}\`,
      ).toBe(true);
    }
  }
});`;

    case 'WCAG_2_4_3_MODAL_FOCUS_RETURN':
      return `test(${JSON.stringify(testName)}, async ({ page, baseURL }) => {
  const targetUrl = resolveTargetUrl(baseURL);
  await preparePage(page, targetUrl);
  const trace: string[] = ${traceJson};

  let prev = await inspectGenericState(page);
  let invokerDomPath: string | null = null;
  let invokerSelector: string | null = null;

  for (let i = 0; i < trace.length; i += 1) {
    await pressTraceKey(page, trace[i]);
    const curr = await inspectGenericState(page);

    if (!prev.modalOpen && curr.modalOpen && !prev.isBody) {
      invokerDomPath = prev.activeDomPath;
      invokerSelector = prev.activeSelector;
    } else if (prev.modalOpen && !curr.modalOpen && invokerDomPath) {
      expect(
        curr.activeDomPath,
        \`WCAG 2.4.3 Modal Focus Return at step \${i + 1} (\${trace[i]}): expected focus to return to invoker \${invokerSelector}, got \${curr.activeSelector}\`,
      ).toBe(invokerDomPath);
      invokerDomPath = null;
      invokerSelector = null;
    }
    prev = curr;
  }
});`;

    case 'WCAG_2_1_2_KEYBOARD_TRAP':
      return `test(${JSON.stringify(testName)}, async ({ page, baseURL }) => {
  const targetUrl = resolveTargetUrl(baseURL);
  const entryTrace: string[] = ${traceJson};

  await preparePage(page, targetUrl);
  for (const key of entryTrace) {
    await pressTraceKey(page, key);
  }
  const entered = await inspectGenericState(page);
  expect(entered.isBody, 'Expected entry trace to focus an interactive widget').toBe(false);
  expect(
    entered.pageHasFocusableOutsideWidget,
    'Expected other focusable controls outside the widget container',
  ).toBe(true);

  const container = entered.widgetContainerDomPath ?? entered.activeDomPath;
  const exitStrategies: Array<{ key: string; steps: number }> = [
    { key: 'Tab', steps: 12 },
    { key: 'Shift+Tab', steps: 12 },
    { key: 'Escape', steps: 2 },
  ];

  let escaped = false;
  for (const strategy of exitStrategies) {
    await preparePage(page, targetUrl);
    for (const key of entryTrace) {
      await pressTraceKey(page, key);
    }
    for (let s = 0; s < strategy.steps; s += 1) {
      await pressTraceKey(page, strategy.key);
      const after = await inspectGenericState(page);
      const afterContainer = after.widgetContainerDomPath ?? after.activeDomPath;
      if (after.isBody || afterContainer !== container) {
        escaped = true;
        break;
      }
    }
    if (escaped) break;
  }

  expect(
    escaped,
    \`WCAG 2.1.2 Keyboard Trap: focus could not exit widget container (\${container}) using Tab, Shift+Tab, or Escape\`,
  ).toBe(true);
});`;

    case 'WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT':
      return `test(${JSON.stringify(testName)}, async ({ page, baseURL }) => {
  const targetUrl = resolveTargetUrl(baseURL);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('Accessibility.enable');
  try {
    await preparePage(page, targetUrl);
    const trace: string[] = ${traceJson};

    for (let i = 0; i < trace.length; i += 1) {
      await pressTraceKey(page, trace[i]);
      const st = await inspectGenericState(page);
      if (st.ariaActiveDescendant.length > 0) {
        expect(
          st.activeDescendantDomValid,
          \`WCAG 4.1.2 Broken aria-activedescendant at step \${i + 1} (\${trace[i]}): id="\${st.ariaActiveDescendant}" failed DOM check (\${st.activeDescendantDomReason})\`,
        ).toBe(true);
        const ax = await checkActiveDescendantInAxTree(cdp);
        expect(
          ax.valid,
          \`WCAG 4.1.2 Broken aria-activedescendant at step \${i + 1} (\${trace[i]}): id="\${st.ariaActiveDescendant}" failed CDP AXTree check (\${ax.reason})\`,
        ).toBe(true);
      }
    }
  } finally {
    await cdp.detach().catch(() => {});
  }
});`;

    case 'WCAG_2_4_11_FOCUS_OBSCURED':
      return `test(${JSON.stringify(testName)}, async ({ page, baseURL }) => {
  const targetUrl = resolveTargetUrl(baseURL);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  try {
    await preparePage(page, targetUrl);
    const trace: string[] = ${traceJson};

    for (let i = 0; i < trace.length; i += 1) {
      await pressTraceKey(page, trace[i]);
      const st = await inspectGenericState(page);
      if (st.hasFocusedInteractive && st.targetInViewport && !(st.modalOpen && !st.focusInsideModal)) {
        const occ = await checkNinePointFullyObscured(cdp, st.targetRect, st.scroll, st.viewport);
        if (occ.fullyObscured) {
          // Persistence check: confirm occlusion persists past transient JS fade-out animations.
          await page.waitForTimeout(500);
          await settleTwoFrames(page);
          const settled = await inspectGenericState(page);
          if (
            settled.hasFocusedInteractive &&
            settled.targetInViewport &&
            !(settled.modalOpen && !settled.focusInsideModal)
          ) {
            const settledOcc = await checkNinePointFullyObscured(
              cdp,
              settled.targetRect,
              settled.scroll,
              settled.viewport,
            );
            expect(
              settledOcc.fullyObscured,
              \`WCAG 2.4.11 Focus Not Obscured at step \${i + 1} (\${trace[i]}): focused element \${settled.activeSelector} remained 100% obscured (\${settledOcc.obscuredPoints}/9 CDP hit-test points) after settle\`,
            ).toBe(false);
          }
        }
      }
    }
  } finally {
    await cdp.detach().catch(() => {});
  }
});`;
  }
}

/**
 * Replays every candidate violation in a fresh isolated Chromium context to prove
 * deterministic reproducibility, then emits the W3C EARL JSON-LD certificate and
 * (when confirmed violations exist) the standalone executable Playwright `.spec.ts` witness.
 */
export async function replayAndEmitArtifacts(
  browser: Browser,
  fixtureId: string,
  result: A11yBbcResult,
  outDir: string,
  options?: VerifyOptions,
): Promise<ArtifactSummary> {
  for (const violation of result.violations) {
    await replayAndVerifyViolation(browser, result.url, violation, options);
  }

  const verifiedViolations = result.violations.filter((v) => v.replayVerified === true);

  const earlPath = await emitEarlCertificate(fixtureId, result, outDir);
  const witnessPath = await emitPlaywrightWitness(
    fixtureId,
    result.url,
    verifiedViolations,
    outDir,
  );

  return {
    fixtureId,
    url: result.url,
    earlPath,
    witnessPath,
    verifiedViolationsCount: verifiedViolations.length,
    totalViolationsCount: result.violations.length,
  };
}
