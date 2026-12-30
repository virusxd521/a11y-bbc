import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import {
  replayAndEmitArtifacts,
  verifyPageWithA11yBBC,
  type A11yBbcResult,
  type VerifyOptions,
  type Violation,
} from '../a11y-bbc/index.js';
import {
  BEST_PRACTICE_TAGS,
  STRICT_WCAG_TAGS,
  runAxeOnFixture,
  type AxeModeResult,
} from './axe-runner.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const ARTIFACTS_DIR = path.join(REPO_ROOT, 'artifacts');
const LIVE_EARL_DIR = path.join(ARTIFACTS_DIR, 'live-earl');
const LIVE_WITNESS_DIR = path.join(ARTIFACTS_DIR, 'live-witnesses');
const LIVE_TMP_DIR = path.join(ARTIFACTS_DIR, 'live-tmp');

export interface LiveTargetSpec {
  id: string;
  category: 'w3c-apg-reference' | 'eu-czech-public';
  label: string;
  url: string;
  notes: string;
}

export const LIVE_TARGETS: LiveTargetSpec[] = [
  {
    id: 'w3c-apg-dialog',
    category: 'w3c-apg-reference',
    label: 'W3C APG Modal Dialog Example',
    url: 'https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/examples/dialog/',
    notes: 'Official W3C APG reference modal example (precision / low-FP check).',
  },
  {
    id: 'w3c-apg-combobox',
    category: 'w3c-apg-reference',
    label: 'W3C APG Combobox Autocomplete Example',
    url: 'https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-autocomplete-list/',
    notes: 'Official W3C APG reference combobox example (precision / low-FP check).',
  },
  {
    id: 'czech-dia-portal',
    category: 'eu-czech-public',
    label: 'Czech Digital & Information Agency (dia.gov.cz)',
    url: 'https://www.dia.gov.cz/cs',
    notes: 'Official Czech Digital & Information Agency (DIA), Act No. 99/2019 Coll. authority.',
  },
  {
    id: 'czech-designsystem-dialog',
    category: 'eu-czech-public',
    label: 'Czech eGov Design System — Dialog Component',
    url: 'https://designsystem.gov.cz/komponenty/dialog',
    notes: 'Interactive dialog component documentation page on designsystem.gov.cz.',
  },
  {
    id: 'czech-portal-gov',
    category: 'eu-czech-public',
    label: 'Czech Citizen Portal (portal.gov.cz)',
    url: 'https://portal.gov.cz/',
    notes: 'Czech national public-sector portal (Act No. 99/2019 Coll. / EU WAD).',
  },
  {
    id: 'eu-commission-portal',
    category: 'eu-czech-public',
    label: 'European Commission Official Portal (commission.europa.eu)',
    url: 'https://commission.europa.eu/index_en',
    notes: 'Official European Commission public portal.',
  },
];

const LIVE_VERIFY_OPTIONS: VerifyOptions = {
  maxStates: 40,
  maxDepth: 16,
  maxTransitions: 160,
  viewport: { width: 1280, height: 720 },
  actionTimeoutMs: 15_000,
};

interface PreflightResult {
  reachable: boolean;
  httpStatus: number | null;
  finalUrl: string;
  skipReason?: string;
}

interface LiveSiteRecord {
  target: LiveTargetSpec;
  status: 'scanned' | 'skipped' | 'error';
  httpStatus: number | null;
  finalUrl: string;
  skipOrErrorReason?: string;
  axe: AxeModeResult | null;
  a11yBbc: {
    candidateViolationCount: number;
    confirmedViolationCount: number;
    unverifiedViolationCount: number;
    confirmedViolations: Violation[];
    unverifiedViolations: Violation[];
    stats: A11yBbcResult['stats'];
    bounds: A11yBbcResult['bounds'];
    exploreDurationMs: number;
    replayDurationMs: number;
    totalDurationMs: number;
  } | null;
  artifacts: {
    earlPath: string | null;
    witnessPath: string | null;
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

function toRepoRelative(absPath: string): string {
  return path.relative(REPO_ROOT, absPath).split(path.sep).join('/');
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function looksLikeAntiBotGate(contentLower: string): boolean {
  const markers = [
    'cf-browser-verification',
    'just a moment...',
    'verify you are human',
    'whether you are a human visitor',
    'prevent automated spam submission',
    'what code is in the image',
    'challenges.cloudflare.com/turnstile',
    'hcaptcha.com/1/api.js',
  ];
  return markers.some((m) => contentLower.includes(m)) && !contentLower.includes('<main');
}

async function checkTargetPreflight(url: string): Promise<PreflightResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'A11y-BBC/0.1 (read-only research accessibility audit)',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    const finalUrl = res.url || url;
    if (res.status === 401 || res.status === 403 || res.status === 429) {
      return {
        reachable: false,
        httpStatus: res.status,
        finalUrl,
        skipReason: `HTTP ${res.status} (access restricted / rate-limited; skipped respectfully)`,
      };
    }
    if (res.status >= 400) {
      return {
        reachable: false,
        httpStatus: res.status,
        finalUrl,
        skipReason: `HTTP ${res.status}`,
      };
    }
    const html = (await res.text()).slice(0, 25_000).toLowerCase();
    if (looksLikeAntiBotGate(html)) {
      return {
        reachable: false,
        httpStatus: res.status,
        finalUrl,
        skipReason: 'Anti-bot / CAPTCHA interstitial detected (skipped without bypass)',
      };
    }
    return { reachable: true, httpStatus: res.status, finalUrl };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      reachable: false,
      httpStatus: null,
      finalUrl: url,
      skipReason: `Network error: ${msg}`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

function renderLiveMarkdownReport(
  generatedAt: string,
  env: EnvironmentVersions,
  records: LiveSiteRecord[],
): string {
  const scanned = records.filter((r) => r.status === 'scanned');
  const skipped = records.filter((r) => r.status !== 'scanned');
  const totalConfirmed = scanned.reduce(
    (acc, r) => acc + (r.a11yBbc?.confirmedViolationCount ?? 0),
    0,
  );
  const totalUnverified = scanned.reduce(
    (acc, r) => acc + (r.a11yBbc?.unverifiedViolationCount ?? 0),
    0,
  );
  const totalAxeStrict = scanned.reduce(
    (acc, r) => acc + (r.axe?.violationCount ?? 0),
    0,
  );
  const totalBbcMs = scanned.reduce(
    (acc, r) => acc + (r.a11yBbc?.totalDurationMs ?? 0),
    0,
  );

  const lines: string[] = [];
  lines.push('# A11y-BBC Live-Web Read-Only Stress Test Report');
  lines.push('');
  lines.push(`- **Generated:** ${generatedAt}`);
  lines.push(
    `- **Runtime:** Node ${env.node}, Playwright ${env.playwright}, @axe-core/playwright ${env.axeCorePlaywright}`,
  );
  lines.push(
    `- **Policy:** Strictly read-only public pages (no form submission, no login/CAPTCHA bypass, polite pacing).`,
  );
  lines.push(
    `- **Exploration Bounds:** \`maxStates=${LIVE_VERIFY_OPTIONS.maxStates}\`, \`maxDepth=${LIVE_VERIFY_OPTIONS.maxDepth}\`, \`maxTransitions=${LIVE_VERIFY_OPTIONS.maxTransitions}\``,
  );
  lines.push(
    `- **Summary:** ${scanned.length}/${records.length} sites scanned (${skipped.length} skipped/error) | \`axe-core\` strict WCAG rules flagged: **${totalAxeStrict}** | \`A11y-BBC\` replay-verified dynamic findings: **${totalConfirmed}** (${totalUnverified} unverified dropped) | Total \`A11y-BBC\` runtime: **${Math.round(totalBbcMs)} ms**`,
  );
  lines.push('');

  lines.push('## Live-Web Results Matrix');
  lines.push('');
  lines.push(
    '| Target | Category | Status | axe-core (initial, strict WCAG) | A11y-BBC Confirmed Findings | Canonical States / Concrete Nodes | Runtime (axe / A11y-BBC) | Artifacts |',
  );
  lines.push('| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |');

  for (const r of records) {
    if (r.status !== 'scanned' || !r.a11yBbc || !r.axe) {
      lines.push(
        `| \`${r.target.id}\`<br>${r.target.url} | ${r.target.category} | ${r.status} (${r.skipOrErrorReason ?? 'unknown'}) | — | — | — | — | — |`,
      );
      continue;
    }

    const axeCell = `${r.axe.violationCount} viol (${r.axe.passesCount} passes, ${r.axe.incompleteCount} incomplete${r.axe.bestPracticeViolationCount > 0 ? `, +${r.axe.bestPracticeViolationCount} bp` : ''})`;
    const bbcCell =
      r.a11yBbc.confirmedViolationCount === 0
        ? '0 violations'
        : `${r.a11yBbc.confirmedViolationCount}: ${r.a11yBbc.confirmedViolations.map((v) => `\`${v.code}\``).join(', ')}`;
    const s = r.a11yBbc.stats;
    const statesCell =
      s.collectionItemsAbstracted > 0
        ? `${s.exploredStates} / ${s.quotientRepresentedConcreteStates} (${s.collectionItemsAbstracted} items, ${s.quotientCompressionRatio.toFixed(2)}x)`
        : `${s.exploredStates} / ${s.rawDistinctConcreteNodes}${s.budgetExhausted ? ' (capped)' : ''}`;
    const runtimeCell = `${Math.round(r.axe.durationMs)} ms / ${Math.round(r.a11yBbc.totalDurationMs)} ms`;
    const artifactParts: string[] = [];
    if (r.artifacts.earlPath) {
      artifactParts.push(`[EARL](./live-earl/${r.target.id}.earl.jsonld)`);
    }
    if (r.artifacts.witnessPath) {
      artifactParts.push(`[Witness](./live-witnesses/${r.target.id}.a11y-bbc.spec.ts)`);
    }
    const artifactCell = artifactParts.join(' · ') || '—';

    lines.push(
      `| \`${r.target.id}\`<br>${r.finalUrl} | ${r.target.category} | HTTP ${r.httpStatus ?? 200} | ${axeCell} | ${bbcCell} | ${statesCell} | ${runtimeCell} | ${artifactCell} |`,
    );
  }
  lines.push('');

  lines.push('## Detailed Replay-Verified Live Findings');
  lines.push('');
  const sitesWithFindings = scanned.filter(
    (r) => (r.a11yBbc?.confirmedViolationCount ?? 0) > 0,
  );
  if (sitesWithFindings.length === 0) {
    lines.push(
      'No replay-verified interactive WCAG violations were triggered within the configured exploration bounds on the scanned live pages.',
    );
    lines.push('');
  } else {
    for (const r of sitesWithFindings) {
      lines.push(`### \`${r.target.id}\` — ${r.target.label}`);
      lines.push(`- **URL:** ${r.finalUrl}`);
      if (r.artifacts.witnessPath) {
        lines.push(`- **Playwright Witness:** \`${r.artifacts.witnessPath}\``);
      }
      if (r.artifacts.earlPath) {
        lines.push(`- **EARL Certificate:** \`${r.artifacts.earlPath}\``);
      }
      for (const v of r.a11yBbc!.confirmedViolations) {
        lines.push(
          `- **\`${v.code}\` (WCAG ${v.wcagCriterion} Level ${v.wcagLevel}):** ${v.message}`,
        );
        lines.push(`  - **Minimal Keystroke Trace:** \`${v.trace.join(' -> ') || '(initial)'}\``);
        lines.push(`  - **Evidence:** \`${JSON.stringify(v.evidence)}\``);
      }
      lines.push('');
    }
  }

  lines.push('## Scope & Anti-Compliance-Washing Statement');
  lines.push('');
  lines.push(
    'Live scans evaluate bounded keyboard, `aria-activedescendant`, and 9-point CDP compositor occlusion invariants starting from initial page load without submitting forms or authenticating. Every emitted EARL JSON-LD certificate sets `partialScopeVerificationOnly: true` and marks human-judgment WCAG criteria (`1.1.1`, `2.4.6`, `3.3.2`) as `earl:cantTell`.',
  );
  lines.push('');

  return lines.join('\n');
}

async function main(): Promise<void> {
  await mkdir(ARTIFACTS_DIR, { recursive: true });
  await rm(LIVE_EARL_DIR, { recursive: true, force: true });
  await rm(LIVE_WITNESS_DIR, { recursive: true, force: true });
  await rm(LIVE_TMP_DIR, { recursive: true, force: true });
  await mkdir(LIVE_EARL_DIR, { recursive: true });
  await mkdir(LIVE_WITNESS_DIR, { recursive: true });
  await mkdir(LIVE_TMP_DIR, { recursive: true });

  const env: EnvironmentVersions = {
    node: process.version,
    playwright: await readInstalledVersion('playwright'),
    axeCorePlaywright: await readInstalledVersion('@axe-core/playwright'),
  };

  const browser = await chromium.launch({ headless: true });
  const records: LiveSiteRecord[] = [];

  try {
    console.log('='.repeat(88));
    console.log('A11y-BBC Live-Web Read-Only Stress Test');
    console.log('='.repeat(88));

    for (let idx = 0; idx < LIVE_TARGETS.length; idx += 1) {
      const target = LIVE_TARGETS[idx];
      if (idx > 0) {
        await sleep(1000);
      }

      const preflight = await checkTargetPreflight(target.url);
      if (!preflight.reachable) {
        console.log(
          `${target.id.padEnd(26)} | SKIPPED | ${preflight.skipReason ?? 'unreachable'}`,
        );
        records.push({
          target,
          status: 'skipped',
          httpStatus: preflight.httpStatus,
          finalUrl: preflight.finalUrl,
          skipOrErrorReason: preflight.skipReason,
          axe: null,
          a11yBbc: null,
          artifacts: { earlPath: null, witnessPath: null },
        });
        continue;
      }

      try {
        // 1. Official @axe-core/playwright (initial snapshot, strict WCAG + best-practice separately)
        const axeFixtureRes = await runAxeOnFixture(browser, target.id, preflight.finalUrl);

        // 2. A11y-BBC Bounded Exploration
        const exploreStart = performance.now();
        let bbcResult: A11yBbcResult;
        {
          const context = await browser.newContext({
            viewport: { width: 1280, height: 720 },
          });
          try {
            const page = await context.newPage();
            bbcResult = await verifyPageWithA11yBBC(
              page,
              preflight.finalUrl,
              LIVE_VERIFY_OPTIONS,
            );
          } finally {
            await context.close();
          }
        }
        const exploreDurationMs = roundMs(performance.now() - exploreStart);

        // 3. Clean-Context Replay Verification + EARL & Witness Emission
        const replayStart = performance.now();
        const staged = await replayAndEmitArtifacts(
          browser,
          target.id,
          bbcResult,
          LIVE_TMP_DIR,
          LIVE_VERIFY_OPTIONS,
        );
        const replayDurationMs = roundMs(performance.now() - replayStart);

        const finalEarlAbs = path.join(LIVE_EARL_DIR, path.basename(staged.earlPath));
        await rename(staged.earlPath, finalEarlAbs);

        let finalWitnessRel: string | null = null;
        if (staged.witnessPath) {
          const finalWitnessAbs = path.join(
            LIVE_WITNESS_DIR,
            path.basename(staged.witnessPath),
          );
          await rename(staged.witnessPath, finalWitnessAbs);
          finalWitnessRel = toRepoRelative(finalWitnessAbs);
        }

        const confirmedViolations = bbcResult.violations.filter(
          (v) => v.replayVerified === true,
        );
        const unverifiedViolations = bbcResult.violations.filter(
          (v) => v.replayVerified !== true,
        );
        const totalDurationMs = roundMs(exploreDurationMs + replayDurationMs);

        console.log(
          `${target.id.padEnd(26)} | HTTP ${preflight.httpStatus ?? 200} | axe: ${axeFixtureRes.initial.violationCount}v/${axeFixtureRes.initial.passesCount}p | BBC: ${confirmedViolations.length} confirmed (${unverifiedViolations.length} dropped) | ${bbcResult.stats.exploredStates} states/${bbcResult.stats.rawDistinctConcreteNodes} nodes | ${Math.round(totalDurationMs)} ms`,
        );
        for (const v of confirmedViolations) {
          console.log(
            `    -> ${v.code} (WCAG ${v.wcagCriterion}): ${v.message} | trace: ${v.trace.join(' -> ')}`,
          );
        }

        records.push({
          target,
          status: 'scanned',
          httpStatus: preflight.httpStatus,
          finalUrl: preflight.finalUrl,
          axe: axeFixtureRes.initial,
          a11yBbc: {
            candidateViolationCount: bbcResult.violations.length,
            confirmedViolationCount: confirmedViolations.length,
            unverifiedViolationCount: unverifiedViolations.length,
            confirmedViolations,
            unverifiedViolations,
            stats: bbcResult.stats,
            bounds: bbcResult.bounds,
            exploreDurationMs,
            replayDurationMs,
            totalDurationMs,
          },
          artifacts: {
            earlPath: toRepoRelative(finalEarlAbs),
            witnessPath: finalWitnessRel,
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.log(`${target.id.padEnd(26)} | ERROR   | ${msg}`);
        records.push({
          target,
          status: 'error',
          httpStatus: preflight.httpStatus,
          finalUrl: preflight.finalUrl,
          skipOrErrorReason: msg,
          axe: null,
          a11yBbc: null,
          artifacts: { earlPath: null, witnessPath: null },
        });
      }
    }

    const generatedAt = new Date().toISOString();
    const markdown = renderLiveMarkdownReport(generatedAt, env, records);
    await writeFile(path.join(ARTIFACTS_DIR, 'live-scan-report.md'), markdown, 'utf-8');

    const jsonOutput = {
      generatedAt,
      environment: env,
      axeConfiguration: {
        strictWcagTags: [...STRICT_WCAG_TAGS],
        bestPracticeTags: [...BEST_PRACTICE_TAGS],
      },
      bounds: LIVE_VERIFY_OPTIONS,
      targets: records,
    };
    await writeFile(
      path.join(ARTIFACTS_DIR, 'live-scan-results.json'),
      `${JSON.stringify(jsonOutput, null, 2)}\n`,
      'utf-8',
    );

    console.log('='.repeat(88));
    console.log('Live-scan artifacts written:');
    console.log('  - artifacts/live-scan-report.md');
    console.log('  - artifacts/live-scan-results.json');
    console.log('  - artifacts/live-earl/*.earl.jsonld');
    console.log('  - artifacts/live-witnesses/*.a11y-bbc.spec.ts');
    console.log('='.repeat(88));
  } finally {
    await rm(LIVE_TMP_DIR, { recursive: true, force: true }).catch(() => {});
    await browser.close();
  }
}

main().catch((err) => {
  console.error('Live scan failed:', err);
  process.exit(1);
});
