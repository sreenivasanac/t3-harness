// node --test workflow/lib/guards.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  diffGrowthExceeded,
  parseServicesYaml, formatServicesNote, detectChecks, readinessWarnings,
  parseCodeRabbitOutput, formatMetricRow, checkAccessManifest, resolveArtifactLink,
  detectZeroTestsRun, shouldReflectRun,
  startRunCaffeinate, stopRunCaffeinate, reconcileRunCaffeinate, shouldDropOutboxEntry,
  isMissingScriptFailure, findIgnoredCheckCommands,
} from "./guards.mjs";

test("diffGrowthExceeded catches runaway fix rounds without penalizing small diffs", () => {
  assert.equal(diffGrowthExceeded(100, 220), false); // +120 < 200
  assert.equal(diffGrowthExceeded(400, 580), false); // +180 < 200 and ratio < 1.5
  assert.equal(diffGrowthExceeded(400, 620), true);  // +220 >= 200 and > 600
  assert.equal(diffGrowthExceeded(0, 399), false);
  assert.equal(diffGrowthExceeded(0, 400), true);
});

test("parseServicesYaml parses checks, services, offLimits and ignores broken input", () => {
  assert.equal(parseServicesYaml(""), null);
  assert.equal(parseServicesYaml("# just a comment\n"), null);
  const yaml = [
    "# local dev",
    "checks:",
    "  - pnpm run typecheck",
    "  - \"pnpm test\"",
    "offLimits:",
    "  - prod-db",
    "services:",
    "  web:",
    "    start: pnpm dev",
    "    stop: pkill -f vite",
    "    healthcheck: curl -sf http://localhost:3000/health",
    "    port: 3000",
    "    offLimits: real Stripe keys",
  ].join("\n");
  const parsed = parseServicesYaml(yaml);
  assert.deepEqual(parsed.checks, ["pnpm run typecheck", "pnpm test"]);
  assert.deepEqual(parsed.offLimits, ["prod-db"]);
  assert.deepEqual(parsed.services.web, {
    start: "pnpm dev",
    stop: "pkill -f vite",
    healthcheck: "curl -sf http://localhost:3000/health",
    port: 3000,
    offLimits: "real Stripe keys",
  });
  const note = formatServicesNote(parsed);
  assert.match(note, /port 3000/);
  assert.match(note, /prod-db/);
});

test("detectChecks respects opt-out, base config, services.yaml, pnpm, npm and uv", () => {
  const dir = mkdtempSync(join(tmpdir(), "guards-checks-"));
  try {
    writeFileSync(join(dir, "package.json"), JSON.stringify({
      scripts: { typecheck: "tsc --noEmit", lint: "eslint .", test: "vitest --watch", dev: "vite" },
    }));
    writeFileSync(join(dir, "pnpm-lock.yaml"), "");
    assert.deepEqual(detectChecks(dir), ["pnpm run typecheck", "pnpm run lint"]);
    assert.deepEqual(detectChecks(dir, { baseConfig: { checks: [] } }), []);
    assert.deepEqual(detectChecks(dir, { baseConfig: { checks: ["make check"] } }), ["make check"]);
    assert.deepEqual(detectChecks(dir, { services: { checks: ["pnpm verify"] } }), ["pnpm verify"]);

    const npmDir = mkdtempSync(join(tmpdir(), "guards-npm-"));
    try {
      writeFileSync(join(npmDir, "package.json"), JSON.stringify({ scripts: { test: "vitest --run" } }));
      assert.deepEqual(detectChecks(npmDir), ["npm run test"]);
    } finally { rmSync(npmDir, { recursive: true }); }

    const pyDir = mkdtempSync(join(tmpdir(), "guards-py-"));
    try {
      writeFileSync(join(pyDir, "pyproject.toml"), "[project.optional-dependencies]\ntest=['pytest']\n");
      mkdirSync(join(pyDir, "tests"));
      assert.deepEqual(detectChecks(pyDir), ["uv run pytest"]);
    } finally { rmSync(pyDir, { recursive: true }); }

    // Base-revision readers override working-copy files (e.g. a checkout omitting test script).
    const baseOnlyDir = mkdtempSync(join(tmpdir(), "guards-base-"));
    try {
      writeFileSync(join(baseOnlyDir, "package.json"), JSON.stringify({ scripts: {} }));
      const baseFiles = { "package.json": JSON.stringify({ scripts: { test: "node --test" } }), "pnpm-lock.yaml": "" };
      assert.deepEqual(detectChecks(baseOnlyDir, {
        readFile: (rel) => baseFiles[rel] ?? null,
        hasPath: (rel) => rel in baseFiles,
      }), ["pnpm run test"]);
    } finally { rmSync(baseOnlyDir, { recursive: true }); }

    // Hybrid JS + Python monorepo with test:* scripts (no duplicate pytest, skips watch/e2e).
    const monoDir = mkdtempSync(join(tmpdir(), "guards-mono-"));
    try {
      writeFileSync(join(monoDir, "pnpm-lock.yaml"), "");
      writeFileSync(join(monoDir, "package.json"), JSON.stringify({
        scripts: {
          typecheck: "pnpm -r typecheck",
          "test:web": "pnpm --filter web test",
          "test:ext": "pnpm --filter ext test",
          "test:backend": "cd backend && uv run pytest -v",
          "test:watch": "vitest",
          "test:e2e": "playwright test",
        },
      }));
      mkdirSync(join(monoDir, "backend", "tests"), { recursive: true });
      writeFileSync(join(monoDir, "backend", "pyproject.toml"), "[tool.ruff]\nline-length = 100\n[dependency-groups]\ndev = ['pytest', 'ruff']\n");
      assert.deepEqual(detectChecks(monoDir), [
        "pnpm run typecheck",
        "pnpm run test:backend",
        "pnpm run test:ext",
        "pnpm run test:web",
        "cd backend && uv run ruff check .",
      ]);

      // Without test:backend, adds backend pytest too.
      const baseFilesNoPy = {
        "pnpm-lock.yaml": "",
        "package.json": JSON.stringify({ scripts: { "test:web": "vitest run" } }),
        "backend/pyproject.toml": "[tool.ruff]\n[dependency-groups]\ndev = ['pytest', 'ruff']\n",
      };
      const basePathsNoPy = new Set(["pnpm-lock.yaml", "package.json", "backend/tests", "backend/pyproject.toml"]);
      assert.deepEqual(detectChecks(monoDir, {
        readFile: (rel) => baseFilesNoPy[rel] ?? null,
        hasPath: (rel) => basePathsNoPy.has(rel),
      }), [
        "pnpm run test:web",
        "cd backend && uv run ruff check .",
        "cd backend && uv run pytest",
      ]);

      // Root Python project + backend test:backend script: keeps root pytest without duplicating backend.
      const rootAndBackendPaths = new Set(["pnpm-lock.yaml", "package.json", "tests", "pyproject.toml", "backend/tests", "backend/pyproject.toml"]);
      for (const script of [
        "cd backend && uv run pytest",
        "cd ./backend && uv run pytest",
        "cd backend/ && uv run pytest",
        "cd backend && uv run pytest -v",
        "CDPATH= cd backend && uv run pytest",
        "uv --directory backend run pytest",
        "cd . && uv --directory backend run pytest",
      ]) {
        const files = {
          "pnpm-lock.yaml": "",
          "package.json": JSON.stringify({ scripts: { "test:backend": script } }),
          "pyproject.toml": "[dependency-groups]\ndev = ['pytest']\n",
          "backend/pyproject.toml": "[dependency-groups]\ndev = ['pytest']\n",
        };
        assert.deepEqual(detectChecks(monoDir, {
          readFile: (rel) => files[rel] ?? null,
          hasPath: (rel) => rootAndBackendPaths.has(rel),
        }), [
          "pnpm run test:backend",
          "uv run pytest",
        ], `failed for ${script}`);
      }

      // Unrecognized, dynamic, exit-masking, comment, PYTEST_ADDOPTS, --project, or restricted pytest scripts never suppress root or backend pytest.
      for (const script of [
        "cd services/api && uv run pytest",
        "cd $BACKEND_DIR && uv run pytest",
        "cd . && uv --directory $DIR run pytest",
        "uv run pytest backend/tests",
        "uv run pytest -k smoke",
        "uv run pytest -m 'not slow'",
        "cd backend && uv run pytest -k auth",
        "uv --directory backend run pytest tests/unit",
        "uv run pytest || true",
        "uv run pytest; echo done",
        "uv run pytest | cat",
        "! uv run pytest",
        "uv --project backend run pytest",
        "echo skipped # && uv run pytest",
        "PYTEST_ADDOPTS='-k smoke' pytest",
        "export PYTEST_ADDOPTS='-k smoke' && pytest",
        "CDPATH=/tmp cd backend && uv run pytest",
        "pushd backend && uv run pytest",
      ]) {
        const files = {
          "pnpm-lock.yaml": "",
          "package.json": JSON.stringify({ scripts: { "test:backend": script } }),
          "pyproject.toml": "[dependency-groups]\ndev = ['pytest']\n",
          "backend/pyproject.toml": "[dependency-groups]\ndev = ['pytest']\n",
        };
        assert.deepEqual(detectChecks(monoDir, {
          readFile: (rel) => files[rel] ?? null,
          hasPath: (rel) => rootAndBackendPaths.has(rel),
        }), [
          "pnpm run test:backend",
          "uv run pytest",
          "cd backend && uv run pytest",
        ], `failed for ${script}`);
      }

      // Harmless inline env prefixes and quoted/mid-word '#' still record root coverage.
      for (const script of [
        "CI=1 pytest -v",
        "echo 'a # b' && uv run pytest",
      ]) {
        const files = {
          "pnpm-lock.yaml": "",
          "package.json": JSON.stringify({ scripts: { "test:root": script } }),
          "pyproject.toml": "[dependency-groups]\ndev = ['pytest']\n",
          "backend/pyproject.toml": "[dependency-groups]\ndev = ['pytest']\n",
        };
        assert.deepEqual(detectChecks(monoDir, {
          readFile: (rel) => files[rel] ?? null,
          hasPath: (rel) => rootAndBackendPaths.has(rel),
        }), [
          "pnpm run test:root",
          "cd backend && uv run pytest",
        ], `failed for ${script}`);
      }

      // Subshell cd does not alter enclosing cwd: records root coverage and still adds backend pytest.
      const subshellFiles = {
        "pnpm-lock.yaml": "",
        "package.json": JSON.stringify({ scripts: { test: "(cd backend && uv sync) && uv run pytest" } }),
        "pyproject.toml": "[dependency-groups]\ndev = ['pytest']\n",
        "backend/pyproject.toml": "[dependency-groups]\ndev = ['pytest']\n",
      };
      assert.deepEqual(detectChecks(monoDir, {
        readFile: (rel) => subshellFiles[rel] ?? null,
        hasPath: (rel) => rootAndBackendPaths.has(rel),
      }), [
        "pnpm run test",
        "cd backend && uv run pytest",
      ]);

      // Jest watch-all flags are excluded while one-shot and explicitly disabled watch flags stay.
      const jestFiles = {
        "pnpm-lock.yaml": "",
        "package.json": JSON.stringify({
          scripts: {
            "test:wa": "jest --watchAll",
            "test:wa2": "jest --watch-all",
            "test:wa3": "jest --watchAll=true",
            "test:w": "jest --watch=true",
            "test:unit": "jest",
            "test:nowatch": "jest --watchAll=false",
            "test:nowatch2": "jest --watch-all=false",
            "test:nowatch3": "jest --watch=false",
            "test:nowatch4": "jest --no-watchAll",
          },
        }),
      };
      assert.deepEqual(detectChecks(monoDir, {
        readFile: (rel) => jestFiles[rel] ?? null,
        hasPath: (rel) => rel in jestFiles,
      }), [
        "pnpm run test:nowatch",
        "pnpm run test:nowatch2",
        "pnpm run test:nowatch3",
        "pnpm run test:nowatch4",
        "pnpm run test:unit",
      ]);
    } finally { rmSync(monoDir, { recursive: true }); }
  } finally { rmSync(dir, { recursive: true }); }
});

test("readinessWarnings flags missing testing.md, checks, and Playwright only for UI", () => {
  assert.deepEqual(readinessWarnings({ hasTestingMd: true, checks: ["npm test"], hasUiStages: true, hasPlaywrightChromium: true }), []);
  const w = readinessWarnings({ hasTestingMd: false, checks: [], hasUiStages: true, hasPlaywrightChromium: false });
  assert.equal(w.length, 3);
  assert.match(w[2], /playwright.*chromium/i);
  assert.equal(readinessWarnings({ hasTestingMd: true, checks: ["npm test"], hasUiStages: false, hasPlaywrightChromium: false }).length, 0);
});

test("parseCodeRabbitOutput distinguishes clean, findings, exit 2 and incomplete runs", () => {
  const clean = '{"type":"status","message":"running"}\n{"type":"complete","status":"review_completed","summary":"Clean"}\n';
  assert.deepEqual(parseCodeRabbitOutput(clean, 0), { completed: true, hasFindings: false, findingCount: 0, summary: "Clean" });

  const withFindings = '{"type":"finding","severity":"major","message":"bug"}\n{"type":"complete","status":"review_completed","summary":"1 issue"}\n';
  assert.deepEqual(parseCodeRabbitOutput(withFindings, 0), { completed: true, hasFindings: true, findingCount: 1, summary: "1 issue" });

  assert.equal(parseCodeRabbitOutput(clean, 2).hasFindings, true);
  assert.equal(parseCodeRabbitOutput('{"type":"status","message":"timeout"}', 1).completed, false);
  assert.equal(parseCodeRabbitOutput("not json", 0).completed, false);
});

test("formatMetricRow serializes valid JSON", () => {
  const parsed = JSON.parse(formatMetricRow({ runId: "r1", merged: true, risk: "high" }));
  assert.equal(parsed.runId, "r1");
});

test("checkAccessManifest checks env, binary, allowlisted cli_auth and splits required vs optional without leaking values", () => {
  const res = checkAccessManifest(
    "/tmp/fake-proj",
    [
      { name: "Present env", kind: "env", envVar: "GEMINI_API_KEY", requiredFor: "build" },
      { name: "Dotenv key", kind: "env", envVar: "ELEVENLABS_API_KEY", requiredFor: "build" },
      { name: "Locker key", kind: "env", envVar: "RESEND_API_KEY", requiredFor: "build" },
      { name: "Missing required", kind: "env", envVar: "SARVAM_API_KEY", requiredFor: "build", whereToGet: "dashboard.sarvam.ai" },
      { name: "Empty dotenv key", kind: "env", envVar: "EMPTY_KEY", requiredFor: "test" },
      { name: "Empty dquote key", kind: "env", envVar: "EMPTY_DQUOTE", requiredFor: "test" },
      { name: "Empty squote key", kind: "env", envVar: "EMPTY_SQUOTE", requiredFor: "test" },
      { name: "Newline next key", kind: "env", envVar: "NEXTLINE_EMPTY", requiredFor: "test" },
      { name: "Missing optional", kind: "env", envVar: "MODAL_TOKEN", requiredFor: "optional" },
      { name: "FFmpeg", kind: "binary", binary: "ffmpeg", requiredFor: "build" },
      { name: "Unsafe bin", kind: "binary", binary: "ffmpeg; rm -rf /", requiredFor: "build" },
      { name: "GitHub CLI", kind: "cli_auth", cli: "gh", requiredFor: "deploy" },
      { name: "Unknown CLI", kind: "cli_auth", cli: "evil", requiredFor: "optional" },
    ],
    {
      env: { GEMINI_API_KEY: "super-secret-value-never-output" },
      readText: (p) => {
        if (p.endsWith("/.env")) return 'export ELEVENLABS_API_KEY=abc123\nEMPTY_KEY=\nEMPTY_DQUOTE=""\nEMPTY_SQUOTE=\'\'\nNEXTLINE_EMPTY=\nOTHER_KEY=realval\n';
        if (p.endsWith("/.locker/keys.txt")) return "# Resend (RESEND_API_KEY)\nre_secret_locker_val\n";
        return "";
      },
      hasBin: (b) => b === "ffmpeg",
      checkCli: (c) => c === "gh",
    },
  );
  assert.equal(res.present.length, 5);
  assert.deepEqual(res.missingRequired.map((x) => x.name), [
    "Missing required",
    "Empty dotenv key",
    "Empty dquote key",
    "Empty squote key",
    "Newline next key",
    "Unsafe bin",
  ]);
  assert.deepEqual(res.missingOptional.map((x) => x.name), ["Missing optional", "Unknown CLI"]);
  assert.equal(JSON.stringify(res).includes("super-secret"), false);
  assert.equal(JSON.stringify(res).includes("abc123"), false);
  assert.equal(JSON.stringify(res).includes("re_secret_locker_val"), false);

  // Manual service/console_oauth items without envVar require explicit owner confirmation;
  // env files are read lazily and read errors do not abort the gate.
  const manualPending = checkAccessManifest(
    "/tmp/fake-proj",
    [
      { name: "OAuth setup", kind: "console_oauth", requiredFor: "build" },
      { name: "Missing key", kind: "env", envVar: "NO_SUCH_KEY", requiredFor: "build" },
    ],
    {
      env: {},
      readText: () => { throw new Error("EACCES"); },
    },
  );
  assert.deepEqual(manualPending.present, []);
  assert.deepEqual(manualPending.missingRequired.map((x) => x.name), ["OAuth setup", "Missing key"]);

  const manualDone = checkAccessManifest(
    "/tmp/fake-proj",
    [
      { name: "OAuth setup", kind: "console_oauth", requiredFor: "build" },
      { name: "Missing key", kind: "env", envVar: "NO_SUCH_KEY", requiredFor: "build" },
    ],
    {
      env: {},
      confirmedManual: true,
      readText: () => { throw new Error("EACCES"); },
    },
  );
  assert.deepEqual(manualDone.present.map((x) => x.name), ["OAuth setup"]);
  assert.deepEqual(manualDone.missingRequired.map((x) => x.name), ["Missing key"]);

  let readCount = 0;
  const lazyRes = checkAccessManifest(
    "/tmp/fake-proj",
    [{ name: "FFmpeg", kind: "binary", binary: "ffmpeg", requiredFor: "build" }],
    {
      env: {},
      hasBin: () => true,
      readText: () => { readCount++; throw new Error("should not be read"); },
    },
  );
  assert.equal(readCount, 0);
  assert.equal(lazyRes.present.length, 1);
});

test("resolveArtifactLink accepts run-local paths and non-loopback https URLs only", () => {
  const base = "/tmp/run-123";
  assert.equal(resolveArtifactLink(base, "visuals/chart.html"), "/tmp/run-123/visuals/chart.html");
  assert.equal(resolveArtifactLink(base, "/tmp/run-123/design/a.svg"), "/tmp/run-123/design/a.svg");
  assert.equal(resolveArtifactLink(base, "../outside.html"), null);
  assert.equal(resolveArtifactLink(base, "/etc/passwd"), null);
  assert.equal(resolveArtifactLink(base, "https://example.ts.net:4317/preview.html"), "https://example.ts.net:4317/preview.html");
  assert.equal(resolveArtifactLink(base, "HTTPS://example.ts.net:4317/chart.svg"), "https://example.ts.net:4317/chart.svg");
  assert.equal(resolveArtifactLink(base, "http://localhost:5173/demo"), null);
  assert.equal(resolveArtifactLink(base, "http://127.0.0.1:4317/demo"), null);
  assert.equal(resolveArtifactLink(base, "https://localhost:4317/demo"), null);
  assert.equal(resolveArtifactLink(base, "http://[::1]:4317/demo"), null);
  assert.equal(resolveArtifactLink(base, "javascript:alert(1)"), null);
  assert.equal(resolveArtifactLink(base, "data:text/html,<script>1</script>"), null);
  assert.equal(resolveArtifactLink(base, ""), null);
  assert.equal(resolveArtifactLink(base, null), null);
});

test("detectZeroTestsRun catches zero-test green exits without flagging non-test or passing suites", () => {
  assert.equal(detectZeroTestsRun("uv run pytest", "collected 0 items\nno tests ran in 0.01s"), true);
  assert.equal(detectZeroTestsRun("node --test", "ℹ tests 0\nℹ pass 0\nℹ fail 0"), true);
  assert.equal(detectZeroTestsRun("node --test", "# tests 0\n# pass 0\n# fail 0"), true);
  assert.equal(detectZeroTestsRun("npm test", "ℹ tests 0\nℹ pass 0\nℹ fail 0"), true);
  assert.equal(detectZeroTestsRun("pnpm test", "# tests 0\n# pass 0\n# fail 0"), true);
  assert.equal(detectZeroTestsRun("mocha --grep DoesNotExist", "  0 passing (0ms)\n"), true);
  assert.equal(detectZeroTestsRun("mocha", "  0 passing (1ms)\n  2 pending\n"), true);
  assert.equal(detectZeroTestsRun("mocha", "  2 passing (12ms)\n"), false);
  assert.equal(detectZeroTestsRun("npm test", "collected 0 items\nno tests ran in 0.01s"), true);
  assert.equal(detectZeroTestsRun("npm test", "collected 0 items\n3 passed in 0.12s"), false);
  assert.equal(detectZeroTestsRun("npm test", "3 passed in 0.12s"), false);
  assert.equal(detectZeroTestsRun("pnpm test", "  0 passing (0ms)\n"), true);
  assert.equal(detectZeroTestsRun("pnpm test", "  3 passing (15ms)\n"), false);
  assert.equal(detectZeroTestsRun("node --test", "ℹ tests 2\nℹ pass 0\nℹ fail 0\nℹ skipped 2"), true);
  assert.equal(detectZeroTestsRun("node --test", "# tests 2\n# pass 0\n# fail 0\n# skipped 2"), true);
  assert.equal(detectZeroTestsRun("npm test", "ℹ tests 1\nℹ pass 0\nℹ fail 0\nℹ skipped 1\nℹ tests 1\nℹ pass 1\nℹ fail 0"), false);
  assert.equal(detectZeroTestsRun("npm test", "# tests 0\n# pass 0\n# fail 0\n# tests 2\n# pass 2\n# fail 0"), false);
  assert.equal(detectZeroTestsRun("pnpm test", "No test files found, exiting with code 0"), true);
  assert.equal(detectZeroTestsRun("pnpm run test:unit", "Test Files  0 passed\nTests  0 total"), true);
  assert.equal(detectZeroTestsRun("cargo test", "running 0 tests\ntest result: ok. 0 passed; 0 failed"), true);
  assert.equal(detectZeroTestsRun("cargo test", "running 0 tests\ntest result: ok. 0 passed\nrunning 3 tests\ntest result: ok. 3 passed; 0 failed"), false);
  assert.equal(detectZeroTestsRun("go test ./...", "?   example.com/pkg\t[no test files]"), true);
  assert.equal(detectZeroTestsRun("go test ./... -run DoesNotExist", "ok  example.com/pkg\t0.01s [no tests to run]"), true);
  assert.equal(detectZeroTestsRun("go test ./...", "ok  example.com/empty\t0.01s [no tests to run]\nok  example.com/api\t0.12s"), false);
  assert.equal(detectZeroTestsRun("go test ./...", "?   example.com/empty\t[no test files]\nok  example.com/api\t0.12s"), false);
  assert.equal(detectZeroTestsRun("pnpm run typecheck", "collected 0 items"), false);
  assert.equal(detectZeroTestsRun("node --test", "ℹ tests 5\nℹ pass 5\nℹ fail 0"), false);
  assert.equal(detectZeroTestsRun("node --test", "# tests 5\n# pass 5\n# fail 0"), false);
  assert.equal(detectZeroTestsRun("npm test", "ℹ tests 3\nℹ pass 3\nℹ fail 0"), false);
  assert.equal(detectZeroTestsRun("pnpm test", "# tests 3\n# pass 3\n# fail 0"), false);
});

test("shouldReflectRun enforces the balanced full-preset gate unless forced", () => {
  assert.equal(shouldReflectRun({ harness: "quick", activeMinutes: 60, agentSteps: 20 }).run, false);
  assert.equal(shouldReflectRun({ harness: "bug", activeMinutes: 60, agentSteps: 20 }).run, false);
  assert.equal(shouldReflectRun({ harness: "full", activeMinutes: 12, agentSteps: 5, reworkEvents: 1, diffLines: 80 }).run, false);
  assert.equal(shouldReflectRun({ harness: "full", activeMinutes: 12, agentSteps: 5, reworkEvents: 2, diffLines: 149 }).run, false);
  assert.equal(shouldReflectRun({ harness: "full", activeMinutes: 25, agentSteps: 3 }).run, true);
  assert.equal(shouldReflectRun({ harness: "full", activeMinutes: 10, agentSteps: 8 }).run, true);
  assert.equal(shouldReflectRun({ harness: "full", activeMinutes: 10, agentSteps: 5, reworkEvents: 2, diffLines: 150 }).run, true);
  assert.equal(shouldReflectRun({ harness: "quick", activeMinutes: 2, agentSteps: 1, force: true }).run, true);
});

test("checkAccessManifest ignores requiredFor deploy when deployEnabled is false", () => {
  const manifest = [
    { name: "Build API Key", kind: "env", envVar: "BUILD_KEY", requiredFor: "build" },
    { name: "Test CLI", kind: "cli_auth", cli: "gh", requiredFor: "test" },
    { name: "Prod Password Hash", kind: "env", envVar: "PROD_HASH", requiredFor: "deploy" },
    { name: "Optional Key", kind: "env", envVar: "OPT_KEY", requiredFor: "optional" },
  ];
  const noDeploy = checkAccessManifest("/tmp/fake-proj", manifest, {
    deployEnabled: false,
    env: {},
    readText: () => "",
    checkCli: () => true,
  });
  assert.deepEqual(noDeploy.missingRequired.map((x) => x.name), ["Build API Key"]);
  assert.deepEqual(noDeploy.present.map((x) => x.name), ["Test CLI"]);
  assert.deepEqual(noDeploy.missingOptional.map((x) => x.name), ["Optional Key"]);

  const withDeploy = checkAccessManifest("/tmp/fake-proj", manifest, {
    env: {},
    readText: () => "",
    checkCli: () => true,
  });
  assert.deepEqual(withDeploy.missingRequired.map((x) => x.name), ["Build API Key", "Prod Password Hash"]);
});

test("caffeinate lifecycle helpers guard platform, runId, PID reuse, and reconcile ended runs", () => {
  const dir = mkdtempSync(join(tmpdir(), "guards-caf-"));
  try {
    const spawned = [];
    const killed = [];
    const alive = new Set();
    let nextPid = 4200;
    const opts = {
      platform: "darwin",
      serverPid: 999,
      hasBin: () => true,
      isCaffeinatePid: (p) => alive.has(p),
      killPid: (p) => { killed.push(p); alive.delete(p); },
      spawn: (bin, args, spawnOpts) => {
        const pid = nextPid++;
        alive.add(pid);
        spawned.push({ bin, args, spawnOpts, pid });
        return { pid, unref() {}, on() {} };
      },
    };

    assert.equal(startRunCaffeinate(dir, "run-1", { ...opts, platform: "linux" }), null);
    assert.equal(startRunCaffeinate(dir, "../escape", opts), null);
    assert.equal(stopRunCaffeinate(dir, "../escape", opts), false);
    assert.equal(spawned.length, 0);

    // Async spawn failure (no pid, emits error) is swallowed instead of crashing the host.
    let errorHandled = false;
    assert.equal(startRunCaffeinate(dir, "run-err", {
      ...opts,
      spawn: () => ({ pid: undefined, unref() {}, on(ev, fn) { if (ev === "error") { fn(new Error("EPERM")); errorHandled = true; } } }),
    }), null);
    assert.equal(errorHandled, true);

    const pid1 = startRunCaffeinate(dir, "run-1", opts);
    assert.equal(pid1, 4200);
    assert.deepEqual(spawned[0].args, ["-ims", "-w", "999"]);
    // Idempotent reuse when same serverPid and live caffeinate pid.
    assert.equal(startRunCaffeinate(dir, "run-1", opts), 4200);
    assert.equal(spawned.length, 1);

    // Reconcile stops ended/question-waiting run-1 and starts awake run-2.
    reconcileRunCaffeinate(dir, new Set(["run-2"]), opts);
    assert.deepEqual(killed, [4200]);
    assert.equal(spawned.length, 2);

    // PID-reuse guard: non-caffeinate PID is never killed when marker is removed.
    writeFileSync(join(dir, "caffeinate", "run-stale.json"), JSON.stringify({ pid: 5555, serverPid: 999 }));
    assert.equal(stopRunCaffeinate(dir, "run-stale", opts), true);
    assert.deepEqual(killed, [4200]);

    assert.equal(stopRunCaffeinate(dir, "run-2", opts), true);
    assert.deepEqual(killed, [4200, 4201]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("shouldDropOutboxEntry drops resolved ask/pause notices while respecting grace period and CLI errors", () => {
  const now = Date.parse("2026-12-29T21:00:00Z");
  const recent = "2026-12-29T20:59:45Z"; // 15s ago
  const old = "2026-12-29T20:58:00Z"; // 120s ago
  const openQuestions = [
    { runId: "abc123", name: "clarify-1" },
    { runId: "abc123", name: "access-gate-ask-1" },
  ];

  // Open wait and waitPrefix stay queued.
  assert.equal(shouldDropOutboxEntry({ kind: "ask", runId: "abc123", wait: "access-gate-ask-1", queuedAt: old }, { openQuestions, now }).drop, false);
  assert.equal(shouldDropOutboxEntry({ kind: "ask", runId: "abc123", waitPrefix: "clarify", queuedAt: old }, { openQuestions, now }).drop, false);

  // Resolved wait drops after grace window, defers inside grace window.
  assert.equal(shouldDropOutboxEntry({ kind: "ask", runId: "abc123", wait: "scope-2", queuedAt: old }, { openQuestions, now }).drop, true);
  assert.equal(shouldDropOutboxEntry({ kind: "ask", runId: "abc123", wait: "scope-2", queuedAt: recent }, { openQuestions, now }).defer, true);
  assert.equal(shouldDropOutboxEntry({ kind: "ask", runId: "abc123", waitPrefix: "decide-v1-a-r1", queuedAt: old }, { openQuestions, now }).drop, true);

  // Legacy ask and pause messages inferred from text.
  assert.equal(shouldDropOutboxEntry({ text: "Harness run deadbeef is waiting for the owner: \"Merge?\"" }, { openQuestions, now }).drop, true);
  assert.equal(shouldDropOutboxEntry({ text: "Harness run deadbeef paused: boom" }, { openQuestions, pausedRunIds: new Set(["other"]), now }).drop, true);
  assert.equal(shouldDropOutboxEntry({ text: "Harness run deadbeef paused: boom" }, { openQuestions, pausedRunIds: new Set(["deadbeef"]), now }).drop, false);

  // CLI error (openQuestions null) fails safe and keeps ask entries.
  assert.equal(shouldDropOutboxEntry({ kind: "ask", runId: "abc123", wait: "scope-2", queuedAt: old }, { openQuestions: null, now }).drop, false);

  // Never drops ended or resume notices.
  assert.equal(shouldDropOutboxEntry({ kind: "ended", runId: "abc123", text: "Harness run abc123 ended" }, { openQuestions: [], pausedRunIds: new Set(), now }).drop, false);
  assert.equal(shouldDropOutboxEntry({ kind: "resume", runId: "abc123", text: "Harness run abc123 resumed" }, { openQuestions: [], pausedRunIds: new Set(), now }).drop, false);
});

test("isMissingScriptFailure detects missing npm/pnpm scripts only on non-zero exits", () => {
  assert.equal(isMissingScriptFailure({ command: "pnpm run test:ext", exitCode: 1, output: "ERR_PNPM_NO_SCRIPT Missing script: test:ext" }), true);
  assert.equal(isMissingScriptFailure({ command: "npm run test:unit", exitCode: 1, output: 'npm error Missing script: "test:unit"' }), true);
  assert.equal(isMissingScriptFailure({ command: "pnpm run lint; pnpm run test:ext", exitCode: 1, output: "lint error\nERR_PNPM_NO_SCRIPT Missing script: test:ext" }), false);
  assert.equal(isMissingScriptFailure({ command: "pnpm run test:web", exitCode: 1, output: "ERR_PNPM_NO_SCRIPT Missing script: test:ext" }), false);
  assert.equal(isMissingScriptFailure({ command: "pnpm run test:ext", exitCode: 1, output: "AssertionError: expected 1 to equal 2" }), false);
  assert.equal(isMissingScriptFailure({ command: "pnpm run test:ext", exitCode: 0, output: "ERR_PNPM_NO_SCRIPT Missing script: test:ext" }), false);
});

test("findIgnoredCheckCommands matches exact commands and namespaced scripts without false positives", () => {
  const active = ["pnpm run typecheck", "pnpm run test", "pnpm run test:ext", "cd backend && uv run pytest"];
  assert.deepEqual(
    findIgnoredCheckCommands(active, { summary: "Missing script test:ext in package.json", why: "Deferred to Phase 3" }),
    ["pnpm run test:ext"],
  );
  assert.deepEqual(
    findIgnoredCheckCommands(active, { summary: "Drop stale check pnpm run test:ext", why: "Not part of this phase" }),
    ["pnpm run test:ext"],
  );
  assert.deepEqual(
    findIgnoredCheckCommands(active, { summary: "Flaky unit test in sidebar", why: "Unrelated test failure" }),
    [],
  );
  assert.deepEqual(
    findIgnoredCheckCommands(active, { summary: "Ignore pnpm run typecheck and cd backend && uv run pytest", why: "" }),
    ["pnpm run typecheck", "cd backend && uv run pytest"],
  );
  // Longer prefixed command must not also match the shorter root command or its alias.
  assert.deepEqual(
    findIgnoredCheckCommands(
      ["pnpm run test:ext", "cd frontend; pnpm run test:ext"],
      { summary: "Ignore check cd frontend; pnpm run test:ext", why: "Missing script" },
    ),
    ["cd frontend; pnpm run test:ext"],
  );
  // Unmatched prefixed command must not drop the active root check.
  assert.deepEqual(
    findIgnoredCheckCommands(
      ["pnpm run test:ext"],
      { summary: "Missing check: cd frontend; pnpm run test:ext", why: "Not configured" },
    ),
    [],
  );
  // Case-sensitive matching keeps distinct script names separate.
  assert.deepEqual(
    findIgnoredCheckCommands(
      ["pnpm run test:API", "pnpm run test:api"],
      { summary: "Missing script test:api", why: "Ignored" },
    ),
    ["pnpm run test:api"],
  );
});
