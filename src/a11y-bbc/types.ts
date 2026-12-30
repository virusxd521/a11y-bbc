/**
 * Core types and WCAG metadata for the A11y-BBC deterministic bounded model checker.
 * 100% generic over standard DOM / WAI-ARIA / CDP semantics.
 */

export type KeyAction =
  | 'Tab'
  | 'Shift+Tab'
  | 'Escape'
  | 'Enter'
  | 'Space'
  | 'ArrowDown'
  | 'ArrowUp'
  | 'ArrowRight'
  | 'ArrowLeft'
  | 'Home'
  | 'End';

export const STRUCTURAL_EXIT_KEYS: readonly KeyAction[] = ['Tab', 'Shift+Tab', 'Escape'];
export const ACTIVATION_KEYS: readonly KeyAction[] = ['Enter', 'Space'];
export const COMPOSITE_NAV_KEYS: readonly KeyAction[] = [
  'ArrowDown',
  'ArrowUp',
  'ArrowRight',
  'ArrowLeft',
  'Home',
  'End',
];

export const FULL_INPUT_ALPHABET: readonly KeyAction[] = [
  ...STRUCTURAL_EXIT_KEYS,
  ...ACTIVATION_KEYS,
  ...COMPOSITE_NAV_KEYS,
];

export type QuotientPos = 'FIRST' | 'INTERIOR' | 'LAST' | 'NONE';

export type ViolationCode =
  | 'WCAG_2_1_2_KEYBOARD_TRAP'
  | 'WCAG_2_4_3_MODAL_FOCUS_ESCAPE'
  | 'WCAG_2_4_3_MODAL_FOCUS_RETURN'
  | 'WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT'
  | 'WCAG_2_4_11_FOCUS_OBSCURED';

export interface WcagCriterionMeta {
  code: ViolationCode;
  criterion: string;
  level: 'A' | 'AA';
  title: string;
  url: string;
}

export const WCAG_CRITERIA_META: Record<ViolationCode, WcagCriterionMeta> = {
  WCAG_2_1_2_KEYBOARD_TRAP: {
    code: 'WCAG_2_1_2_KEYBOARD_TRAP',
    criterion: '2.1.2',
    level: 'A',
    title: 'No Keyboard Trap',
    url: 'https://www.w3.org/TR/WCAG22/#no-keyboard-trap',
  },
  WCAG_2_4_3_MODAL_FOCUS_ESCAPE: {
    code: 'WCAG_2_4_3_MODAL_FOCUS_ESCAPE',
    criterion: '2.4.3',
    level: 'A',
    title: 'Focus Order (Modal Containment)',
    url: 'https://www.w3.org/TR/WCAG22/#focus-order',
  },
  WCAG_2_4_3_MODAL_FOCUS_RETURN: {
    code: 'WCAG_2_4_3_MODAL_FOCUS_RETURN',
    criterion: '2.4.3',
    level: 'A',
    title: 'Focus Order (Modal Focus Return)',
    url: 'https://www.w3.org/TR/WCAG22/#focus-order',
  },
  WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT: {
    code: 'WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT',
    criterion: '4.1.2',
    level: 'A',
    title: 'Name, Role, Value (ActiveDescendant AXTree Integrity)',
    url: 'https://www.w3.org/TR/WCAG22/#name-role-value',
  },
  WCAG_2_4_11_FOCUS_OBSCURED: {
    code: 'WCAG_2_4_11_FOCUS_OBSCURED',
    criterion: '2.4.11',
    level: 'AA',
    title: 'Focus Not Obscured (Minimum)',
    url: 'https://www.w3.org/TR/WCAG22/#focus-not-obscured-minimum',
  },
};

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElementSummary {
  tagName: string;
  inputType: string | null;
  role: string | null;
  name: string;
  selector: string;
  domPath: string;
  isBody: boolean;
  isInteractive: boolean;
  isTextEntry: boolean;
  isComposite: boolean;
  isCrossPageLink: boolean;
  visuallyHiddenOrClipped: boolean;
  ariaExpanded: string | null;
  ariaHaspopup: string | null;
  ariaActiveDescendant: string | null;
  ariaControls: string | null;
  ariaDisabled: boolean;
  ariaSelected: boolean;
  direction: 'ltr' | 'rtl';
  widgetContainerSelector: string | null;
  widgetContainerDomPath: string | null;
  widgetContainerRole: string | null;
  rect: Rect;
  inViewport: boolean;
}

export type ActiveDescendantFailureReason =
  | 'DANGLING_ID'
  | 'DISCONNECTED'
  | 'ARIA_HIDDEN'
  | 'DISPLAY_NONE_OR_HIDDEN'
  | 'AX_IGNORED'
  | 'NOT_IN_AXTREE';

export interface ActiveDescendantCheck {
  rawId: string;
  resolved: boolean;
  reason?: ActiveDescendantFailureReason;
  targetSelector?: string;
  targetDomPath?: string;
  axRole?: string;
  axName?: string;
  axIgnored?: boolean;
}

export interface CollectionQuotientInfo {
  isCollectionItem: boolean;
  collectionRole: string | null;
  collectionContainerDomPath: string | null;
  collectionContainerSelector: string | null;
  concreteIndex: number;
  collectionSize: number;
  quotientPos: QuotientPos;
  disabled: boolean;
  selected: boolean;
}

export interface EffectiveFocusState {
  activeElement: ElementSummary;
  hasActiveDescendant: boolean;
  activeDescendantCheck?: ActiveDescendantCheck;
  /** Selector of the effective focus target (resolved active descendant or activeElement). */
  effectiveSelector: string;
  /** Structural DOM path of the effective focus target. */
  effectiveDomPath: string;
  /** Role of the effective focus target (from AXTree or DOM). */
  effectiveRole: string;
  /** Accessible name of the effective focus target. */
  effectiveName: string;
  /** True when the effective target is an item in a homogeneous WAI-ARIA collection. */
  collection: CollectionQuotientInfo;
  quotientPos: QuotientPos;
  quotientDisabled: boolean;
  quotientSelected: boolean;
  /** Concrete unquotiented DOM identity (`activeDomPath::effectiveDomPath`). */
  concreteNodeKey: string;
  axRole: string;
  axName: string;
  axIgnored: boolean;
}

export interface OcclusionSample {
  x: number;
  y: number;
  hitSelfOrDescendant: boolean;
  hitTransparentAncestor: boolean;
  hitOpaqueCovering: boolean;
  hitBackendNodeId?: number;
  coveringSelector?: string;
  coveringTag?: string;
  coveringRole?: string;
  coveringOpacity?: number;
}

export interface OcclusionResult {
  checked: boolean;
  targetSelector: string;
  targetDomPath: string;
  targetRect: Rect;
  totalPoints: number;
  obscuredPoints: number;
  obscuredFraction: number;
  /** WCAG 2.4.11 Level AA threshold: 100% obscured (9/9 grid points hit opaque covering node). */
  fullyObscured: boolean;
  partiallyObscured: boolean;
  coveringSelector?: string;
  coveringSummary?: string;
  samples: OcclusionSample[];
}

export interface ModalState {
  modalOpen: boolean;
  modalSelector: string | null;
  modalDomPath: string | null;
  modalRole: string | null;
  modalName: string | null;
  focusInsideModal: boolean;
}

export type PredicateName =
  | 'modalOpen'
  | 'focusInsideModal'
  | 'focusOnInvoker'
  | 'hasActiveDescendant'
  | 'activeDescendantValidInAXTree'
  | 'hasFocusedInteractiveElement'
  | 'focusFullyObscured';

export type StatePredicates = Record<PredicateName, boolean>;

export interface CanonicalState {
  id: string;
  canonicalKey: string;
  focus: EffectiveFocusState;
  modal: ModalState;
  occlusion: OcclusionResult;
  expandedControlsSignature: string;
  inCompositeContext: boolean;
  pageHasFocusableOutsideWidget: boolean;
  /** Structural DOM paths of all visible enabled tabbable elements on the page. */
  pageTabbableDomPaths: string[];
  scrollY: number;
  invokerDomPath: string | null;
  invokerSelector: string | null;
  predicates: StatePredicates;
}

export interface StateTransition {
  fromStateId: string;
  key: KeyAction;
  toStateId: string;
  isSelfLoop: boolean;
  concreteNodeChanged: boolean;
}

export interface Violation {
  code: ViolationCode;
  wcagCriterion: string;
  wcagLevel: 'A' | 'AA';
  wcagTitle: string;
  message: string;
  trace: KeyAction[];
  stateId: string;
  evidence: Record<string, unknown>;
  replayVerified?: boolean;
  replayError?: string;
}

export interface ExplorationStats {
  exploredStates: number;
  rawDistinctConcreteNodes: number;
  /** Total concrete items across explored homogeneous collections collapsed into 4-class quotient states. */
  collectionItemsAbstracted: number;
  /** Canonical states representing collection items (e.g., <= 4 per collection). */
  collectionCanonicalStates: number;
  /** Effective concrete state space covered via collection quotienting. */
  quotientRepresentedConcreteStates: number;
  /** Compression ratio (`quotientRepresentedConcreteStates / exploredStates`). */
  quotientCompressionRatio: number;
  totalTransitions: number;
  replaysPerformed: number;
  maxDepthReached: number;
  budgetExhausted: boolean;
  durationMs: number;
  sccCount: number;
  trapSccCount: number;
}

export interface VerifyOptions {
  maxStates?: number;
  maxDepth?: number;
  maxTransitions?: number;
  viewport?: { width: number; height: number };
  settleFrames?: number;
  actionTimeoutMs?: number;
}

export interface ResolvedVerifyOptions {
  maxStates: number;
  maxDepth: number;
  maxTransitions: number;
  viewport: { width: number; height: number };
  settleFrames: number;
  actionTimeoutMs: number;
}

export const DEFAULT_VERIFY_OPTIONS: ResolvedVerifyOptions = {
  maxStates: 64,
  maxDepth: 12,
  maxTransitions: 250,
  viewport: { width: 1280, height: 720 },
  settleFrames: 2,
  actionTimeoutMs: 15000,
};

export interface A11yBbcResult {
  url: string;
  initialStateId: string;
  states: CanonicalState[];
  transitions: StateTransition[];
  violations: Violation[];
  stats: ExplorationStats;
  bounds: {
    maxStates: number;
    maxDepth: number;
    maxTransitions: number;
  };
}

export interface ArtifactSummary {
  fixtureId: string;
  url: string;
  earlPath: string;
  witnessPath: string | null;
  verifiedViolationsCount: number;
  totalViolationsCount: number;
}
