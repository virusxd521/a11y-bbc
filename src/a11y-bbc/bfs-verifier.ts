/**
 * State-Canonicalized Bounded Symbolic BFS Verifier for A11y-BBC.
 *
 * Explores a live page's keyboard state machine using:
 *  - Structural-exit-first input alphabet priority (Tab, Shift+Tab, Escape first)
 *  - 4-class Data-Symmetry Collection Quotienting (preventing 100-item explosion)
 *  - Exact shortest-prefix replay for deterministic frontier expansion
 *  - Online Safety-LTL_f progression monitoring
 *  - Post-exploration Tarjan SCC non-modal keyboard-trap analysis
 */

import type { Page } from 'playwright';
import { attachCdpSnapshotter, type CdpSnapshotHandle } from './cdp-snapshot.js';
import {
  SafetyLtlfMonitor,
  WCAG_SAFETY_SPECS,
  detectKeyboardTrapSccs,
  type SafetySpec,
} from './ltlf-monitor.js';
import {
  ACTIVATION_KEYS,
  COMPOSITE_NAV_KEYS,
  DEFAULT_VERIFY_OPTIONS,
  STRUCTURAL_EXIT_KEYS,
  WCAG_CRITERIA_META,
  type A11yBbcResult,
  type CanonicalState,
  type KeyAction,
  type ResolvedVerifyOptions,
  type StatePredicates,
  type StateTransition,
  type VerifyOptions,
  type Violation,
  type ViolationCode,
} from './types.js';

interface FrontierNode {
  stateId: string;
  trace: KeyAction[];
  depth: number;
  monitor: SafetyLtlfMonitor;
  invokerDomPath: string | null;
  invokerSelector: string | null;
}

const PURE_NAV_KEYS = new Set<KeyAction>([
  'Tab',
  'Shift+Tab',
  'Escape',
  'ArrowDown',
  'ArrowUp',
  'ArrowRight',
  'ArrowLeft',
  'Home',
  'End',
]);

export function resolveVerifyOptions(options?: VerifyOptions): ResolvedVerifyOptions {
  return {
    maxStates: options?.maxStates ?? DEFAULT_VERIFY_OPTIONS.maxStates,
    maxDepth: options?.maxDepth ?? DEFAULT_VERIFY_OPTIONS.maxDepth,
    maxTransitions: options?.maxTransitions ?? DEFAULT_VERIFY_OPTIONS.maxTransitions,
    viewport: options?.viewport ?? DEFAULT_VERIFY_OPTIONS.viewport,
    settleFrames: options?.settleFrames ?? DEFAULT_VERIFY_OPTIONS.settleFrames,
    actionTimeoutMs: options?.actionTimeoutMs ?? DEFAULT_VERIFY_OPTIONS.actionTimeoutMs,
  };
}

export function isLocalhostUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '[::1]' ||
      parsed.hostname === '::1'
    );
  } catch {
    return false;
  }
}

function sameDocumentBase(urlA: string, urlB: string): boolean {
  try {
    const a = new URL(urlA);
    const b = new URL(urlB);
    return a.origin === b.origin && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return urlA === urlB;
  }
}

/**
 * Selects the relevant keyboard input alphabet Sigma for a given canonical state,
 * strictly prioritizing structural exit keys (Escape, Tab, Shift+Tab) first and
 * gating Arrow/Home/End on WAI-ARIA composite contexts.
 *
 * Testing Escape before Tab lets no-op Escape steps reuse the live browser cursor
 * without an extra reload while keeping identical BFS depth ordering.
 */
export function selectAlphabetForState(state: CanonicalState): KeyAction[] {
  const { activeElement } = state.focus;
  if (activeElement.isBody) {
    return state.modal.modalOpen ? ['Escape', 'Tab', 'Shift+Tab'] : ['Tab', 'Shift+Tab'];
  }

  const keys: KeyAction[] = ['Escape', 'Tab', 'Shift+Tab'];

  // Activation keys:
  // - Skip Enter/Space on plain cross-page <a href="/..."> navigation links.
  // - On native <a> links (role === 'link'), only Enter activates; Space scrolls the viewport like PageDown.
  if (activeElement.isInteractive && !activeElement.isCrossPageLink) {
    const isPlainLink = activeElement.tagName === 'a' && activeElement.role === 'link';
    if (activeElement.isTextEntry || isPlainLink) {
      keys.push('Enter');
    } else {
      keys.push(...ACTIVATION_KEYS);
    }
  }

  // Composite navigation keys only when inside/on a composite widget or popup controller
  if (state.inCompositeContext) {
    keys.push(...COMPOSITE_NAV_KEYS);
  }

  return keys;
}

interface CachedHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/**
 * Installs a read-only zero-egress GET response cache for external (non-localhost)
 * pages so bounded BFS makes at most 1 real network load per page, never fires
 * mutating POST/PUT/DELETE/PATCH requests, and runs deterministically from RAM.
 */
async function installExternalReadOnlyCache(
  page: Page,
  targetUrl: string,
): Promise<{ setReplayPhase: (replay: boolean) => void; cleanup: () => Promise<void> }> {
  const targetOrigin = new URL(targetUrl).origin;
  const cache = new Map<string, CachedHttpResponse>();
  let isReplayPhase = false;
  const maxCacheBytes = 5 * 1024 * 1024;

  await page.route('**/*', async (route) => {
    const req = route.request();
    const method = req.method().toUpperCase();
    const reqUrl = req.url();

    // Never allow data/blob interception issues
    if (!reqUrl.startsWith('http://') && !reqUrl.startsWith('https://')) {
      await route.continue();
      return;
    }

    // Strict zero-egress guard: block mutating methods on external sites
    if (method !== 'GET' && method !== 'HEAD') {
      await route.abort('blockedbyclient');
      return;
    }

    const cached = cache.get(reqUrl);
    if (cached) {
      await route.fulfill({
        status: cached.status,
        headers: cached.headers,
        body: cached.body,
      });
      return;
    }

    // During BFS replay resets, only allow uncached same-origin script/document/stylesheet fetches;
    // abort uncached third-party trackers/images so replays stay fast and zero-load.
    if (isReplayPhase) {
      const resourceType = req.resourceType();
      const sameOrigin = reqUrl.startsWith(targetOrigin);
      const essential =
        sameOrigin &&
        (resourceType === 'document' ||
          resourceType === 'script' ||
          resourceType === 'stylesheet' ||
          resourceType === 'fetch' ||
          resourceType === 'xhr');
      if (!essential) {
        await route.abort('blockedbyclient');
        return;
      }
    }

    try {
      const resp = await route.fetch({ timeout: 10000 });
      const body = await resp.body();
      const headers = resp.headers();
      if (body.byteLength <= maxCacheBytes && resp.status() < 500) {
        cache.set(reqUrl, {
          status: resp.status(),
          headers,
          body,
        });
      }
      await route.fulfill({
        status: resp.status(),
        headers,
        body,
      });
    } catch {
      await route.abort().catch(() => {});
    }
  });

  return {
    setReplayPhase: (replay: boolean) => {
      isReplayPhase = replay;
    },
    cleanup: async () => {
      await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
    },
  };
}

/**
 * Executes a KeyAction through Playwright's keyboard API.
 */
export async function dispatchKeyAction(page: Page, key: KeyAction): Promise<void> {
  if (key === 'Space') {
    await page.keyboard.press('Space');
    return;
  }
  await page.keyboard.press(key);
}

/**
 * Runs the bounded symbolic BFS + Safety-LTL_f + Tarjan SCC verification pass
 * on a target URL using the provided Playwright Page.
 */
export async function verifyPageWithA11yBBC(
  page: Page,
  url: string,
  options?: VerifyOptions,
): Promise<A11yBbcResult> {
  const startMs = Date.now();
  const opts = resolveVerifyOptions(options);
  await page.setViewportSize(opts.viewport);

  const externalTarget = !isLocalhostUrl(url);
  const externalCache = externalTarget ? await installExternalReadOnlyCache(page, url) : null;
  const snapshotter = await attachCdpSnapshotter(page);

  const statesById = new Map<string, CanonicalState>();
  const shortestTraceByState = new Map<string, KeyAction[]>();
  const exploredKeysByState = new Map<string, Set<KeyAction>>();
  const transitions: StateTransition[] = [];
  const concreteNodesSeen = new Set<string>();
  const maxCollectionSizeByContainer = new Map<string, number>();
  const collectionStatesByContainer = new Map<string, Set<string>>();

  const violationsByCode = new Map<ViolationCode, Violation>();

  let replaysPerformed = 0;
  let maxDepthReached = 0;
  let budgetExhausted = false;

  const recordCollectionMetrics = (state: CanonicalState): void => {
    concreteNodesSeen.add(state.focus.concreteNodeKey);
    const col = state.focus.collection;
    if (col.isCollectionItem && col.collectionContainerDomPath && col.collectionSize > 0) {
      const key = `${col.collectionContainerDomPath}::${col.collectionRole ?? 'item'}`;
      const prevMax = maxCollectionSizeByContainer.get(key) ?? 0;
      if (col.collectionSize > prevMax) {
        maxCollectionSizeByContainer.set(key, col.collectionSize);
      }
      let set = collectionStatesByContainer.get(key);
      if (!set) {
        set = new Set();
        collectionStatesByContainer.set(key, set);
      }
      set.add(state.id);
    }
  };

  const recordSafetyViolation = (
    spec: SafetySpec,
    trace: KeyAction[],
    state: CanonicalState,
    prevState: CanonicalState | null,
  ): void => {
    if (violationsByCode.has(spec.code)) return;
    const meta = WCAG_CRITERIA_META[spec.code];
    violationsByCode.set(spec.code, {
      code: spec.code,
      wcagCriterion: meta.criterion,
      wcagLevel: meta.level,
      wcagTitle: meta.title,
      message: buildSafetyViolationMessage(spec.code, state, prevState),
      trace: [...trace],
      stateId: state.id,
      evidence: buildSafetyViolationEvidence(spec, state, prevState),
    });
  };

  try {
    // 1. On external URLs, perform ONE real warm-up load waiting for load + networkidle
    //    so deferred scripts, custom elements, and async hydration assets populate the RAM cache,
    //    then switch to replay phase so S0 and all BFS replays share identical DOM/hydration timing.
    if (externalTarget && externalCache) {
      await page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: opts.actionTimeoutMs,
      });
      await page.waitForLoadState('load', { timeout: 6000 }).catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
      externalCache.setReplayPhase(true);
    }

    // Navigate to initial state S0 under the exact same settle path used by all replays
    await resetAndReplayPrefix(page, snapshotter, url, [], opts, externalTarget);
    const initialState = await snapshotter.captureSnapshot({
      invokerDomPath: null,
      invokerSelector: null,
    });

    statesById.set(initialState.id, initialState);
    shortestTraceByState.set(initialState.id, []);
    exploredKeysByState.set(initialState.id, new Set());
    recordCollectionMetrics(initialState);

    // At depth 0 before any interaction, document.body is normal initial browser focus;
    // do not spuriously fire a 0-keystroke modal escape if an auto-opened dialog hasn't been Tabbed yet.
    const initialPredicates: StatePredicates = {
      ...initialState.predicates,
      focusInsideModal:
        initialState.modal.modalOpen && initialState.focus.activeElement.isBody
          ? true
          : initialState.predicates.focusInsideModal,
    };

    const initStep = new SafetyLtlfMonitor().step(initialPredicates);
    for (const spec of initStep.falsified) {
      recordSafetyViolation(spec, [], initialState, null);
    }

    const queue: FrontierNode[] = [
      {
        stateId: initialState.id,
        trace: [],
        depth: 0,
        monitor: initStep.next,
        invokerDomPath: initialState.invokerDomPath,
        invokerSelector: initialState.invokerSelector,
      },
    ];

    // Track browser's live concrete state so pure no-op navigation keys skip unnecessary reloads
    let browserCursor: {
      stateId: string;
      concreteNodeKey: string;
      expandedControlsSignature: string;
      modalOpen: boolean;
      scrollY: number;
      rawActiveDescendant: string | null;
      dirty: boolean;
    } = {
      stateId: initialState.id,
      concreteNodeKey: initialState.focus.concreteNodeKey,
      expandedControlsSignature: initialState.expandedControlsSignature,
      modalOpen: initialState.modal.modalOpen,
      scrollY: initialState.scrollY,
      rawActiveDescendant: initialState.focus.activeElement.ariaActiveDescendant,
      dirty: false,
    };

    // 2. Bounded Symbolic BFS loop
    while (queue.length > 0) {
      const node = queue.shift()!;
      const fromState = statesById.get(node.stateId)!;

      if (node.depth >= opts.maxDepth) {
        budgetExhausted = true;
        continue;
      }

      const alphabet = selectAlphabetForState(fromState);
      const exploredSet = exploredKeysByState.get(fromState.id)!;

      for (const key of alphabet) {
        if (transitions.length >= opts.maxTransitions) {
          budgetExhausted = true;
          break;
        }
        if (exploredSet.has(key)) continue;

        // Ensure browser is positioned at exact prefix state before applying `key`
        const cursorMatchesFrom =
          !browserCursor.dirty &&
          browserCursor.stateId === fromState.id &&
          browserCursor.concreteNodeKey === fromState.focus.concreteNodeKey &&
          browserCursor.expandedControlsSignature === fromState.expandedControlsSignature &&
          browserCursor.modalOpen === fromState.modal.modalOpen &&
          browserCursor.scrollY === fromState.scrollY &&
          browserCursor.rawActiveDescendant === fromState.focus.activeElement.ariaActiveDescendant;

        if (!cursorMatchesFrom) {
          try {
            await resetAndReplayPrefix(page, snapshotter, url, node.trace, opts, externalTarget);
            replaysPerformed += 1;
          } catch {
            browserCursor.dirty = true;
            continue;
          }
        }

        // Dispatch candidate key and settle compositor frames
        try {
          await dispatchKeyAction(page, key);
          await snapshotter.settleFrames(opts.settleFrames);
        } catch {
          browserCursor.dirty = true;
          exploredSet.add(key);
          continue;
        }

        // If an action navigated away to a completely different URL/document, stay scoped to target page
        if (!sameDocumentBase(page.url(), url)) {
          browserCursor.dirty = true;
          exploredSet.add(key);
          continue;
        }

        // Determine invoker context across potential modalOpen transitions:
        //  - false -> true: fromState.activeElement becomes the recorded modal invoker
        //  - true  -> true: keep propagating existing invoker
        //  - true  -> false: pass existing invoker so focusOnInvoker predicate evaluates accurately
        const invokerForSnapshot = fromState.modal.modalOpen
          ? {
              invokerDomPath: node.invokerDomPath,
              invokerSelector: node.invokerSelector,
            }
          : {
              invokerDomPath: fromState.focus.activeElement.isBody
                ? null
                : fromState.focus.activeElement.domPath,
              invokerSelector: fromState.focus.activeElement.isBody
                ? null
                : fromState.focus.activeElement.selector,
            };

        let nextState: CanonicalState;
        try {
          nextState = await snapshotter.captureSnapshot(invokerForSnapshot);
        } catch {
          browserCursor.dirty = true;
          exploredSet.add(key);
          continue;
        }
        recordCollectionMetrics(nextState);
        exploredSet.add(key);

        const nextTrace: KeyAction[] = [...node.trace, key];
        const nextDepth = node.depth + 1;
        if (nextDepth > maxDepthReached) {
          maxDepthReached = nextDepth;
        }

        // Compute transition-accurate predicates:
        // If a modal was auto-opened on page load (invokerDomPath === null), closing it has no
        // keyboard invoker to return to, so focusOnInvoker holds vacuously.
        const nextPredicates: StatePredicates = {
          ...nextState.predicates,
          focusOnInvoker:
            fromState.modal.modalOpen && !nextState.modal.modalOpen
              ? node.invokerDomPath === null
                ? true
                : !nextState.focus.activeElement.isBody &&
                  nextState.focus.activeElement.domPath === node.invokerDomPath
              : nextState.predicates.focusOnInvoker,
        };

        // Advance Safety-LTL_f monitor on this trace step
        const stepOutcome = node.monitor.step(nextPredicates);
        for (const spec of stepOutcome.falsified) {
          recordSafetyViolation(spec, nextTrace, nextState, fromState);
        }

        // Record directed transition in quotient graph
        transitions.push({
          fromStateId: fromState.id,
          key,
          toStateId: nextState.id,
          isSelfLoop: nextState.id === fromState.id,
          concreteNodeChanged:
            nextState.focus.concreteNodeKey !== fromState.focus.concreteNodeKey,
        });

        // Update browser cursor: only trust cursor reuse for pure navigation no-ops
        const isPureNoOp =
          PURE_NAV_KEYS.has(key) &&
          nextState.id === fromState.id &&
          nextState.focus.concreteNodeKey === fromState.focus.concreteNodeKey &&
          nextState.expandedControlsSignature === fromState.expandedControlsSignature &&
          nextState.modal.modalOpen === fromState.modal.modalOpen &&
          nextState.scrollY === fromState.scrollY &&
          nextState.focus.activeElement.ariaActiveDescendant ===
            fromState.focus.activeElement.ariaActiveDescendant;

        browserCursor = {
          stateId: nextState.id,
          concreteNodeKey: nextState.focus.concreteNodeKey,
          expandedControlsSignature: nextState.expandedControlsSignature,
          modalOpen: nextState.modal.modalOpen,
          scrollY: nextState.scrollY,
          rawActiveDescendant: nextState.focus.activeElement.ariaActiveDescendant,
          dirty: !isPureNoOp,
        };

        // Enqueue newly discovered canonical states within state budget
        if (!statesById.has(nextState.id)) {
          if (statesById.size >= opts.maxStates) {
            budgetExhausted = true;
            continue;
          }
          statesById.set(nextState.id, nextState);
          shortestTraceByState.set(nextState.id, nextTrace);
          exploredKeysByState.set(nextState.id, new Set());

          const propagatedInvokerDomPath = nextState.modal.modalOpen
            ? fromState.modal.modalOpen
              ? node.invokerDomPath
              : fromState.focus.activeElement.isBody
                ? null
                : fromState.focus.activeElement.domPath
            : null;
          const propagatedInvokerSelector = nextState.modal.modalOpen
            ? fromState.modal.modalOpen
              ? node.invokerSelector
              : fromState.focus.activeElement.isBody
                ? null
                : fromState.focus.activeElement.selector
            : null;

          queue.push({
            stateId: nextState.id,
            trace: nextTrace,
            depth: nextDepth,
            monitor: stepOutcome.next,
            invokerDomPath: propagatedInvokerDomPath,
            invokerSelector: propagatedInvokerSelector,
          });
        }
      }

      if (transitions.length >= opts.maxTransitions) {
        budgetExhausted = true;
        break;
      }
    }

    // 3. Post-exploration Tarjan SCC Keyboard-Trap Analysis (WCAG 2.1.2)
    const shortestDepthMap = new Map<string, number>();
    for (const [id, tr] of shortestTraceByState.entries()) {
      shortestDepthMap.set(id, tr.length);
    }

    const tarjan = detectKeyboardTrapSccs(
      statesById,
      transitions,
      exploredKeysByState,
      shortestDepthMap,
    );

    if (tarjan.trapSccs.length > 0 && !violationsByCode.has('WCAG_2_1_2_KEYBOARD_TRAP')) {
      const trap = tarjan.trapSccs[0];
      const entryTrace = shortestTraceByState.get(trap.entryStateId) ?? [];
      const meta = WCAG_CRITERIA_META.WCAG_2_1_2_KEYBOARD_TRAP;
      violationsByCode.set('WCAG_2_1_2_KEYBOARD_TRAP', {
        code: 'WCAG_2_1_2_KEYBOARD_TRAP',
        wcagCriterion: meta.criterion,
        wcagLevel: meta.level,
        wcagTitle: meta.title,
        message: `WCAG 2.1.2 Keyboard Trap: focus entered non-modal SCC (${trap.sccStateIds.length} states inside ${trap.widgetContainerSelector ?? trap.trappedSelectors[0]}) with zero structural exits under Tab, Shift+Tab, or Escape while ${trap.outsideTabbableCount} other tabbable page controls exist.`,
        trace: [...entryTrace],
        stateId: trap.entryStateId,
        evidence: {
          sccStateIds: trap.sccStateIds,
          widgetContainerSelector: trap.widgetContainerSelector,
          widgetContainerRole: trap.widgetContainerRole,
          trappedSelectors: trap.trappedSelectors,
          outsideTabbableCount: trap.outsideTabbableCount,
          structuralExitKeysChecked: [...STRUCTURAL_EXIT_KEYS],
        },
      });
    }

    // 4. Compute quotient compression statistics
    let collectionItemsAbstracted = 0;
    for (const size of maxCollectionSizeByContainer.values()) {
      collectionItemsAbstracted += size;
    }
    let collectionCanonicalStates = 0;
    for (const set of collectionStatesByContainer.values()) {
      collectionCanonicalStates += set.size;
    }

    const exploredStates = statesById.size;
    const rawDistinctConcreteNodes = concreteNodesSeen.size;
    const quotientRepresentedConcreteStates = Math.max(
      rawDistinctConcreteNodes,
      exploredStates - collectionCanonicalStates + collectionItemsAbstracted,
    );
    const quotientCompressionRatio = Number(
      (quotientRepresentedConcreteStates / Math.max(1, exploredStates)).toFixed(2),
    );

    const orderedCodes: ViolationCode[] = [
      'WCAG_2_1_2_KEYBOARD_TRAP',
      'WCAG_2_4_3_MODAL_FOCUS_ESCAPE',
      'WCAG_2_4_3_MODAL_FOCUS_RETURN',
      'WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT',
      'WCAG_2_4_11_FOCUS_OBSCURED',
    ];
    const violations: Violation[] = [];
    for (const code of orderedCodes) {
      const v = violationsByCode.get(code);
      if (v) violations.push(v);
    }

    return {
      url,
      initialStateId: initialState.id,
      states: Array.from(statesById.values()),
      transitions,
      violations,
      stats: {
        exploredStates,
        rawDistinctConcreteNodes,
        collectionItemsAbstracted,
        collectionCanonicalStates,
        quotientRepresentedConcreteStates,
        quotientCompressionRatio,
        totalTransitions: transitions.length,
        replaysPerformed,
        maxDepthReached,
        budgetExhausted,
        durationMs: Date.now() - startMs,
        sccCount: tarjan.allSccs.length,
        trapSccCount: tarjan.trapSccs.length,
      },
      bounds: {
        maxStates: opts.maxStates,
        maxDepth: opts.maxDepth,
        maxTransitions: opts.maxTransitions,
      },
    };
  } finally {
    await snapshotter.detach();
    if (externalCache) {
      await externalCache.cleanup();
    }
  }
}

async function resetAndReplayPrefix(
  page: Page,
  snapshotter: CdpSnapshotHandle,
  url: string,
  prefix: readonly KeyAction[],
  opts: ResolvedVerifyOptions,
  externalTarget = false,
): Promise<void> {
  await page.goto(url, {
    waitUntil: 'domcontentloaded',
    timeout: opts.actionTimeoutMs,
  });
  await page.waitForLoadState('load', { timeout: externalTarget ? 2500 : 1500 }).catch(() => {});
  await snapshotter.ensureCompositorFreeze();
  // On external pages served from RAM cache, 4 rAF ticks (~66ms) let load-triggered
  // custom elements and cached microtask/fetch hydration settle deterministically.
  await snapshotter.settleFrames(externalTarget ? Math.max(4, opts.settleFrames) : opts.settleFrames);

  for (const key of prefix) {
    await dispatchKeyAction(page, key);
  }
  if (prefix.length > 0) {
    await snapshotter.settleFrames(externalTarget ? 2 : 1);
  }
}

function buildSafetyViolationMessage(
  code: ViolationCode,
  state: CanonicalState,
  prevState: CanonicalState | null,
): string {
  switch (code) {
    case 'WCAG_2_4_3_MODAL_FOCUS_ESCAPE':
      return `WCAG 2.4.3 Modal Focus Escape: while modal ${state.modal.modalSelector ?? '[aria-modal="true"]'} remained open, keyboard focus escaped outside the modal to ${state.focus.activeElement.selector}.`;
    case 'WCAG_2_4_3_MODAL_FOCUS_RETURN':
      return `WCAG 2.4.3 Modal Focus Return: after closing modal ${prevState?.modal.modalSelector ?? '[aria-modal="true"]'}, focus landed on ${state.focus.activeElement.selector} instead of returning to invoker ${prevState?.invokerSelector ?? 'invoker'}.`;
    case 'WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT': {
      const check = state.focus.activeDescendantCheck;
      return `WCAG 4.1.2 Broken aria-activedescendant: ${state.focus.activeElement.selector} references aria-activedescendant="${check?.rawId ?? ''}" which failed DOM/AXTree verification (${check?.reason ?? 'INVALID'}).`;
    }
    case 'WCAG_2_4_11_FOCUS_OBSCURED':
      return `WCAG 2.4.11 Focus Not Obscured: focused target ${state.occlusion.targetSelector} is 100% obscured (${state.occlusion.obscuredPoints}/${state.occlusion.totalPoints} CDP hit-test points) by ${state.occlusion.coveringSummary ?? state.occlusion.coveringSelector ?? 'covering element'}.`;
    default:
      return `WCAG safety violation ${code} detected at state ${state.id}.`;
  }
}

function buildSafetyViolationEvidence(
  spec: SafetySpec,
  state: CanonicalState,
  prevState: CanonicalState | null,
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    ltlfFormula: spec.formulaText,
    activeElementSelector: state.focus.activeElement.selector,
    activeElementRole: state.focus.activeElement.role,
    effectiveSelector: state.focus.effectiveSelector,
    axRole: state.focus.axRole,
    predicates: state.predicates,
  };

  switch (spec.code) {
    case 'WCAG_2_4_3_MODAL_FOCUS_ESCAPE':
      return {
        ...base,
        modalSelector: state.modal.modalSelector,
        focusInsideModal: state.modal.focusInsideModal,
      };
    case 'WCAG_2_4_3_MODAL_FOCUS_RETURN':
      return {
        ...base,
        closedModalSelector: prevState?.modal.modalSelector ?? null,
        expectedInvokerSelector: prevState?.invokerSelector ?? null,
        actualFocusSelector: state.focus.activeElement.selector,
      };
    case 'WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT':
      return {
        ...base,
        activeDescendantCheck: state.focus.activeDescendantCheck ?? null,
      };
    case 'WCAG_2_4_11_FOCUS_OBSCURED':
      return {
        ...base,
        targetSelector: state.occlusion.targetSelector,
        targetRect: state.occlusion.targetRect,
        obscuredPoints: state.occlusion.obscuredPoints,
        totalPoints: state.occlusion.totalPoints,
        coveringSelector: state.occlusion.coveringSelector ?? null,
        coveringSummary: state.occlusion.coveringSummary ?? null,
      };
    default:
      return base;
  }
}

export { WCAG_SAFETY_SPECS };
