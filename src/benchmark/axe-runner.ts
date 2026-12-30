import { performance } from 'node:perf_hooks';
import { AxeBuilder } from '@axe-core/playwright';
import type { Browser, Page } from 'playwright';
import type { FixtureOpenAction } from '../../fixtures/manifest.js';

export const STRICT_WCAG_TAGS = [
  'wcag2a',
  'wcag2aa',
  'wcag21a',
  'wcag21aa',
  'wcag22aa',
] as const;

export const BEST_PRACTICE_TAGS = ['best-practice'] as const;

export interface AxeViolationSummary {
  id: string;
  impact: string | null;
  description: string;
  help: string;
  helpUrl: string;
  tags: string[];
  nodeCount: number;
  targets: string[];
}

export interface AxeModeResult {
  mode: 'initial' | 'opened';
  skipped: boolean;
  skipReason?: string;
  actionDescription?: string;
  /** Strict WCAG 2.0 / 2.1 / 2.2 Level A & AA violations */
  violations: AxeViolationSummary[];
  violationCount: number;
  passesCount: number;
  incompleteCount: number;
  /** Best-practice rules reported separately so strict WCAG counts have zero ambiguity */
  bestPracticeViolations: AxeViolationSummary[];
  bestPracticeViolationCount: number;
  bestPracticePassesCount: number;
  /** Wall-clock runtime of the strict WCAG axe-core scan in milliseconds */
  durationMs: number;
}

export interface AxeFixtureBenchmarkResult {
  fixtureId: string;
  url: string;
  initial: AxeModeResult;
  opened: AxeModeResult;
  totalDurationMs: number;
}

async function gotoResilient(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 });
  await page.waitForLoadState('load', { timeout: 5_000 }).catch(() => {});
}

async function settleFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve());
        });
      }),
  );
}

async function executeOpenAction(
  page: Page,
  openAction: FixtureOpenAction,
): Promise<void> {
  const locator = page.locator(openAction.selector);
  await locator.waitFor({ state: 'visible', timeout: 5_000 });
  await locator.focus();
  await page.keyboard.press(openAction.key);
}

function summarizeViolations(
  rawViolations: Array<{
    id: string;
    impact?: string | null;
    description: string;
    help: string;
    helpUrl: string;
    tags: string[];
    nodes: Array<{ target: unknown }>;
  }>,
): AxeViolationSummary[] {
  return rawViolations.map((v) => ({
    id: v.id,
    impact: v.impact ?? null,
    description: v.description,
    help: v.help,
    helpUrl: v.helpUrl,
    tags: [...v.tags],
    nodeCount: v.nodes.length,
    targets: v.nodes.map((node) =>
      Array.isArray(node.target) ? node.target.join(' ') : String(node.target),
    ),
  }));
}

async function analyzeCurrentPage(
  page: Page,
  mode: 'initial' | 'opened',
  actionDescription?: string,
): Promise<AxeModeResult> {
  const start = performance.now();
  const wcagResults = await new AxeBuilder({ page })
    .withTags([...STRICT_WCAG_TAGS])
    .analyze();
  const durationMs = Math.round((performance.now() - start) * 100) / 100;

  const bestPracticeResults = await new AxeBuilder({ page })
    .withTags([...BEST_PRACTICE_TAGS])
    .analyze();

  const violations = summarizeViolations(wcagResults.violations);
  const bestPracticeViolations = summarizeViolations(bestPracticeResults.violations);

  return {
    mode,
    skipped: false,
    ...(actionDescription ? { actionDescription } : {}),
    violations,
    violationCount: violations.length,
    passesCount: wcagResults.passes.length,
    incompleteCount: wcagResults.incomplete.length,
    bestPracticeViolations,
    bestPracticeViolationCount: bestPracticeViolations.length,
    bestPracticePassesCount: bestPracticeResults.passes.length,
    durationMs,
  };
}

/**
 * Runs official `@axe-core/playwright` in two fair modes against a fixture URL:
 * - Mode A (`initial`): standard CI snapshot right after `page.goto(url)`.
 * - Mode B (`opened`): triggers the fixture's `openAction` (if defined) and runs
 *   axe-core again on the opened interactive state.
 */
export async function runAxeOnFixture(
  browser: Browser,
  fixtureId: string,
  url: string,
  openAction?: FixtureOpenAction,
): Promise<AxeFixtureBenchmarkResult> {
  const totalStart = performance.now();

  // Mode A: Initial load snapshot
  let initial: AxeModeResult;
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    try {
      const page = await context.newPage();
      await gotoResilient(page, url);
      await settleFrames(page);
      initial = await analyzeCurrentPage(page, 'initial');
    } finally {
      await context.close();
    }
  }

  // Mode B: Opened / post-interaction snapshot
  let opened: AxeModeResult;
  if (!openAction) {
    opened = {
      mode: 'opened',
      skipped: true,
      skipReason: 'Fixture defines no openAction',
      violations: [],
      violationCount: 0,
      passesCount: 0,
      incompleteCount: 0,
      bestPracticeViolations: [],
      bestPracticeViolationCount: 0,
      bestPracticePassesCount: 0,
      durationMs: 0,
    };
  } else {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    try {
      const page = await context.newPage();
      await gotoResilient(page, url);
      await settleFrames(page);
      await executeOpenAction(page, openAction);
      await settleFrames(page);
      opened = await analyzeCurrentPage(page, 'opened', openAction.description);
    } finally {
      await context.close();
    }
  }

  const totalDurationMs = Math.round((performance.now() - totalStart) * 100) / 100;

  return {
    fixtureId,
    url,
    initial,
    opened,
    totalDurationMs,
  };
}
