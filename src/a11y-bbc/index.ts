/**
 * Public entrypoint for the A11y-BBC Deterministic Verification Core.
 */

export {
  DEFAULT_VERIFY_OPTIONS,
  ACTIVATION_KEYS,
  COMPOSITE_NAV_KEYS,
  FULL_INPUT_ALPHABET,
  STRUCTURAL_EXIT_KEYS,
  WCAG_CRITERIA_META,
  type A11yBbcResult,
  type ActiveDescendantCheck,
  type ActiveDescendantFailureReason,
  type ArtifactSummary,
  type CanonicalState,
  type CollectionQuotientInfo,
  type EffectiveFocusState,
  type ElementSummary,
  type ExplorationStats,
  type KeyAction,
  type ModalState,
  type OcclusionResult,
  type OcclusionSample,
  type PredicateName,
  type QuotientPos,
  type Rect,
  type ResolvedVerifyOptions,
  type StatePredicates,
  type StateTransition,
  type VerifyOptions,
  type Violation,
  type ViolationCode,
  type WcagCriterionMeta,
} from './types.js';

export {
  COMPOSITOR_FREEZE_CSS,
  attachCdpSnapshotter,
  type CdpSnapshotHandle,
} from './cdp-snapshot.js';

export {
  Ltlf,
  SafetyLtlfMonitor,
  WCAG_SAFETY_SPECS,
  detectKeyboardTrapSccs,
  evaluateSafetySpecOnTrace,
  progressLtlf,
  satisfiedAtTraceEnd,
  type LtlfFormula,
  type LtlfTraceCheckResult,
  type SafetySpec,
  type TarjanTrapAnalysis,
  type TrapSccFinding,
} from './ltlf-monitor.js';

export {
  dispatchKeyAction,
  isLocalhostUrl,
  resolveVerifyOptions,
  selectAlphabetForState,
  verifyPageWithA11yBBC,
} from './bfs-verifier.js';

export {
  emitEarlCertificate,
  emitPlaywrightWitness,
  replayAndEmitArtifacts,
  replayAndVerifyViolation,
  type ReplayVerificationOutcome,
} from './witness.js';
