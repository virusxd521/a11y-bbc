/**
 * Formal Verification Monitors for A11y-BBC (100% MIT/zero-GPL):
 *
 * 1. Finite-Trace Safety-LTL_f Syntactic Progression Monitor (De Giacomo & Vardi)
 *    checking 4 WCAG temporal safety invariants:
 *      - modal_containment:      G(modalOpen -> focusInsideModal)
 *      - modal_focus_return:     G((modalOpen & X(!modalOpen)) -> X_w(focusOnInvoker))
 *      - activedescendant_valid: G(hasActiveDescendant -> activeDescendantValidInAXTree)
 *      - focus_not_obscured:     G(hasFocusedInteractiveElement -> !focusFullyObscured)
 *
 * 2. Tarjan Strongly Connected Components (SCC) Keyboard-Trap Detector (WCAG 2.1.2)
 *    proving non-modal inescapable traps while eliminating budget-exhaustion and
 *    full-page-tab-ring false positives.
 */

import {
  STRUCTURAL_EXIT_KEYS,
  type CanonicalState,
  type KeyAction,
  type PredicateName,
  type StatePredicates,
  type StateTransition,
  type ViolationCode,
} from './types.js';

// ============================================================================
// 1. Finite-Trace Safety-LTL_f AST & Syntactic Progression Engine
// ============================================================================

export type LtlfFormula =
  | { op: 'TRUE' }
  | { op: 'FALSE' }
  | { op: 'ATOM'; prop: PredicateName }
  | { op: 'NOT'; child: LtlfFormula }
  | { op: 'AND'; left: LtlfFormula; right: LtlfFormula }
  | { op: 'OR'; left: LtlfFormula; right: LtlfFormula }
  | { op: 'STRONG_NEXT'; child: LtlfFormula }
  | { op: 'WEAK_NEXT'; child: LtlfFormula }
  | { op: 'GLOBALLY'; child: LtlfFormula };

export const Ltlf = {
  TRUE: { op: 'TRUE' } as LtlfFormula,
  FALSE: { op: 'FALSE' } as LtlfFormula,
  atom: (prop: PredicateName): LtlfFormula => ({ op: 'ATOM', prop }),
  not: (child: LtlfFormula): LtlfFormula => simplifyNot(child),
  and: (left: LtlfFormula, right: LtlfFormula): LtlfFormula => simplifyAnd(left, right),
  or: (left: LtlfFormula, right: LtlfFormula): LtlfFormula => simplifyOr(left, right),
  implies: (antecedent: LtlfFormula, consequent: LtlfFormula): LtlfFormula =>
    simplifyOr(simplifyNot(antecedent), consequent),
  strongNext: (child: LtlfFormula): LtlfFormula => ({ op: 'STRONG_NEXT', child }),
  weakNext: (child: LtlfFormula): LtlfFormula => ({ op: 'WEAK_NEXT', child }),
  globally: (child: LtlfFormula): LtlfFormula => ({ op: 'GLOBALLY', child }),
};

function simplifyNot(child: LtlfFormula): LtlfFormula {
  if (child.op === 'TRUE') return Ltlf.FALSE;
  if (child.op === 'FALSE') return Ltlf.TRUE;
  if (child.op === 'NOT') return child.child;
  return { op: 'NOT', child };
}

function simplifyAnd(left: LtlfFormula, right: LtlfFormula): LtlfFormula {
  if (left.op === 'FALSE' || right.op === 'FALSE') return Ltlf.FALSE;
  if (left.op === 'TRUE') return right;
  if (right.op === 'TRUE') return left;
  if (formulaEquals(left, right)) return left;
  return { op: 'AND', left, right };
}

function simplifyOr(left: LtlfFormula, right: LtlfFormula): LtlfFormula {
  if (left.op === 'TRUE' || right.op === 'TRUE') return Ltlf.TRUE;
  if (left.op === 'FALSE') return right;
  if (right.op === 'FALSE') return left;
  if (formulaEquals(left, right)) return left;
  return { op: 'OR', left, right };
}

function formulaEquals(a: LtlfFormula, b: LtlfFormula): boolean {
  if (a.op !== b.op) return false;
  switch (a.op) {
    case 'TRUE':
    case 'FALSE':
      return true;
    case 'ATOM':
      return a.prop === (b as { op: 'ATOM'; prop: PredicateName }).prop;
    case 'NOT':
    case 'STRONG_NEXT':
    case 'WEAK_NEXT':
    case 'GLOBALLY':
      return formulaEquals(a.child, (b as typeof a).child);
    case 'AND':
    case 'OR':
      return (
        formulaEquals(a.left, (b as typeof a).left) &&
        formulaEquals(a.right, (b as typeof a).right)
      );
  }
}

/**
 * Single-step LTL_f syntactic progression (De Giacomo & Vardi finite-trace semantics):
 * given a formula phi and the atomic proposition valuation at trace step t,
 * returns the residual formula phi' that must hold starting at step t+1.
 *
 * When `isLastStep === true` (final state of a finite trace, no step t+1 exists):
 *  - STRONG_NEXT(f) evaluates to FALSE
 *  - WEAK_NEXT(f)   evaluates to TRUE
 *  - GLOBALLY(f)    evaluates to progressLtlf(f, valuation, true)
 */
export function progressLtlf(
  formula: LtlfFormula,
  valuation: StatePredicates,
  isLastStep = false,
): LtlfFormula {
  switch (formula.op) {
    case 'TRUE':
      return Ltlf.TRUE;
    case 'FALSE':
      return Ltlf.FALSE;
    case 'ATOM':
      return valuation[formula.prop] ? Ltlf.TRUE : Ltlf.FALSE;
    case 'NOT':
      return simplifyNot(progressLtlf(formula.child, valuation, isLastStep));
    case 'AND':
      return simplifyAnd(
        progressLtlf(formula.left, valuation, isLastStep),
        progressLtlf(formula.right, valuation, isLastStep),
      );
    case 'OR':
      return simplifyOr(
        progressLtlf(formula.left, valuation, isLastStep),
        progressLtlf(formula.right, valuation, isLastStep),
      );
    case 'STRONG_NEXT':
      return isLastStep ? Ltlf.FALSE : formula.child;
    case 'WEAK_NEXT':
      return isLastStep ? Ltlf.TRUE : formula.child;
    case 'GLOBALLY': {
      const now = progressLtlf(formula.child, valuation, isLastStep);
      return isLastStep ? now : simplifyAnd(now, formula);
    }
  }
}

/**
 * Evaluates a residual formula when a finite trace terminates with no further steps.
 * STRONG_NEXT fails at end-of-trace; WEAK_NEXT and GLOBALLY hold vacuously.
 */
export function satisfiedAtTraceEnd(formula: LtlfFormula): boolean {
  switch (formula.op) {
    case 'TRUE':
      return true;
    case 'FALSE':
      return false;
    case 'ATOM':
      return false;
    case 'NOT':
      return !satisfiedAtTraceEnd(formula.child);
    case 'AND':
      return satisfiedAtTraceEnd(formula.left) && satisfiedAtTraceEnd(formula.right);
    case 'OR':
      return satisfiedAtTraceEnd(formula.left) || satisfiedAtTraceEnd(formula.right);
    case 'STRONG_NEXT':
      return false;
    case 'WEAK_NEXT':
    case 'GLOBALLY':
      return true;
  }
}

export interface SafetySpec {
  id: string;
  code: ViolationCode;
  formulaText: string;
  formula: LtlfFormula;
}

export const WCAG_SAFETY_SPECS: readonly SafetySpec[] = [
  {
    id: 'modal_containment',
    code: 'WCAG_2_4_3_MODAL_FOCUS_ESCAPE',
    formulaText: 'G(modalOpen -> focusInsideModal)',
    formula: Ltlf.globally(Ltlf.implies(Ltlf.atom('modalOpen'), Ltlf.atom('focusInsideModal'))),
  },
  {
    id: 'modal_focus_return',
    code: 'WCAG_2_4_3_MODAL_FOCUS_RETURN',
    formulaText: 'G((modalOpen & X(!modalOpen)) -> X_w(focusOnInvoker))',
    formula: Ltlf.globally(
      Ltlf.implies(
        Ltlf.and(Ltlf.atom('modalOpen'), Ltlf.strongNext(Ltlf.not(Ltlf.atom('modalOpen')))),
        Ltlf.weakNext(Ltlf.atom('focusOnInvoker')),
      ),
    ),
  },
  {
    id: 'activedescendant_valid',
    code: 'WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT',
    formulaText: 'G(hasActiveDescendant -> activeDescendantValidInAXTree)',
    formula: Ltlf.globally(
      Ltlf.implies(
        Ltlf.atom('hasActiveDescendant'),
        Ltlf.atom('activeDescendantValidInAXTree'),
      ),
    ),
  },
  {
    id: 'focus_not_obscured',
    code: 'WCAG_2_4_11_FOCUS_OBSCURED',
    formulaText: 'G((hasFocusedInteractiveElement & !(modalOpen & !focusInsideModal)) -> !focusFullyObscured)',
    formula: Ltlf.globally(
      Ltlf.implies(
        Ltlf.and(
          Ltlf.atom('hasFocusedInteractiveElement'),
          Ltlf.not(Ltlf.and(Ltlf.atom('modalOpen'), Ltlf.not(Ltlf.atom('focusInsideModal')))),
        ),
        Ltlf.not(Ltlf.atom('focusFullyObscured')),
      ),
    ),
  },
];

export interface LtlfTraceCheckResult {
  spec: SafetySpec;
  violated: boolean;
  /** 0-indexed step in the valuation trace where progression reached FALSE. */
  violatedAtStep: number | null;
}

/**
 * Evaluates a Safety-LTL_f specification over a finite sequence of state valuations.
 * Uses exact finite-trace last-step semantics on `i === valuations.length - 1` so
 * traces ending with `modalOpen === true` never spuriously falsify `X(!modalOpen)`.
 */
export function evaluateSafetySpecOnTrace(
  spec: SafetySpec,
  valuations: readonly StatePredicates[],
): LtlfTraceCheckResult {
  if (valuations.length === 0) {
    const holds = satisfiedAtTraceEnd(spec.formula);
    return {
      spec,
      violated: !holds,
      violatedAtStep: holds ? null : 0,
    };
  }
  let residual = spec.formula;
  for (let i = 0; i < valuations.length; i += 1) {
    const isLastStep = i === valuations.length - 1;
    residual = progressLtlf(residual, valuations[i], isLastStep);
    if (residual.op === 'FALSE') {
      return {
        spec,
        violated: true,
        violatedAtStep: i,
      };
    }
    if (residual.op === 'TRUE') {
      return {
        spec,
        violated: false,
        violatedAtStep: null,
      };
    }
  }
  const holds = satisfiedAtTraceEnd(residual);
  return {
    spec,
    violated: !holds,
    violatedAtStep: holds ? null : valuations.length - 1,
  };
}

/**
 * Stateful incremental Safety-LTL_f monitor attached to each explored BFS path.
 */
export class SafetyLtlfMonitor {
  private readonly residuals: Map<ViolationCode, LtlfFormula>;

  constructor(initialResiduals?: Map<ViolationCode, LtlfFormula>) {
    this.residuals = new Map();
    if (initialResiduals) {
      for (const [k, v] of initialResiduals.entries()) {
        this.residuals.set(k, v);
      }
    } else {
      for (const spec of WCAG_SAFETY_SPECS) {
        this.residuals.set(spec.code, spec.formula);
      }
    }
  }

  /**
   * Returns a new monitor progressed by one state valuation, plus any specs
   * newly falsified on this step.
   */
  step(valuation: StatePredicates): {
    next: SafetyLtlfMonitor;
    falsified: SafetySpec[];
  } {
    const nextResiduals = new Map<ViolationCode, LtlfFormula>();
    const falsified: SafetySpec[] = [];

    for (const spec of WCAG_SAFETY_SPECS) {
      const prev = this.residuals.get(spec.code) ?? spec.formula;
      if (prev.op === 'FALSE') {
        nextResiduals.set(spec.code, Ltlf.FALSE);
        continue;
      }
      const progressed = progressLtlf(prev, valuation);
      nextResiduals.set(spec.code, progressed);
      if (progressed.op === 'FALSE') {
        falsified.push(spec);
      }
    }

    return {
      next: new SafetyLtlfMonitor(nextResiduals),
      falsified,
    };
  }
}

// ============================================================================
// 2. Tarjan SCC Keyboard-Trap Detector (WCAG 2.1.2)
// ============================================================================

export interface TrapSccFinding {
  sccStateIds: string[];
  entryStateId: string;
  widgetContainerSelector: string | null;
  widgetContainerRole: string | null;
  trappedSelectors: string[];
  outsideTabbableCount: number;
}

export interface TarjanTrapAnalysis {
  allSccs: string[][];
  trapSccs: TrapSccFinding[];
}

/**
 * Computes Strongly Connected Components via Tarjan's algorithm over the explored
 * transition graph, then identifies genuine non-modal WCAG 2.1.2 keyboard traps.
 *
 * A candidate SCC C is flagged as a keyboard trap ONLY when ALL of the following hold:
 *  1. Non-modal & non-body: every state s in C has !s.modal.modalOpen and !s.focus.activeElement.isBody.
 *  2. Budget-completeness guard: every state s in C had ALL structural exit keys
 *     (Tab, Shift+Tab, Escape) actually explored (so budget exhaustion NEVER causes false traps).
 *  3. Inescapable under structural exit keys: for every s in C and every k in {Tab, Shift+Tab, Escape},
 *     every recorded outgoing edge (s, k, t) stays inside C (t in C).
 *  4. True trap vs normal full-page tab ring: there exists at least one visible, enabled
 *     tabbable control on the page whose DOM path is NEVER visited by any state in C
 *     (and every state in C reports focusable elements outside its widget container).
 */
export function detectKeyboardTrapSccs(
  statesById: ReadonlyMap<string, CanonicalState>,
  transitions: readonly StateTransition[],
  exploredKeysByState: ReadonlyMap<string, ReadonlySet<KeyAction>>,
  shortestTraceLengthByState: ReadonlyMap<string, number>,
): TarjanTrapAnalysis {
  const adjacency = new Map<string, Set<string>>();
  for (const id of statesById.keys()) {
    adjacency.set(id, new Set());
  }
  for (const tr of transitions) {
    let neighbors = adjacency.get(tr.fromStateId);
    if (!neighbors) {
      neighbors = new Set();
      adjacency.set(tr.fromStateId, neighbors);
    }
    neighbors.add(tr.toStateId);
  }

  // Standard iterative-safe Tarjan's SCC algorithm
  let indexCounter = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const allSccs: string[][] = [];

  const strongConnect = (v: string): void => {
    indices.set(v, indexCounter);
    lowlink.set(v, indexCounter);
    indexCounter += 1;
    stack.push(v);
    onStack.add(v);

    const neighbors = adjacency.get(v);
    if (neighbors) {
      for (const w of neighbors) {
        if (!indices.has(w)) {
          strongConnect(w);
          lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
        } else if (onStack.has(w)) {
          lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
        }
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      allSccs.push(scc);
    }
  };

  for (const id of statesById.keys()) {
    if (!indices.has(id)) {
      strongConnect(id);
    }
  }

  // Index transitions by source state for O(1) outgoing structural exit checks
  const transitionsByFrom = new Map<string, StateTransition[]>();
  for (const tr of transitions) {
    const list = transitionsByFrom.get(tr.fromStateId);
    if (list) list.push(tr);
    else transitionsByFrom.set(tr.fromStateId, [tr]);
  }

  const exitKeySet = new Set<KeyAction>(STRUCTURAL_EXIT_KEYS);
  const trapSccs: TrapSccFinding[] = [];

  for (const scc of allSccs) {
    if (scc.length === 0) continue;
    const sccSet = new Set(scc);
    const sccStates = scc
      .map((id) => statesById.get(id))
      .filter((s): s is CanonicalState => Boolean(s));

    if (sccStates.length !== scc.length) continue;

    // 1. Non-modal, non-body interactive states only (exclude embedded sub-documents
    //    like <iframe>/<object>/<embed>, whose internal Tab traversal is opaque to top-level activeElement)
    const SUBDOC_TAGS = new Set(['iframe', 'object', 'embed', 'webview']);
    const allNonModalNonBody = sccStates.every(
      (s) =>
        !s.modal.modalOpen &&
        !s.focus.activeElement.isBody &&
        !SUBDOC_TAGS.has(s.focus.activeElement.tagName),
    );
    if (!allNonModalNonBody) continue;

    const hasInteractiveState = sccStates.some(
      (s) => s.focus.activeElement.isInteractive,
    );
    if (!hasInteractiveState) continue;

    // 2. Budget-completeness guard: every state in SCC must have Tab, Shift+Tab, Escape explored
    const allExitKeysExplored = sccStates.every((s) => {
      const explored = exploredKeysByState.get(s.id);
      if (!explored) return false;
      return STRUCTURAL_EXIT_KEYS.every((k) => explored.has(k));
    });
    if (!allExitKeysExplored) continue;

    // 3. Zero outgoing structural exit transitions (Tab, Shift+Tab, Escape) to outside C
    let hasStructuralExit = false;
    for (const s of sccStates) {
      const outgoing = transitionsByFrom.get(s.id) ?? [];
      for (const tr of outgoing) {
        if (!exitKeySet.has(tr.key)) continue;
        if (!sccSet.has(tr.toStateId)) {
          hasStructuralExit = true;
          break;
        }
      }
      if (hasStructuralExit) break;
    }
    if (hasStructuralExit) continue;

    // 4. Verify the page actually has tabbable controls OUTSIDE the SCC's focused set
    //    (prevents misclassifying a 1-button page or a full-page Tab ring as a trap)
    const visitedDomPathsInScc = new Set(sccStates.map((s) => s.focus.activeElement.domPath));
    const allPageTabbablePaths = new Set<string>();
    for (const s of sccStates) {
      for (const p of s.pageTabbableDomPaths) {
        allPageTabbablePaths.add(p);
      }
    }

    let outsideTabbableCount = 0;
    for (const p of allPageTabbablePaths) {
      if (!visitedDomPathsInScc.has(p)) {
        outsideTabbableCount += 1;
      }
    }

    const everyStateHasOutsideWidget = sccStates.every((s) => s.pageHasFocusableOutsideWidget);
    if (outsideTabbableCount === 0 || !everyStateHasOutsideWidget) continue;

    // Pick the shallowest entry state into this trapped SCC for minimal witness trace
    let entryState = sccStates[0];
    let bestDepth = shortestTraceLengthByState.get(entryState.id) ?? Number.MAX_SAFE_INTEGER;
    for (const s of sccStates) {
      const d = shortestTraceLengthByState.get(s.id) ?? Number.MAX_SAFE_INTEGER;
      if (d < bestDepth) {
        bestDepth = d;
        entryState = s;
      }
    }

    trapSccs.push({
      sccStateIds: scc,
      entryStateId: entryState.id,
      widgetContainerSelector: entryState.focus.activeElement.widgetContainerSelector,
      widgetContainerRole: entryState.focus.activeElement.widgetContainerRole,
      trappedSelectors: Array.from(new Set(sccStates.map((s) => s.focus.activeElement.selector))),
      outsideTabbableCount,
    });
  }

  return { allSccs, trapSccs };
}
