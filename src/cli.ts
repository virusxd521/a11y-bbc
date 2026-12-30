#!/usr/bin/env node
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { chromium } from 'playwright';
import {
  DEFAULT_VERIFY_OPTIONS,
  replayAndEmitArtifacts,
  verifyPageWithA11yBBC,
  type VerifyOptions,
} from './a11y-bbc/index.js';
import { runAxeOnFixture } from './benchmark/axe-runner.js';

interface CliArgs {
  url: string;
  outDir: string;
  id?: string;
  maxStates?: number;
  maxDepth?: number;
  maxTransitions?: number;
  runAxe: boolean;
  showHelp: boolean;
}

function printUsage(): void {
  console.log(`Usage: a11y-bbc <url> [options]
       npm run scan -- <url> [options]

Options:
  --out <dir>              Output directory for EARL JSON-LD and Playwright witnesses
                           (default: artifacts/scan)
  --id <slug>              Artifact filename prefix (default: derived from URL)
  --max-states <n>         Maximum canonical states to explore (default: ${DEFAULT_VERIFY_OPTIONS.maxStates})
  --max-depth <n>          Maximum keystroke trace depth (default: ${DEFAULT_VERIFY_OPTIONS.maxDepth})
  --max-transitions <n>    Maximum transitions to execute (default: ${DEFAULT_VERIFY_OPTIONS.maxTransitions})
  --axe                    Also run @axe-core/playwright (strict WCAG 2.0-2.2 AA) for comparison
  -h, --help               Show this help message

Exit codes:
  0  No replay-verified violations detected within explored bounds
  1  One or more replay-verified violations detected
  2  Invalid usage or runtime error`);
}

function parsePositiveInt(flag: string, raw: string | undefined): number {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new Error(`Invalid value for ${flag}: expected a positive integer.`);
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Invalid value for ${flag}: must be >= 1.`);
  }
  return value;
}

function deriveSlugFromUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  const pathPart = parsed.pathname
    .replace(/^\/+|\/+$/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const hostPart = parsed.hostname.replace(/[^a-zA-Z0-9]+/g, '-');
  const combined = pathPart ? `${hostPart}-${pathPart}` : hostPart;
  return combined.toLowerCase().slice(0, 64) || 'target';
}

function parseCliArgs(argv: string[]): CliArgs {
  let url = '';
  let outDir = 'artifacts/scan';
  let id: string | undefined;
  let maxStates: number | undefined;
  let maxDepth: number | undefined;
  let maxTransitions: number | undefined;
  let runAxe = false;
  let showHelp = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      showHelp = true;
      continue;
    }
    if (arg === '--axe') {
      runAxe = true;
      continue;
    }
    if (arg === '--out') {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) {
        throw new Error('Missing directory path after --out.');
      }
      outDir = val;
      i += 1;
      continue;
    }
    if (arg === '--id') {
      const val = argv[i + 1];
      if (!val || !/^[a-zA-Z0-9._-]+$/.test(val)) {
        throw new Error('Invalid value for --id: use letters, digits, dots, underscores, or hyphens.');
      }
      id = val;
      i += 1;
      continue;
    }
    if (arg === '--max-states') {
      maxStates = parsePositiveInt('--max-states', argv[i + 1]);
      i += 1;
      continue;
    }
    if (arg === '--max-depth') {
      maxDepth = parsePositiveInt('--max-depth', argv[i + 1]);
      i += 1;
      continue;
    }
    if (arg === '--max-transitions') {
      maxTransitions = parsePositiveInt('--max-transitions', argv[i + 1]);
      i += 1;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    }
    if (url) {
      throw new Error(`Unexpected extra positional argument: ${arg}`);
    }
    url = arg;
  }

  if (!showHelp) {
    if (!url) {
      throw new Error('Missing target <url>.');
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error(`Invalid URL: "${url}". Provide a full http:// or https:// URL.`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported URL protocol "${parsed.protocol}". Use http:// or https://.`);
    }
  }

  return {
    url,
    outDir,
    id,
    maxStates,
    maxDepth,
    maxTransitions,
    runAxe,
    showHelp,
  };
}

function formatRelPath(absPath: string): string {
  const rel = path.relative(process.cwd(), absPath);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join('/');
  }
  return path.basename(absPath);
}

async function main(): Promise<void> {
  let args: CliArgs;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${msg}\n`);
    printUsage();
    process.exit(2);
  }

  if (args.showHelp) {
    printUsage();
    process.exit(0);
  }

  const verifyOptions: VerifyOptions = {
    ...(args.maxStates !== undefined ? { maxStates: args.maxStates } : {}),
    ...(args.maxDepth !== undefined ? { maxDepth: args.maxDepth } : {}),
    ...(args.maxTransitions !== undefined ? { maxTransitions: args.maxTransitions } : {}),
    actionTimeoutMs: 15_000,
  };

  const slug = args.id ?? deriveSlugFromUrl(args.url);
  const resolvedOutDir = path.resolve(process.cwd(), args.outDir);
  await mkdir(resolvedOutDir, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  try {
    const totalStart = performance.now();

    let axeSummary: Awaited<ReturnType<typeof runAxeOnFixture>> | null = null;
    if (args.runAxe) {
      axeSummary = await runAxeOnFixture(browser, slug, args.url);
    }

    const exploreStart = performance.now();
    let result;
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      try {
        const page = await context.newPage();
        result = await verifyPageWithA11yBBC(page, args.url, verifyOptions);
      } finally {
        await context.close();
      }
    }
    const exploreMs = Math.round(performance.now() - exploreStart);

    const replayStart = performance.now();
    const artifacts = await replayAndEmitArtifacts(
      browser,
      slug,
      result,
      resolvedOutDir,
      verifyOptions,
    );
    const replayMs = Math.round(performance.now() - replayStart);
    const totalMs = Math.round(performance.now() - totalStart);

    const confirmed = result.violations.filter((v) => v.replayVerified === true);
    const unverified = result.violations.filter((v) => v.replayVerified !== true);
    const s = result.stats;

    console.log('='.repeat(76));
    console.log(`A11y-BBC Scan Report: ${args.url}`);
    console.log('='.repeat(76));
    console.log(
      `Bounds          : maxStates=${result.bounds.maxStates}, maxDepth=${result.bounds.maxDepth}, maxTransitions=${result.bounds.maxTransitions}`,
    );
    console.log(
      `Exploration     : ${s.exploredStates} canonical states / ${s.rawDistinctConcreteNodes} concrete nodes (${s.totalTransitions} transitions, maxDepth=${s.maxDepthReached}${s.budgetExhausted ? ', budget-capped' : ''})`,
    );
    if (s.collectionItemsAbstracted > 0) {
      console.log(
        `Quotienting     : ${s.collectionItemsAbstracted} collection items abstracted -> ${s.quotientRepresentedConcreteStates} represented states (${s.quotientCompressionRatio.toFixed(2)}x)`,
      );
    }
    console.log(
      `Runtime         : ${totalMs} ms total (explore ${exploreMs} ms, replay ${replayMs} ms)`,
    );
    if (axeSummary) {
      console.log(
        `axe-core (init) : ${axeSummary.initial.violationCount} strict WCAG violations, ${axeSummary.initial.passesCount} passes, ${axeSummary.initial.incompleteCount} incomplete, ${axeSummary.initial.bestPracticeViolationCount} best-practice (${Math.round(axeSummary.initial.durationMs)} ms)`,
      );
    }
    console.log(
      `A11y-BBC Result : ${confirmed.length} replay-verified violation(s) (${unverified.length} unverified dropped)`,
    );

    if (confirmed.length > 0) {
      console.log('-'.repeat(76));
      for (const v of confirmed) {
        console.log(`  [FAIL] ${v.code} (WCAG ${v.wcagCriterion} Level ${v.wcagLevel})`);
        console.log(`         Message : ${v.message}`);
        console.log(`         Trace   : ${v.trace.join(' -> ') || '(initial load)'}`);
      }
    }

    console.log('-'.repeat(76));
    console.log(`EARL JSON-LD    : ${formatRelPath(artifacts.earlPath)}`);
    console.log(
      `Playwright Spec : ${artifacts.witnessPath ? formatRelPath(artifacts.witnessPath) : 'none (0 confirmed violations)'}`,
    );
    console.log(
      'Scope Notice    : partialScopeVerificationOnly=true (human-judgment criteria emitted as earl:cantTell)',
    );
    console.log('='.repeat(76));

    process.exitCode = confirmed.length > 0 ? 1 : 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Scan failed: ${msg}`);
    process.exitCode = 2;
  } finally {
    await browser.close();
  }
}

void main();
