import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { FIXTURES, getFixtureById } from '../../fixtures/manifest.js';
import { startFixtureServer } from '../../fixtures/server.js';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const WITNESSES_DIR = path.join(REPO_ROOT, 'artifacts', 'witnesses');
const PLAYWRIGHT_CLI = path.join(
  REPO_ROOT,
  'node_modules',
  '@playwright',
  'test',
  'cli.js',
);

interface PlaywrightJsonError {
  message?: string;
}

interface PlaywrightJsonResult {
  status?: string;
  errors?: PlaywrightJsonError[];
}

interface PlaywrightJsonTest {
  results?: PlaywrightJsonResult[];
}

interface PlaywrightJsonSpec {
  title?: string;
  ok?: boolean;
  tests?: PlaywrightJsonTest[];
}

interface PlaywrightJsonSuite {
  specs?: PlaywrightJsonSpec[];
  suites?: PlaywrightJsonSuite[];
}

interface PlaywrightJsonReport {
  suites?: PlaywrightJsonSuite[];
  errors?: PlaywrightJsonError[];
}

interface WitnessRunOutcome {
  exitCode: number;
  totalSpecs: number;
  passedSpecs: number;
  failedSpecs: number;
  topLevelErrors: string[];
  failureMessages: string[];
}

function collectSpecs(
  suites: PlaywrightJsonSuite[] | undefined,
  out: PlaywrightJsonSpec[] = [],
): PlaywrightJsonSpec[] {
  if (!suites) return out;
  for (const suite of suites) {
    if (suite.specs) out.push(...suite.specs);
    if (suite.suites) collectSpecs(suite.suites, out);
  }
  return out;
}

function parsePlaywrightJson(stdout: string): PlaywrightJsonReport | null {
  const firstBrace = stdout.indexOf('{');
  const lastBrace = stdout.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    return null;
  }
  try {
    return JSON.parse(stdout.slice(firstBrace, lastBrace + 1)) as PlaywrightJsonReport;
  } catch {
    return null;
  }
}

async function runSingleWitness(
  witnessRelPath: string,
  baseUrl: string,
  targetUrlOverride?: string,
): Promise<WitnessRunOutcome> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    A11Y_BBC_BASE_URL: baseUrl,
  };
  if (targetUrlOverride) {
    env.A11Y_BBC_TARGET_URL = targetUrlOverride;
  } else {
    delete env.A11Y_BBC_TARGET_URL;
  }

  let stdout = '';
  let stderr = '';
  let exitCode = 0;

  try {
    const res = await execFileAsync(
      process.execPath,
      [PLAYWRIGHT_CLI, 'test', witnessRelPath, '--reporter=json'],
      {
        cwd: REPO_ROOT,
        env,
        maxBuffer: 10 * 1024 * 1024,
      },
    );
    stdout = res.stdout;
    stderr = res.stderr;
  } catch (err) {
    const execErr = err as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };
    exitCode = typeof execErr.code === 'number' ? execErr.code : 1;
    stdout = execErr.stdout ?? '';
    stderr = execErr.stderr ?? '';
  }

  const parsed = parsePlaywrightJson(stdout);
  if (!parsed) {
    return {
      exitCode: exitCode === 0 ? 1 : exitCode,
      totalSpecs: 0,
      passedSpecs: 0,
      failedSpecs: 0,
      topLevelErrors: [
        `Could not parse Playwright JSON report. stderr=${stderr.trim() || '(empty)'}`,
      ],
      failureMessages: [],
    };
  }

  const topLevelErrors = (parsed.errors ?? [])
    .map((e) => e.message ?? 'Unknown Playwright error')
    .filter(Boolean);

  const specs = collectSpecs(parsed.suites);
  let passedSpecs = 0;
  let failedSpecs = 0;
  const failureMessages: string[] = [];

  for (const spec of specs) {
    if (spec.ok) {
      passedSpecs += 1;
    } else {
      failedSpecs += 1;
      for (const t of spec.tests ?? []) {
        for (const r of t.results ?? []) {
          for (const e of r.errors ?? []) {
            if (e.message) failureMessages.push(e.message.split('\n')[0]);
          }
        }
      }
    }
  }

  return {
    exitCode,
    totalSpecs: specs.length,
    passedSpecs,
    failedSpecs,
    topLevelErrors,
    failureMessages,
  };
}

async function main(): Promise<void> {
  let entries: string[];
  try {
    entries = (await readdir(WITNESSES_DIR))
      .filter((name) => name.endsWith('.a11y-bbc.spec.ts'))
      .sort();
  } catch {
    console.error(
      `No witnesses directory found at ${WITNESSES_DIR}. Run "npm run benchmark" first.`,
    );
    process.exit(1);
  }

  const expectedBrokenIds = FIXTURES.filter((f) => f.variant === 'broken')
    .map((f) => f.id)
    .sort();
  const cleanIds = new Set(
    FIXTURES.filter((f) => f.variant === 'clean').map((f) => f.id),
  );

  const discoveredIds = entries.map((e) => e.replace(/\.a11y-bbc\.spec\.ts$/, ''));
  let allPassed = true;

  for (const brokenId of expectedBrokenIds) {
    if (!discoveredIds.includes(brokenId)) {
      console.error(`FAIL: Missing witness file for broken fixture "${brokenId}".`);
      allPassed = false;
    }
  }
  for (const id of discoveredIds) {
    if (cleanIds.has(id)) {
      console.error(`FAIL: Unexpected witness generated for clean fixture "${id}".`);
      allPassed = false;
    }
  }

  const server = await startFixtureServer(0);
  try {
    console.log('='.repeat(88));
    console.log('A11y-BBC Executable Witness Soundness Verification');
    console.log('='.repeat(88));

    for (const file of entries) {
      const fixtureId = file.replace(/\.a11y-bbc\.spec\.ts$/, '');
      const fixture = getFixtureById(fixtureId);
      if (!fixture) {
        console.error(`FAIL: Witness "${file}" does not match any manifest fixture.`);
        allPassed = false;
        continue;
      }
      const counterpart = getFixtureById(fixture.counterpartId);
      if (!counterpart) {
        console.error(
          `FAIL: Counterpart fixture "${fixture.counterpartId}" not found for "${fixtureId}".`,
        );
        allPassed = false;
        continue;
      }

      const witnessRelPath = path.join('artifacts', 'witnesses', file);

      // 1. Must FAIL against the broken fixture using the witness's own VERIFIED_PATHNAME
      const brokenRun = await runSingleWitness(witnessRelPath, server.baseUrl);
      const brokenOk =
        brokenRun.exitCode !== 0 &&
        brokenRun.topLevelErrors.length === 0 &&
        brokenRun.totalSpecs > 0 &&
        brokenRun.failedSpecs === brokenRun.totalSpecs &&
        brokenRun.passedSpecs === 0 &&
        brokenRun.failureMessages.every((msg) => msg.includes('WCAG'));

      // 2. Must PASS when pointed at the clean counterpart URL
      const cleanUrl = `${server.baseUrl}${counterpart.path}`;
      const cleanRun = await runSingleWitness(witnessRelPath, server.baseUrl, cleanUrl);
      const cleanOk =
        cleanRun.exitCode === 0 &&
        cleanRun.topLevelErrors.length === 0 &&
        cleanRun.totalSpecs > 0 &&
        cleanRun.passedSpecs === cleanRun.totalSpecs &&
        cleanRun.failedSpecs === 0;

      const verdict = brokenOk && cleanOk ? 'VERIFIED' : 'FAILED';
      if (!brokenOk || !cleanOk) allPassed = false;

      console.log(
        `${fixtureId.padEnd(20)} | broken: ${brokenRun.failedSpecs}/${brokenRun.totalSpecs} failed (${brokenOk ? 'OK' : 'ERR'}) | clean (${counterpart.id}): ${cleanRun.passedSpecs}/${cleanRun.totalSpecs} passed (${cleanOk ? 'OK' : 'ERR'}) | ${verdict}`,
      );

      if (!brokenOk) {
        console.error('  Broken-run diagnostics:', {
          exitCode: brokenRun.exitCode,
          topLevelErrors: brokenRun.topLevelErrors,
          failureMessages: brokenRun.failureMessages,
        });
      }
      if (!cleanOk) {
        console.error('  Clean-run diagnostics:', {
          exitCode: cleanRun.exitCode,
          topLevelErrors: cleanRun.topLevelErrors,
          failureMessages: cleanRun.failureMessages,
        });
      }
    }

    console.log('='.repeat(88));
    if (!allPassed) {
      console.error('Witness verification FAILED.');
      process.exitCode = 1;
    } else {
      console.log(
        `All ${entries.length} witness suites verified: 100% FAIL on broken widgets, 100% PASS on clean counterparts.`,
      );
    }
  } finally {
    await server.close();
  }
}

main().catch((err) => {
  console.error('Witness verification crashed:', err);
  process.exit(1);
});
