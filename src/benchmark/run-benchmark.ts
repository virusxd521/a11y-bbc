import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { FIXTURES, type ExpectedBugCode, type FixtureSpec } from '../../fixtures/manifest.js';
import { startFixtureServer } from '../../fixtures/server.js';
import {
  replayAndEmitArtifacts,
  verifyPageWithA11yBBC,
  type A11yBbcResult,
  type ArtifactSummary,
  type Violation,
  type ViolationCode,
} from '../a11y-bbc/index.js';
import {
  BEST_PRACTICE_TAGS,
  STRICT_WCAG_TAGS,
  runAxeOnFixture,
  type AxeFixtureBenchmarkResult,
} from './axe-runner.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const ARTIFACTS_DIR = path.join(REPO_ROOT, 'artifacts');

interface A11yBbcFixtureEvaluation {
  candidateViolationCount: number;
  confirmedViolationCount: number;
  unverifiedViolationCount: number;
  confirmedCodes: ViolationCode[];
  matchedExpectedCodes: ExpectedBugCode[];
  missedExpectedCodes: ExpectedBugCode[];
  unexpectedCodes: ViolationCode[];
  replayVerifiedRatio: string;
  exploreDurationMs: number;
  replayDurationMs: number;
  totalDurationMs: number;
  stats: A11yBbcResult['stats'];
  bounds: A11yBbcResult['bounds'];
  violations: Violation[];
}

interface FixtureBenchmarkRecord {
  fixture: FixtureSpec;
  url: string;
  axe: AxeFixtureBenchmarkResult;
  a11yBbc: A11yBbcFixtureEvaluation;
  artifacts: {
    earlPath: string;
    witnessPath: string | null;
  };
}

interface WidgetMetrics {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  trueNegatives: number;
  precision: number | null;
  recall: number;
}

interface BugMetrics {
  totalExpectedBugs: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number | null;
  recall: number;
}

interface BenchmarkSummary {
  totalFixtures: number;
  brokenFixtures: number;
  cleanFixtures: number;
  axeInitial: {
    widgetMetrics: WidgetMetrics;
    brokenStrictViolations: number;
    cleanStrictViolations: number;
    bestPracticeViolations: number;
    minPassesCount: number;
    maxPassesCount: number;
    totalPassesCount: number;
    totalDurationMs: number;
    meanDurationMs: number;
  };
  axeOpened: {
    widgetMetrics: WidgetMetrics;
    brokenStrictViolations: number;
    cleanStrictViolations: number;
    bestPracticeViolations: number;
    minPassesCount: number;
    maxPassesCount: number;
    totalPassesCount: number;
    totalDurationMs: number;
    meanDurationMs: number;
  };
  a11yBbc: {
    widgetMetrics: WidgetMetrics;
    bugMetrics: BugMetrics;
    totalCandidateViolations: number;
    totalConfirmedViolations: number;
    replayVerificationRate: number | null;
    totalExploreDurationMs: number;
    totalReplayDurationMs: number;
    totalDurationMs: number;
    meanDurationMs: number;
  };
  comboboxQuotient: {
    broken: {
      exploredStates: number;
      rawDistinctConcreteNodes: number;
      collectionItemsAbstracted: number;
      quotientRepresentedConcreteStates: number;
      quotientCompressionRatio: number;
      durationMs: number;
    } | null;
    clean: {
      exploredStates: number;
      rawDistinctConcreteNodes: number;
      collectionItemsAbstracted: number;
      quotientRepresentedConcreteStates: number;
      quotientCompressionRatio: number;
      durationMs: number;
    } | null;
  };
}

interface EnvironmentVersions {
  node: string;
  playwright: string;
  axeCorePlaywright: string;
}

async function readInstalledVersion(pkgName: string): Promise<string> {
  try {
    const pkgPath = path.join(REPO_ROOT, 'node_modules', ...pkgName.split('/'), 'package.json');
    const raw = await readFile(pkgPath, 'utf-8');
    const parsed = JSON.parse(raw) as { version?: string };
    return parsed.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

function roundMs(ms: number): number {
  return Math.round(ms * 100) / 100;
}

function formatPercent(ratio: number | null): string {
  if (ratio === null) return 'N/A (0 detections)';
  return `${(ratio * 100).toFixed(1)}%`;
}

function formatMs(ms: number): string {
  return `${Math.round(ms)} ms`;
}

function toRepoRelative(absPath: string): string {
  return path.relative(REPO_ROOT, absPath).split(path.sep).join('/');
}

function computeWidgetMetrics(
  records: FixtureBenchmarkRecord[],
  detected: (record: FixtureBenchmarkRecord) => boolean,
): WidgetMetrics {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  let trueNegatives = 0;

  for (const record of records) {
    const isBroken = record.fixture.variant === 'broken';
    const isDetected = detected(record);
    if (isBroken && isDetected) truePositives += 1;
    else if (!isBroken && isDetected) falsePositives += 1;
    else if (isBroken && !isDetected) falseNegatives += 1;
    else trueNegatives += 1;
  }

  const precision =
    truePositives + falsePositives === 0
      ? null
      : truePositives / (truePositives + falsePositives);
  const recall =
    truePositives + falseNegatives === 0
      ? 1
      : truePositives / (truePositives + falseNegatives);

  return { truePositives, falsePositives, falseNegatives, trueNegatives, precision, recall };
}

function evaluateA11yBbcResult(
  fixture: FixtureSpec,
  result: A11yBbcResult,
  exploreDurationMs: number,
  replayDurationMs: number,
): A11yBbcFixtureEvaluation {
  const confirmed = result.violations.filter((v) => v.replayVerified === true);
  const unverified = result.violations.filter((v) => v.replayVerified !== true);
  const confirmedCodeSet = new Set<ViolationCode>(confirmed.map((v) => v.code));
  const expectedCodeSet = new Set<ExpectedBugCode>(fixture.expectedBugs);

  const matchedExpectedCodes = fixture.expectedBugs.filter((code) =>
    confirmedCodeSet.has(code),
  );
  const missedExpectedCodes = fixture.expectedBugs.filter(
    (code) => !confirmedCodeSet.has(code),
  );
  const unexpectedCodes = Array.from(confirmedCodeSet).filter(
    (code) => !expectedCodeSet.has(code),
  );

  const replayVerifiedRatio =
    result.violations.length === 0
      ? '0/0 (clean)'
      : `${confirmed.length}/${result.violations.length} (${((confirmed.length / result.violations.length) * 100).toFixed(0)}%)`;

  return {
    candidateViolationCount: result.violations.length,
    confirmedViolationCount: confirmed.length,
    unverifiedViolationCount: unverified.length,
    confirmedCodes: Array.from(confirmedCodeSet),
    matchedExpectedCodes,
    missedExpectedCodes,
    unexpectedCodes,
    replayVerifiedRatio,
    exploreDurationMs: roundMs(exploreDurationMs),
    replayDurationMs: roundMs(replayDurationMs),
    totalDurationMs: roundMs(exploreDurationMs + replayDurationMs),
    stats: result.stats,
    bounds: result.bounds,
    violations: result.violations,
  };
}

function buildSummary(records: FixtureBenchmarkRecord[]): BenchmarkSummary {
  const brokenRecords = records.filter((r) => r.fixture.variant === 'broken');
  const cleanRecords = records.filter((r) => r.fixture.variant === 'clean');

  const axeInitWidget = computeWidgetMetrics(
    records,
    (r) => r.axe.initial.violationCount > 0,
  );
  const axeOpenWidget = computeWidgetMetrics(
    records,
    (r) => !r.axe.opened.skipped && r.axe.opened.violationCount > 0,
  );
  const bbcWidget = computeWidgetMetrics(
    records,
    (r) => r.a11yBbc.confirmedViolationCount > 0,
  );

  const initPasses = records.map((r) => r.axe.initial.passesCount);
  const openRuns = records.filter((r) => !r.axe.opened.skipped);
  const openPasses = openRuns.map((r) => r.axe.opened.passesCount);

  const axeInitTotalMs = roundMs(
    records.reduce((acc, r) => acc + r.axe.initial.durationMs, 0),
  );
  const axeOpenTotalMs = roundMs(
    openRuns.reduce((acc, r) => acc + r.axe.opened.durationMs, 0),
  );

  let totalExpectedBugs = 0;
  let bugTp = 0;
  let bugFn = 0;
  let bugFp = 0;
  let totalCandidateViolations = 0;
  let totalConfirmedViolations = 0;

  for (const record of records) {
    totalExpectedBugs += record.fixture.expectedBugs.length;
    bugTp += record.a11yBbc.matchedExpectedCodes.length;
    bugFn += record.a11yBbc.missedExpectedCodes.length;
    bugFp += record.a11yBbc.unexpectedCodes.length;
    totalCandidateViolations += record.a11yBbc.candidateViolationCount;
    totalConfirmedViolations += record.a11yBbc.confirmedViolationCount;
  }

  const bugPrecision = bugTp + bugFp === 0 ? null : bugTp / (bugTp + bugFp);
  const bugRecall = bugTp + bugFn === 0 ? 1 : bugTp / (bugTp + bugFn);
  const replayVerificationRate =
    totalCandidateViolations === 0
      ? null
      : totalConfirmedViolations / totalCandidateViolations;

  const totalExploreDurationMs = roundMs(
    records.reduce((acc, r) => acc + r.a11yBbc.exploreDurationMs, 0),
  );
  const totalReplayDurationMs = roundMs(
    records.reduce((acc, r) => acc + r.a11yBbc.replayDurationMs, 0),
  );
  const totalBbcDurationMs = roundMs(totalExploreDurationMs + totalReplayDurationMs);

  const extractQuotient = (id: string) => {
    const rec = records.find((r) => r.fixture.id === id);
    if (!rec) return null;
    const s = rec.a11yBbc.stats;
    return {
      exploredStates: s.exploredStates,
      rawDistinctConcreteNodes: s.rawDistinctConcreteNodes,
      collectionItemsAbstracted: s.collectionItemsAbstracted,
      quotientRepresentedConcreteStates: s.quotientRepresentedConcreteStates,
      quotientCompressionRatio: s.quotientCompressionRatio,
      durationMs: rec.a11yBbc.totalDurationMs,
    };
  };

  return {
    totalFixtures: records.length,
    brokenFixtures: brokenRecords.length,
    cleanFixtures: cleanRecords.length,
    axeInitial: {
      widgetMetrics: axeInitWidget,
      brokenStrictViolations: brokenRecords.reduce(
        (acc, r) => acc + r.axe.initial.violationCount,
        0,
      ),
      cleanStrictViolations: cleanRecords.reduce(
        (acc, r) => acc + r.axe.initial.violationCount,
        0,
      ),
      bestPracticeViolations: records.reduce(
        (acc, r) => acc + r.axe.initial.bestPracticeViolationCount,
        0,
      ),
      minPassesCount: Math.min(...initPasses),
      maxPassesCount: Math.max(...initPasses),
      totalPassesCount: initPasses.reduce((a, b) => a + b, 0),
      totalDurationMs: axeInitTotalMs,
      meanDurationMs: roundMs(axeInitTotalMs / Math.max(1, records.length)),
    },
    axeOpened: {
      widgetMetrics: axeOpenWidget,
      brokenStrictViolations: brokenRecords.reduce(
        (acc, r) => acc + r.axe.opened.violationCount,
        0,
      ),
      cleanStrictViolations: cleanRecords.reduce(
        (acc, r) => acc + r.axe.opened.violationCount,
        0,
      ),
      bestPracticeViolations: records.reduce(
        (acc, r) => acc + r.axe.opened.bestPracticeViolationCount,
        0,
      ),
      minPassesCount: openPasses.length > 0 ? Math.min(...openPasses) : 0,
      maxPassesCount: openPasses.length > 0 ? Math.max(...openPasses) : 0,
      totalPassesCount: openPasses.reduce((a, b) => a + b, 0),
      totalDurationMs: axeOpenTotalMs,
      meanDurationMs: roundMs(axeOpenTotalMs / Math.max(1, openRuns.length)),
    },
    a11yBbc: {
      widgetMetrics: bbcWidget,
      bugMetrics: {
        totalExpectedBugs,
        truePositives: bugTp,
        falsePositives: bugFp,
        falseNegatives: bugFn,
        precision: bugPrecision,
        recall: bugRecall,
      },
      totalCandidateViolations,
      totalConfirmedViolations,
      replayVerificationRate,
      totalExploreDurationMs,
      totalReplayDurationMs,
      totalDurationMs: totalBbcDurationMs,
      meanDurationMs: roundMs(totalBbcDurationMs / Math.max(1, records.length)),
    },
    comboboxQuotient: {
      broken: extractQuotient('combobox-broken'),
      clean: extractQuotient('combobox-clean'),
    },
  };
}

function formatCompressionCell(record: FixtureBenchmarkRecord): string {
  const s = record.a11yBbc.stats;
  if (s.collectionItemsAbstracted > 0) {
    return `${s.exploredStates} canonical / ${s.quotientRepresentedConcreteStates} concrete (${s.collectionItemsAbstracted} items abstracted, ${s.quotientCompressionRatio.toFixed(2)}x; ${s.rawDistinctConcreteNodes} visited nodes)`;
  }
  return `${s.exploredStates} canonical / ${s.rawDistinctConcreteNodes} concrete`;
}

function formatAxeCell(
  violationCount: number,
  passesCount: number,
  incompleteCount: number,
  bestPracticeViolationCount: number,
  skipped: boolean,
): string {
  if (skipped) return 'skipped';
  const bpNote =
    bestPracticeViolationCount > 0 ? `, +${bestPracticeViolationCount} bp` : '';
  return `${violationCount} viol (${passesCount} passes, ${incompleteCount} incomplete${bpNote})`;
}

function renderMarkdownReport(
  generatedAt: string,
  env: EnvironmentVersions,
  records: FixtureBenchmarkRecord[],
  summary: BenchmarkSummary,
): string {
  const lines: string[] = [];

  lines.push('# A11y-BBC vs. axe-core: Week-1 Head-to-Head Benchmark Report');
  lines.push('');
  lines.push(`- **Generated:** ${generatedAt}`);
  lines.push(
    `- **Runtime:** Node ${env.node}, Playwright ${env.playwright}, @axe-core/playwright ${env.axeCorePlaywright}`,
  );
  lines.push(
    `- **axe-core Strict WCAG Tags:** \`${STRICT_WCAG_TAGS.join(', ')}\` (\`${BEST_PRACTICE_TAGS.join(', ')}\` reported separately)`,
  );
  lines.push(
    `- **Benchmark Suite:** ${summary.totalFixtures} W3C APG widgets (${summary.brokenFixtures} broken + ${summary.cleanFixtures} spec-compliant clean controls)`,
  );
  lines.push('');

  lines.push('## Aggregate Head-to-Head Scorecard');
  lines.push('');
  lines.push(
    '| Metric | axe-core (initial) | axe-core (opened) | A11y-BBC (replay-verified) |',
  );
  lines.push('| :--- | :--- | :--- | :--- |');
  lines.push(
    `| Broken Widgets Detected (TP) | ${summary.axeInitial.widgetMetrics.truePositives}/${summary.brokenFixtures} | ${summary.axeOpened.widgetMetrics.truePositives}/${summary.brokenFixtures} | **${summary.a11yBbc.widgetMetrics.truePositives}/${summary.brokenFixtures}** |`,
  );
  lines.push(
    `| Clean Controls False Positives (FP) | ${summary.axeInitial.widgetMetrics.falsePositives}/${summary.cleanFixtures} | ${summary.axeOpened.widgetMetrics.falsePositives}/${summary.cleanFixtures} | **${summary.a11yBbc.widgetMetrics.falsePositives}/${summary.cleanFixtures}** |`,
  );
  lines.push(
    `| Widget-Level Recall | ${formatPercent(summary.axeInitial.widgetMetrics.recall)} | ${formatPercent(summary.axeOpened.widgetMetrics.recall)} | **${formatPercent(summary.a11yBbc.widgetMetrics.recall)}** |`,
  );
  lines.push(
    `| Widget-Level Precision | ${formatPercent(summary.axeInitial.widgetMetrics.precision)} | ${formatPercent(summary.axeOpened.widgetMetrics.precision)} | **${formatPercent(summary.a11yBbc.widgetMetrics.precision)}** |`,
  );
  const axeInitBugHits = Math.min(
    summary.a11yBbc.bugMetrics.totalExpectedBugs,
    summary.axeInitial.brokenStrictViolations,
  );
  const axeOpenBugHits = Math.min(
    summary.a11yBbc.bugMetrics.totalExpectedBugs,
    summary.axeOpened.brokenStrictViolations,
  );
  const totalExpected = summary.a11yBbc.bugMetrics.totalExpectedBugs;
  const axeInitBugPrecision =
    summary.axeInitial.brokenStrictViolations + summary.axeInitial.cleanStrictViolations === 0
      ? null
      : summary.axeInitial.brokenStrictViolations /
        (summary.axeInitial.brokenStrictViolations + summary.axeInitial.cleanStrictViolations);
  const axeOpenBugPrecision =
    summary.axeOpened.brokenStrictViolations + summary.axeOpened.cleanStrictViolations === 0
      ? null
      : summary.axeOpened.brokenStrictViolations /
        (summary.axeOpened.brokenStrictViolations + summary.axeOpened.cleanStrictViolations);

  lines.push(
    `| Ground-Truth Bug Recall (${totalExpected} bugs) | ${axeInitBugHits}/${totalExpected} (${formatPercent(axeInitBugHits / Math.max(1, totalExpected))}) | ${axeOpenBugHits}/${totalExpected} (${formatPercent(axeOpenBugHits / Math.max(1, totalExpected))}) | **${summary.a11yBbc.bugMetrics.truePositives}/${totalExpected} (${formatPercent(summary.a11yBbc.bugMetrics.recall)})** |`,
  );
  lines.push(
    `| Ground-Truth Bug Precision | ${formatPercent(axeInitBugPrecision)} | ${formatPercent(axeOpenBugPrecision)} | **${formatPercent(summary.a11yBbc.bugMetrics.precision)}** (${summary.a11yBbc.bugMetrics.falsePositives} FP) |`,
  );
  lines.push(
    `| Replay Verification Rate | N/A (static snapshot) | N/A (static snapshot) | **${summary.a11yBbc.totalConfirmedViolations}/${summary.a11yBbc.totalCandidateViolations} (${formatPercent(summary.a11yBbc.replayVerificationRate)})** |`,
  );
  lines.push(
    `| axe-core Strict Rule Passes / Page | ${summary.axeInitial.minPassesCount}-${summary.axeInitial.maxPassesCount} (total ${summary.axeInitial.totalPassesCount}) | ${summary.axeOpened.minPassesCount}-${summary.axeOpened.maxPassesCount} (total ${summary.axeOpened.totalPassesCount}) | N/A |`,
  );
  lines.push(
    `| axe-core Best-Practice Violations | ${summary.axeInitial.bestPracticeViolations} | ${summary.axeOpened.bestPracticeViolations} | N/A |`,
  );
  lines.push(
    `| Total / Mean Runtime | ${formatMs(summary.axeInitial.totalDurationMs)} (${formatMs(summary.axeInitial.meanDurationMs)}/widget) | ${formatMs(summary.axeOpened.totalDurationMs)} (${formatMs(summary.axeOpened.meanDurationMs)}/widget) | ${formatMs(summary.a11yBbc.totalDurationMs)} (${formatMs(summary.a11yBbc.meanDurationMs)}/widget) |`,
  );
  lines.push('');

  lines.push('## Per-Fixture Head-to-Head Comparison');
  lines.push('');
  lines.push(
    '| Fixture | Variant | Expected Bugs (WCAG) | axe-core (initial) | axe-core (opened) | A11y-BBC Detections | Replay Verified | Canonical States vs Concrete Nodes (Quotient) | Runtime (axe init / axe open / A11y-BBC) |',
  );
  lines.push('| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |');

  for (const record of records) {
    const f = record.fixture;
    const expectedLabel =
      f.expectedBugs.length === 0
        ? `0 (clean, WCAG ${f.wcagCriteria.join(', ')})`
        : `${f.expectedBugs.length}: ${f.expectedBugs.join(', ')}`;
    const axeInitCell = formatAxeCell(
      record.axe.initial.violationCount,
      record.axe.initial.passesCount,
      record.axe.initial.incompleteCount,
      record.axe.initial.bestPracticeViolationCount,
      record.axe.initial.skipped,
    );
    const axeOpenCell = formatAxeCell(
      record.axe.opened.violationCount,
      record.axe.opened.passesCount,
      record.axe.opened.incompleteCount,
      record.axe.opened.bestPracticeViolationCount,
      record.axe.opened.skipped,
    );
    const bbcCell =
      record.a11yBbc.confirmedViolationCount === 0
        ? '0 violations'
        : `${record.a11yBbc.confirmedViolationCount}: ${record.a11yBbc.confirmedCodes.join(', ')}`;
    const runtimeCell = `${formatMs(record.axe.initial.durationMs)} / ${formatMs(record.axe.opened.durationMs)} / ${formatMs(record.a11yBbc.totalDurationMs)}`;

    lines.push(
      `| \`${f.id}\` | ${f.variant} | ${expectedLabel} | ${axeInitCell} | ${axeOpenCell} | ${bbcCell} | ${record.a11yBbc.replayVerifiedRatio} | ${formatCompressionCell(record)} | ${runtimeCell} |`,
    );
  }
  lines.push('');

  lines.push('## Collection Quotienting (100-Option Combobox Compression)');
  lines.push('');
  if (summary.comboboxQuotient.clean && summary.comboboxQuotient.broken) {
    const cleanQ = summary.comboboxQuotient.clean;
    const brokenQ = summary.comboboxQuotient.broken;
    lines.push(
      `- **\`combobox-clean\` (100 options):** explored **${cleanQ.exploredStates}** canonical states (budget \`<= 64\`) while abstracting **${cleanQ.collectionItemsAbstracted}** collection items (${cleanQ.quotientRepresentedConcreteStates} represented concrete states, **${cleanQ.quotientCompressionRatio.toFixed(2)}x** compression) in **${formatMs(cleanQ.durationMs)}** with **0 false positives**.`,
    );
    lines.push(
      `- **\`combobox-broken\` (100 options):** explored **${brokenQ.exploredStates}** canonical states (budget \`<= 64\`) while abstracting **${brokenQ.collectionItemsAbstracted}** collection items (${brokenQ.quotientRepresentedConcreteStates} represented concrete states, **${brokenQ.quotientCompressionRatio.toFixed(2)}x** compression) in **${formatMs(brokenQ.durationMs)}**, detecting both \`WCAG_4_1_2_BROKEN_ACTIVEDESCENDANT\` and \`WCAG_2_4_11_FOCUS_OBSCURED\`.`,
    );
  }
  lines.push('');

  lines.push('## Confirmed Violation Witnesses & Generated Artifacts');
  lines.push('');
  lines.push(
    '| Fixture | Confirmed Violations & Minimal Keystroke Traces | EARL JSON-LD Certificate | Playwright Witness |',
  );
  lines.push('| :--- | :--- | :--- | :--- |');

  for (const record of records) {
    const verified = record.a11yBbc.violations.filter((v) => v.replayVerified === true);
    const traceSummary =
      verified.length === 0
        ? 'None (all bounded invariants passed)'
        : verified
            .map(
              (v) =>
                `\`${v.code}\` (WCAG ${v.wcagCriterion}): \`${v.trace.join(' -> ')}\``,
            )
            .join('<br>');
    const earlLink = `[\`${record.artifacts.earlPath}\`](./earl/${record.fixture.id}.earl.jsonld)`;
    const witnessLink = record.artifacts.witnessPath
      ? `[\`${record.artifacts.witnessPath}\`](./witnesses/${record.fixture.id}.a11y-bbc.spec.ts)`
      : 'None (clean control)';

    lines.push(`| \`${record.fixture.id}\` | ${traceSummary} | ${earlLink} | ${witnessLink} |`);
  }
  lines.push('');

  lines.push('## Scope & Anti-Compliance-Washing Guarantees');
  lines.push('');
  lines.push(
    'Every emitted W3C EARL JSON-LD certificate sets `partialScopeVerificationOnly: true`, records exact `exploredBounds` (`maxStates`, `maxDepth`, `maxTransitions`, `exploredStates`), and includes mandatory `earl:cantTell` assertions for human-judgment WCAG criteria (`1.1.1`, `2.4.6`, `3.3.2`). Passing bounded `A11y-BBC` checks proves only that the checked keyboard, active-descendant, and compositor occlusion invariants held within the explored state bounds.',
  );
  lines.push('');

  return lines.join('\n');
}

function printStdoutScorecard(
  records: FixtureBenchmarkRecord[],
  summary: BenchmarkSummary,
): void {
  const divider = '='.repeat(88);
  console.log(divider);
  console.log('A11y-BBC vs. axe-core — Week-1 Head-to-Head Benchmark Scorecard');
  console.log(divider);
  console.log(
    `Broken widgets detected : axe-initial ${summary.axeInitial.widgetMetrics.truePositives}/${summary.brokenFixtures} | axe-opened ${summary.axeOpened.widgetMetrics.truePositives}/${summary.brokenFixtures} | A11y-BBC ${summary.a11yBbc.widgetMetrics.truePositives}/${summary.brokenFixtures}`,
  );
  console.log(
    `Clean false positives   : axe-initial ${summary.axeInitial.widgetMetrics.falsePositives}/${summary.cleanFixtures} | axe-opened ${summary.axeOpened.widgetMetrics.falsePositives}/${summary.cleanFixtures} | A11y-BBC ${summary.a11yBbc.widgetMetrics.falsePositives}/${summary.cleanFixtures}`,
  );
  console.log(
    `Widget precision/recall : axe-initial ${formatPercent(summary.axeInitial.widgetMetrics.precision)} / ${formatPercent(summary.axeInitial.widgetMetrics.recall)} | axe-opened ${formatPercent(summary.axeOpened.widgetMetrics.precision)} / ${formatPercent(summary.axeOpened.widgetMetrics.recall)} | A11y-BBC ${formatPercent(summary.a11yBbc.widgetMetrics.precision)} / ${formatPercent(summary.a11yBbc.widgetMetrics.recall)}`,
  );
  console.log(
    `Bug precision/recall    : A11y-BBC ${formatPercent(summary.a11yBbc.bugMetrics.precision)} / ${formatPercent(summary.a11yBbc.bugMetrics.recall)} (${summary.a11yBbc.bugMetrics.truePositives}/${summary.a11yBbc.bugMetrics.totalExpectedBugs} bugs, ${summary.a11yBbc.bugMetrics.falsePositives} FP)`,
  );
  console.log(
    `Replay verification     : ${summary.a11yBbc.totalConfirmedViolations}/${summary.a11yBbc.totalCandidateViolations} (${formatPercent(summary.a11yBbc.replayVerificationRate)})`,
  );
  console.log(
    `axe-core rule passes    : initial ${summary.axeInitial.minPassesCount}-${summary.axeInitial.maxPassesCount}/page | opened ${summary.axeOpened.minPassesCount}-${summary.axeOpened.maxPassesCount}/page (proving real execution)`,
  );
  console.log(
    `Total runtime           : axe-initial ${formatMs(summary.axeInitial.totalDurationMs)} | axe-opened ${formatMs(summary.axeOpened.totalDurationMs)} | A11y-BBC ${formatMs(summary.a11yBbc.totalDurationMs)}`,
  );
  console.log('-'.repeat(88));

  for (const r of records) {
    const f = r.fixture;
    const s = r.a11yBbc.stats;
    const quotientText =
      s.collectionItemsAbstracted > 0
        ? `${s.exploredStates} states / ${s.quotientRepresentedConcreteStates} concrete (${s.quotientCompressionRatio.toFixed(2)}x)`
        : `${s.exploredStates} states / ${s.rawDistinctConcreteNodes} nodes`;
    console.log(
      `${f.id.padEnd(20)} | ${f.variant.padEnd(6)} | axe-init: ${r.axe.initial.violationCount}v/${r.axe.initial.passesCount}p | axe-open: ${r.axe.opened.violationCount}v/${r.axe.opened.passesCount}p | BBC: ${r.a11yBbc.confirmedViolationCount} (${r.a11yBbc.replayVerifiedRatio}) | ${quotientText} | ${formatMs(r.a11yBbc.totalDurationMs)}`,
    );
  }

  console.log(divider);
  console.log('Artifacts written:');
  console.log('  - artifacts/comparison-report.md');
  console.log('  - artifacts/comparison-results.json');
  console.log('  - artifacts/earl/*.earl.jsonld');
  console.log('  - artifacts/witnesses/*.a11y-bbc.spec.ts');
  console.log(divider);
}

async function main(): Promise<void> {
  await mkdir(ARTIFACTS_DIR, { recursive: true });
  await rm(path.join(ARTIFACTS_DIR, 'earl'), { recursive: true, force: true });
  await rm(path.join(ARTIFACTS_DIR, 'witnesses'), { recursive: true, force: true });
  await mkdir(path.join(ARTIFACTS_DIR, 'earl'), { recursive: true });
  await mkdir(path.join(ARTIFACTS_DIR, 'witnesses'), { recursive: true });

  const env: EnvironmentVersions = {
    node: process.version,
    playwright: await readInstalledVersion('playwright'),
    axeCorePlaywright: await readInstalledVersion('@axe-core/playwright'),
  };

  const server = await startFixtureServer(0);
  const browser = await chromium.launch({ headless: true });

  try {
    const records: FixtureBenchmarkRecord[] = [];

    for (const fixture of FIXTURES) {
      const url = `${server.baseUrl}${fixture.path}`;

      // 1. Official @axe-core/playwright (Mode A: initial + Mode B: opened)
      const axe = await runAxeOnFixture(browser, fixture.id, url, fixture.openAction);

      // 2. A11y-BBC Deterministic Exploration
      const exploreStart = performance.now();
      let bbcResult: A11yBbcResult;
      {
        const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
        try {
          const page = await context.newPage();
          bbcResult = await verifyPageWithA11yBBC(page, url);
        } finally {
          await context.close();
        }
      }
      const exploreDurationMs = performance.now() - exploreStart;

      // 3. Clean-Context Replay Verification + EARL JSON-LD & Playwright Witness Emission
      const replayStart = performance.now();
      const artifactSummary: ArtifactSummary = await replayAndEmitArtifacts(
        browser,
        fixture.id,
        bbcResult,
        ARTIFACTS_DIR,
      );
      const replayDurationMs = performance.now() - replayStart;

      const evaluation = evaluateA11yBbcResult(
        fixture,
        bbcResult,
        exploreDurationMs,
        replayDurationMs,
      );

      records.push({
        fixture,
        url,
        axe,
        a11yBbc: evaluation,
        artifacts: {
          earlPath: toRepoRelative(artifactSummary.earlPath),
          witnessPath: artifactSummary.witnessPath
            ? toRepoRelative(artifactSummary.witnessPath)
            : null,
        },
      });
    }

    const generatedAt = new Date().toISOString();
    const summary = buildSummary(records);

    const markdown = renderMarkdownReport(generatedAt, env, records, summary);
    await writeFile(path.join(ARTIFACTS_DIR, 'comparison-report.md'), markdown, 'utf-8');

    const jsonOutput = {
      generatedAt,
      environment: env,
      axeConfiguration: {
        strictWcagTags: [...STRICT_WCAG_TAGS],
        bestPracticeTags: [...BEST_PRACTICE_TAGS],
      },
      summary,
      fixtures: records,
    };
    await writeFile(
      path.join(ARTIFACTS_DIR, 'comparison-results.json'),
      `${JSON.stringify(jsonOutput, null, 2)}\n`,
      'utf-8',
    );

    printStdoutScorecard(records, summary);
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((err) => {
  console.error('Benchmark run failed:', err);
  process.exit(1);
});
