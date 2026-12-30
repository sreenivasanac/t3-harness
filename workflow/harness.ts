// Multi-model coding harness (v24):
//   triage -> preflight -> explore -> clarify (playback + visuals) -> plan (8 sections + proofs + access manifest) -> decisions -> plan check -> mockups/options -> approval
//   -> access-gate (upfront keys/CLIs/binaries) -> build (worktree, Karpathy rules + ZERO_RUN guard) -> simplify (opt-in / >=400 lines) -> deterministic checks
//   -> cross-vendor review/fix loop (fresh fixer worktrees, max 2 rounds) -> out-of-scope fixes -> CodeRabbit -> UI polish (opt-in)
//   -> test/fix loop (visual grading + targeted round 2 + cold-start + proofs) -> security+risk
//   -> PR -> CodeRabbit Verify (opt-in PR run, Carrots) -> exact-commit merge -> deploy -> project memory (learn) -> gated long-run self-reflection (reflect)
// Every code-changing step comes before the test loop, so the commit that was tested is the one that ships. The one
// exception: serious CodeRabbit comments on the pull request are fixed and checked again before the merge.
//
// Everything you are likely to change lives outside this file, so editing it needs no version bump:
//   ~/.t3/harness/models/<name>.json          model profile: model, effort and permission mode per step
//   ~/.t3/harness/harnesses/<name>.json       which profile, stages on/off, loop limits
//   ~/.t3/harness/prompts/<step>.md           prompt per step ({{placeholders}}; common.md is prepended)
//   ~/.t3/harness/fallbacks.json              stand-in models for a model that hits its 5-hour or weekly limit
//   <project>/.t3/harness.json                per project: { "harness": "quick", "models": "neon", "deploy": false, "merge": false, ...overrides }
//   <project>/.t3/harness/prompts/<step>.md   per-project prompt override
//   ~/.agents/projects/<project folder name>/ project memory (knowledge.md, testing.md, preferences.md, settings.json)
//
// Start a run:
//   t3 workflow start harness --input '{"project":"/abs/path","task":"..."}' --key <unique-key>
//   optional input: "harness": "quick", "models": "<profile>", "baseRef": "main", "thread": "<thread id to explore in>",
//                   "autopilot": true (take the recommended option for every question), "deploy": false, "merge": false,
//                   "checks": ["..."] (override base-branch checks for this run),
//                   "notifyThread": "<thread id>" (messages that thread when the run asks something, waits for quota or ends)
// Away mode for runs already going: `t3 workflow store set harness/away true` (back: `store set harness/away false`).
// Every later question then takes its recommended option.
// Night hours (10 PM to 8 AM in California; ~/.t3/harness/quiet-hours.json changes them) do the same by the clock. A
// question still open when the night starts takes its recommended option then. A merge the harness has doubts about goes
// to a second model at night (mergecheck.md), which leans towards merging.
// Every answer taken this way is listed with the options not taken: decidedForYou in the run's result,
// decided-for-you.md in the run folder, and the message to notifyThread when the run ends.
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync, readdirSync, copyFileSync, openSync, closeSync } from "node:fs";
import { execFileSync, execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";
import { pickModel, earliestReset, readFallbacks, threadModel, hitDetails, knownOut, label as modelLabel } from "./lib/model-limits.mjs";
import { threadLimit, configureThread, notifyThread, workflowShow } from "./lib/t3-cli.mjs";
import { addFindings, dedupeFindings, seriousComments, seriousInReviews } from "./lib/findings.mjs";
import { runReport, buildReflectDigest } from "./lib/run-report.mjs";
import { readQuietHours, quietAt, decision, decisionsList } from "./lib/owner-away.mjs";
import { diffGrowthExceeded, parseServicesYaml, formatServicesNote, detectChecks, readinessWarnings, parseCodeRabbitOutput, formatMetricRow, checkAccessManifest, resolveArtifactLink, detectZeroTestsRun, shouldReflectRun, startRunCaffeinate, stopRunCaffeinate, isMissingScriptFailure, findIgnoredCheckCommands } from "./lib/guards.mjs";

const { workflow, step, agent, ask, sleep, stop, title, tags, subject, store, pullRequests, within } = T3;

// Same home as install.sh and the Console: T3CODE_HOME when set, else ~/.t3.
const T3_HOME = globalThis.process?.env?.T3CODE_HOME ?? join(homedir(), ".t3");
const HARNESS_HOME = join(T3_HOME, "harness");
// Project memory lives with the owner's agent instructions, not in the project, so every agent finds it.
const AGENTS_HOME = join(homedir(), ".agents");
const SHARED_MEMORY = join(AGENTS_HOME, "memory");
// Per-project answers the harness must not ask twice (Verify set up or not, where it deploys).
const SETTINGS_FILE = "settings.json";
// Shown as a link on every question card. Prefers HARNESS_CONSOLE_URL or ~/.t3/harness/console-url
// (written only after `tailscale serve` succeeds), else loopback.
const CONSOLE_URL = (() => {
  const port = Number(globalThis.process?.env?.HARNESS_CONSOLE_PORT ?? 4317);
  let raw = (globalThis.process?.env?.HARNESS_CONSOLE_URL ?? "").trim();
  if (!raw) {
    const urlFile = join(HARNESS_HOME, "console-url");
    if (existsSync(urlFile)) {
      try { raw = readFileSync(urlFile, "utf8").trim(); } catch {}
    }
  }
  if (!raw) raw = `http://127.0.0.1:${port}`;
  try {
    const u = new URL(raw);
    if (!u.hash) u.hash = "#inbox";
    return u.toString();
  } catch {
    return raw.includes("#") ? raw : `${raw.replace(/\/+$/, "")}/#inbox`;
  }
})();
const LOCKER_WEBHOOK_URL = (() => {
  const fromEnv = (globalThis.process?.env?.HARNESS_LOCKER_WEBHOOK_URL ?? "").trim();
  if (fromEnv) return fromEnv;
  const f = join(HARNESS_HOME, "locker-url");
  if (existsSync(f)) {
    try { return readFileSync(f, "utf8").trim() || null; } catch {}
  }
  return null;
})();
const CONSOLE_LINK = [{ label: "Open in Harness Console", url: CONSOLE_URL }];
const PROMPTS = ["common", "triage", "explore", "clarify", "plan", "plancheck", "design", "build", "review", "fix", "simplify", "polish", "test", "verify", "coderabbit", "risk", "pr", "mergecheck", "deploy", "learn", "reflect"];
// Roles every profile must have, and the role whose model a missing optional one borrows.
const ROLES = ["explore", "plan", "design", "build", "review", "test"];
// review2: the second reviewer on high-risk plans, from the risk scorer's vendor unless a profile names one.
// planReview2: the second plan checker when a harness asks for two (limits.planCheckers), so three vendors see the plan.
// triage: the cheap model that picks the preset; profiles without one use the explore model.
// reflect: long-run self-reflection, borrowing the plan role (Gemini 4 Neon on default and neon profiles).
const ROLE_FALLBACK = { planReview: "review", polish: "review", risk: "review", review2: "risk", memory: "explore", planReview2: "risk", triage: "explore", reflect: "plan" };
const DEFAULT_PROFILE = "default";
// The task types triage sorts a task into; the triage prompt maps each to a preset.
const TASK_TYPES = ["new-app", "live-app-change", "redesign", "library-design", "setup", "bug-fix", "small-fix"];
// Minimum build diff size (added + deleted lines) before running the optional simplify pass.
const SIMPLIFY_MIN_LINES = 400;
// Append-only run outcome log in project memory for regret-free merge tracking.
const METRICS_FILE = "metrics.jsonl";
// Maximum output characters kept per deterministic check command (head + tail).
const CHECK_OUTPUT_MAX = 3000;
const CHECK_TIMEOUT_MS = 5 * 60_000;
const CODERABBIT_TIMEOUT_MS = 30 * 60_000;
const execFileAsync = promisify(execFile);
// Project notes triage reads, cut to this many characters so the cheap model answers in under a minute.
const TRIAGE_NOTES_MAX = 8000;
// Stages triage may never drop: only a preset, a project file or the owner turns these off.
const PROTECTED_STAGES = ["coderabbit", "pr", "merge"];
// Most out-of-scope findings handled in one run, and the default caps on questions after planning.
const MAX_SCOPE_ITEMS = 6;
const DEFAULT_TEST_QUESTIONS = 2;
const DEFAULT_LATER_QUESTIONS = 3;
const SUBDOMAIN_ROOT = "pragnyalabs.com";
// Most agents running at once on each provider account (T3 instanceId), shared by every harness run, so parallel
// runs don't burn a subscription's limits together. Override in ~/.t3/harness/pools.json, e.g. {"claudeAgent": 2}.
const DEFAULT_POOLS = { claudeAgent: 4, codex: 3, antigravity: 3, cursor: 2 };
const DEFAULT_POOL_LIMIT = 3;
const AWAY = store.entry("harness/away", Schema.Boolean);
// Usage limits seen hit, shared by every run and the limit watchdog: limits/<instance>/<bucket> = { resetAt, seenAt }.
const LIMITS_PREFIX = "limits/";
// Most turns one step takes across stand-ins and waits before it gives up (pause, or "not run" for an optional step).
// Each limit hit moves the step on or waits for a reset, so this only stops a step that fails again and again.
const MAX_ATTEMPTS = 10;
// Most times a step sleeps until a reset when every model it may use is out.
const MAX_WAITS = 12;
// Paused runs that have a thread to notify, read by the limit watchdog: notify/<runId> = thread id.
const NOTIFY_PREFIX = "harness/notify/";
// Messages the limit watchdog delivers, trying again until the thread takes them.
const OUTBOX_PREFIX = "watchdog/outbox/";
// Checker roles never run on the model that finished the build (or plan) they check, and use the other models
// that helped only when nothing else has quota.
const CHECKS_BUILD = ["review", "review2", "polish", "test", "risk"];
const CHECKS_PLAN = ["planReview", "planReview2"];
// Written into each run folder by setup, so the Console can show a step's model and mode after its thread is gone.
const RUN_CONFIG_FILE = "config.json";
// T3's own records: token usage per provider turn (read-only).
const T3_STATE_DB = join(T3_HOME, "userdata", "statev2.sqlite");
// What a run took, step by step, in its run folder.
const REPORT_FILE = "time-and-tokens.md";
// Every question the harness answered for the owner, in its run folder, and the most of it one message carries.
const DECIDED_FILE = "decided-for-you.md";
const DECIDED_MESSAGE_MAX = 12000;
// The two answers to a merge the harness has doubts about.
const LEAVE_OPEN = "Leave the PR open";
const MERGE_ANYWAY = "Merge anyway";
// Added to the fix brief once the branch has a pull request.
const PUSH_FIXES =
  "\n\nCommit any code changes on HEAD in your worktree and return `worktree` (`git rev-parse --show-toplevel`). Do not push yourself unless asked; the harness fast-forwards the PR branch and pushes it after verifying your commits. " +
  "Also return `blockers`: how many of these comments are right and still unfixed (one you judged wrong is not a blocker; say why in the summary).";
// Added to the choices for a setup problem (a missing key, a service that is down): carry on, nothing to build.
const SETUP_SKIP = "Carry on without it";
const SETUP_DONE = "I fixed it";

const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {});

// Two-level merge: a key in `b` replaces the same key in `a`, except plain objects, which merge one level.
function merge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) {
    const both = v && a[k] && typeof v === "object" && typeof a[k] === "object" && !Array.isArray(v);
    out[k] = both ? { ...a[k], ...v } : v;
  }
  return out;
}
// Per-role merge: a project that overrides one field of a role keeps the role's other fields.
function mergeRoles(base = {}, over = {}) {
  const out = { ...base };
  for (const [r, v] of Object.entries(over ?? {})) out[r] = { ...(base[r] ?? {}), ...v };
  return out;
}

// Loads a named JSON file from a folder, following its "inherits" chain (roles merge per role).
function loadChain(kind, name, seen = []) {
  if (seen.includes(name)) throw new Error(`${kind} "inherits" loop: ${[...seen, name].join(" > ")}`);
  const file = join(HARNESS_HOME, kind, `${name}.json`);
  if (!existsSync(file)) throw new Error(`no ${kind} file at ${file}`);
  const own = readJson(file);
  if (!own.inherits) return own;
  const parent = loadChain(kind, own.inherits, [...seen, name]);
  const out = merge(parent, own);
  out.roles = mergeRoles(parent.roles, own.roles);
  return out;
}

const git = (cwd, args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
// The owner's login shell, so tools installed under ~/.local/bin or Homebrew are found from T3's server.
const sh = (cmd, cwd) => execFileSync("/bin/zsh", ["-lc", cmd], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60000 }).trim();
const ok = (cmd, cwd) => { try { sh(cmd, cwd); return true; } catch { return false; } };
// Asynchronous shell runner for long or server-touching steps so the T3 server event loop never blocks.
async function runSh(cmd, cwd, timeoutMs = 60_000, { caffeinate = false } = {}) {
  const useCaffeinate = caffeinate && globalThis.process?.platform === "darwin" && existsSync("/usr/bin/caffeinate");
  const bin = useCaffeinate ? "/usr/bin/caffeinate" : "/bin/zsh";
  const args = useCaffeinate ? ["-is", "/bin/zsh", "-lc", cmd] : ["-lc", cmd];
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, { cwd, encoding: "utf8", timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 });
    return { ok: true, code: 0, stdout: stdout ?? "", stderr: stderr ?? "" };
  } catch (e) {
    return { ok: false, code: typeof e.code === "number" ? e.code : 1, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? e.message ?? "") };
  }
}
const clipOutput = (text, limit = CHECK_OUTPUT_MAX) => {
  const s = String(text ?? "").trim();
  if (s.length <= limit) return s;
  const half = Math.floor((limit - 40) / 2);
  return `${s.slice(0, half)}\n... [truncated ${s.length - limit} chars] ...\n${s.slice(-half)}`;
};
function readFromBase(project, baseRef, relPath) {
  let hasBase = false;
  try { git(project, ["rev-parse", "--verify", baseRef]); hasBase = true; } catch {}
  if (hasBase) {
    try { return git(project, ["show", `${baseRef}:${relPath}`]); } catch { return null; }
  }
  const full = join(project, relPath);
  return existsSync(full) ? readFileSync(full, "utf8") : null;
}
function hasInBase(project, baseRef, relPath) {
  let hasBase = false;
  try { git(project, ["rev-parse", "--verify", baseRef]); hasBase = true; } catch {}
  if (hasBase) {
    try { git(project, ["cat-file", "-e", `${baseRef}:${relPath}`]); return true; } catch { return false; }
  }
  return existsSync(join(project, relPath));
}
function changedFilesBetween(project, baseRef, branch) {
  const raw = git(project, ["diff", "--name-only", `${baseRef}...${branch}`]);
  return raw ? raw.split("\n").map((l) => l.trim()).filter(Boolean) : [];
}
function countDiffLines(project, baseRef, branch) {
  const raw = git(project, ["diff", "--numstat", `${baseRef}...${branch}`]);
  if (!raw) return 0;
  let total = 0;
  for (const line of raw.split("\n")) {
    const [a, b] = line.split("\t");
    if (/^\d+$/.test(a)) total += Number(a);
    if (/^\d+$/.test(b)) total += Number(b);
  }
  return total;
}
function hasPlaywrightChromium() {
  for (const dir of [join(homedir(), "Library", "Caches", "ms-playwright"), join(homedir(), ".cache", "ms-playwright")]) {
    try { if (readdirSync(dir).some((e) => e.startsWith("chromium"))) return true; } catch {}
  }
  return false;
}
async function runProjectChecks(worktreePath, commands) {
  if (!commands.length || !worktreePath || !existsSync(worktreePath)) return { ok: true, results: [] };
  const results = [];
  let allOk = true;
  for (const command of commands) {
    const r = await runSh(command, worktreePath, CHECK_TIMEOUT_MS, { caffeinate: true });
    const combined = `${r.stdout}\n${r.stderr}`;
    const zeroRun = r.ok && detectZeroTestsRun(command, combined);
    if (!r.ok || zeroRun) allOk = false;
    const msg = zeroRun ? `[ZERO_RUN] test command exited 0 but executed 0 tests\n${combined}` : combined;
    results.push({ command, exitCode: zeroRun ? 1 : r.code, output: clipOutput(msg) });
  }
  return { ok: allOk, results };
}
const formatCheckFailures = (checksRes) =>
  checksRes.results.filter((r) => r.exitCode !== 0).map((r) => `Command: ${r.command} (exit ${r.exitCode})\n${r.output}`).join("\n\n");
function guardReadOnlyWorktree(project, worktreePath, branch, stepName) {
  if (!worktreePath || !existsSync(worktreePath)) return { clean: true, detail: "" };
  const dirty = git(worktreePath, ["status", "--porcelain"]);
  let head = "";
  let expected = "";
  try { head = git(worktreePath, ["rev-parse", "HEAD"]); expected = git(project, ["rev-parse", `refs/heads/${branch}`]); } catch {}
  if (!dirty && (!head || !expected || head === expected)) return { clean: true, detail: "" };
  const reasons = [];
  if (dirty) {
    try { git(worktreePath, ["stash", "push", "-u", "-m", `harness/readonly-edit-${stepName}`]); reasons.push(`modified files stashed as harness/readonly-edit-${stepName}`); }
    catch { reasons.push("worktree left dirty (stash failed)"); }
  }
  if (head && expected && head !== expected) reasons.push(`HEAD moved from ${expected.slice(0, 7)} to ${head.slice(0, 7)}`);
  return { clean: false, detail: `${stepName} (read-only) touched its worktree: ${reasons.join("; ")}` };
}
async function runCodeRabbitCli(worktreePath, baseRef, artifacts) {
  const rawPath = join(artifacts, "coderabbit-raw.jsonl");
  if (!worktreePath || !existsSync(worktreePath)) return { rawPath, completed: false, hasFindings: false, findingCount: 0, summary: "worktree missing" };
  let mergeBase = baseRef;
  try { mergeBase = git(worktreePath, ["merge-base", baseRef, "HEAD"]); } catch {}
  const bin = (await runSh("command -v cr-review", worktreePath)).ok ? "cr-review" : "coderabbit review";
  const r = await runSh(`${bin} --deep --agent --committed --base-commit "${mergeBase}"`, worktreePath, CODERABBIT_TIMEOUT_MS, { caffeinate: true });
  const combined = [r.stdout, r.stderr].filter(Boolean).join("\n");
  writeFileSync(rawPath, combined);
  const parsed = parseCodeRabbitOutput(combined, r.code);
  return { rawPath, ...parsed };
}
async function getPrHeadSha(prUrl) {
  const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(String(prUrl ?? ""));
  if (!m) return null;
  try {
    const { stdout } = await execFileAsync("/bin/zsh", ["-lc", 'gh api "$1" --jq .head.sha', "zsh", `repos/${m[1]}/pulls/${m[2]}`], { encoding: "utf8", timeout: 60_000 });
    return stdout.trim() || null;
  } catch { return null; }
}
// Atomically merges a GitHub PR only if its head still matches expectedSha (prevents check-then-merge TOCTOU races).
async function mergePrAtSha(prUrl, expectedSha) {
  const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(String(prUrl ?? ""));
  if (!m) throw new Error(`not a GitHub PR URL: ${prUrl}`);
  const { stdout: repoJson } = await execFileAsync("/bin/zsh", ["-lc", 'gh api "$1" --jq "{merge:.allow_merge_commit,squash:.allow_squash_merge,rebase:.allow_rebase_merge}"', "zsh", `repos/${m[1]}`], { encoding: "utf8", timeout: 60_000 });
  const allow = JSON.parse(repoJson || "{}");
  const method = allow.merge !== false ? "merge" : allow.squash ? "squash" : allow.rebase ? "rebase" : "merge";
  await execFileAsync("/bin/zsh", ["-lc", 'gh api -X PUT "$1" -f sha="$2" -f merge_method="$3"', "zsh", `repos/${m[1]}/pulls/${m[2]}/merge`, expectedSha, method], { encoding: "utf8", timeout: 60_000 });
}

const projectOf = (payload) => resolve(payload.project.replace(/^~(?=\/|$)/, homedir()));
const runFolder = (project, runId) => join(project, ".t3", "harness", "runs", runId);

// The answers taken for the owner, for the message that says the run ended; "" when there were none.
function decidedMessage(payload, runId) {
  try {
    const file = join(runFolder(projectOf(payload), runId), DECIDED_FILE);
    if (!existsSync(file)) return "";
    const text = readFileSync(file, "utf8");
    return `\n\nShow the owner this list in full, with the options not taken (${file}):\n\n` +
      (text.length > DECIDED_MESSAGE_MAX ? `${text.slice(0, DECIDED_MESSAGE_MAX)}\n(cut here: read the rest in the file)` : text);
  } catch { return ""; }
}

// Reads config, profile and prompts once per run; the result is journaled, so replays use the same values.
// `routed` is the preset triage (or the owner on the triage card) picked; it wins over the run and project files.
function setupRun(payload, runId, routed) {
  const project = projectOf(payload);
  if (!existsSync(project)) throw new Error(`project folder not found: ${project}`);
  const local = readJson(join(project, ".t3", "harness.json"));
  const harness = routed ?? payload.harness ?? local.harness ?? "full";
  const { harness: _ignored, ...overrides } = local;
  const harnessConfig = loadChain("harnesses", harness);
  const config = merge(harnessConfig, overrides);
  const models = payload.models ?? local.models ?? config.models ?? DEFAULT_PROFILE;
  const profile = loadChain("models", models);
  config.models = models;
  // The profile gives every role; harness or project files may still override single fields of a role.
  config.roles = mergeRoles(mergeRoles(profile.roles, harnessConfig.roles), overrides.roles);
  config.runtimeModes = { ...(profile.runtimeModes ?? {}), ...(config.runtimeModes ?? {}) };
  for (const [src, val] of [["config", config.allowSameModelCheck], ["profile", profile.allowSameModelCheck]]) {
    if (val !== undefined && typeof val !== "boolean") {
      throw new Error(`${src} allowSameModelCheck must be boolean, got ${JSON.stringify(val)}`);
    }
  }
  config.allowSameModelCheck = config.allowSameModelCheck ?? profile.allowSameModelCheck ?? false;
  if (payload.deploy === false) config.deploy = false;
  if (payload.merge === false) config.merge = false;
  config.pools = { ...DEFAULT_POOLS, ...readJson(join(HARNESS_HOME, "pools.json")) };
  if (payload.lock !== undefined) config.lock = payload.lock;
  for (const r of ROLES) if (!config.roles?.[r]?.model) throw new Error(`model profile "${models}" has no model for step "${r}"`);

  // `symbolic-ref` names the branch even before the first commit, so preflight (not setup) reports a repo with none.
  let baseRef = payload.baseRef;
  if (!baseRef) { try { baseRef = git(project, ["symbolic-ref", "--short", "HEAD"]); } catch { baseRef = "HEAD"; } }
  const artifacts = runFolder(project, runId);
  mkdirSync(artifacts, { recursive: true });
  // Model names and modes only: no prompts, no secrets.
  const record = { harness, models, exploreThread: payload.thread ?? null, roles: config.roles, runtimeModes: config.runtimeModes };
  writeFileSync(join(artifacts, RUN_CONFIG_FILE), JSON.stringify(record, null, 2) + "\n");

  // Project memory in ~/.agents/projects/<name>/. A memory folder an older harness kept inside the project is
  // copied over once (never moved: the old files stay where they were).
  const name = basename(project);
  const memory = join(AGENTS_HOME, "projects", name);
  mkdirSync(memory, { recursive: true });
  mkdirSync(SHARED_MEMORY, { recursive: true });
  const oldMemory = join(project, ".t3", "harness", "memory");
  if (existsSync(oldMemory)) {
    for (const f of readdirSync(oldMemory)) if (f.endsWith(".md") && !existsSync(join(memory, f))) copyFileSync(join(oldMemory, f), join(memory, f));
  }
  // Keep run files and saved follow-ups out of git with the local exclude file (never touches tracked files).
  const exclude = resolve(project, git(project, ["rev-parse", "--git-path", "info/exclude"]));
  mkdirSync(dirname(exclude), { recursive: true });
  const excluded = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  for (const entry of [".t3/harness/runs/", ".t3/harness/follow-ups.json"]) {
    if (!excluded.includes(entry)) appendFileSync(exclude, `\n${entry}\n`);
  }

  const prompts = {};
  for (const p of PROMPTS) {
    const file = [join(project, ".t3", "harness", "prompts", `${p}.md`), join(HARNESS_HOME, "prompts", `${p}.md`)].find(existsSync);
    if (!file) throw new Error(`missing prompt ${p}.md`);
    prompts[p] = readFileSync(file, "utf8");
  }
  const optionalPrompt = (fileName) => {
    const f = [join(project, ".t3", "harness", "prompts", fileName), join(HARNESS_HOME, "prompts", fileName)].find(existsSync);
    return f ? readFileSync(f, "utf8") : "";
  };
  const paperDesign = optionalPrompt("paper-design.md");
  const paperBuild = optionalPrompt("paper-build.md");
  // The presets on this machine with their descriptions, and the project's notes, for triage.
  // A preset file that does not parse is left off the list, so it cannot break a run that does not use it.
  const presets = readdirSync(join(HARNESS_HOME, "harnesses")).filter((f) => /^[a-z0-9][a-z0-9-]*\.json$/.test(f)).flatMap((f) => {
    try { return [{ name: f.slice(0, -5), description: String(readJson(join(HARNESS_HOME, "harnesses", f)).description ?? "") }]; } catch { return []; }
  });
  const notes = readdirSync(memory).filter((f) => f.endsWith(".md")).sort()
    .map((f) => `### ${f}\n${readFileSync(join(memory, f), "utf8")}`).join("\n\n").slice(0, TRIAGE_NOTES_MAX);
  // Read explicit checks and optional services.yaml from baseRef only (when baseRef exists)
  // so a branch or stray working-copy file cannot weaken or disable base checks.
  const baseLocalText = readFromBase(project, baseRef, ".t3/harness.json");
  let baseLocal = {};
  if (baseLocalText) { try { baseLocal = JSON.parse(baseLocalText); } catch {} }
  const explicitChecks = Array.isArray(payload.checks)
    ? payload.checks
    : Array.isArray(baseLocal.checks) ? baseLocal.checks : undefined;
  const servicesText = readFromBase(project, baseRef, ".t3/services.yaml");
  const services = servicesText ? parseServicesYaml(servicesText) : null;
  const checks = detectChecks(project, {
    baseConfig: { checks: explicitChecks },
    services,
    readFile: (rel) => readFromBase(project, baseRef, rel),
    hasPath: (rel) => hasInBase(project, baseRef, rel),
  });
  const servicesNote = formatServicesNote(services);
  return {
    project, name, artifacts, memory, sharedMemory: SHARED_MEMORY, date: new Date().toISOString().slice(0, 10), baseRef, harness,
    config: JSON.stringify(config), settings: JSON.stringify(readJson(join(memory, SETTINGS_FILE))), prompts,
    paperDesign, paperBuild,
    presets, notes, chosen: !!(routed ?? payload.harness ?? local.harness),
    checks, servicesNote,
  };
}

// Checks, in the first minute, what would otherwise fail hours later. `stopNow` problems end the run;
// `missing` ones turn the steps that need them off, after asking; `warnings` are non-blocking readiness notes.
async function preflight(project, cfg, info = {}) {
  const stopNow = [];
  const missing = [];
  if (!ok("git rev-parse --verify HEAD", project)) stopNow.push("the repository has no commit yet: commit once, then start the run again");
  if (!ok("git symbolic-ref -q HEAD", project) && !cfg.baseRef) stopNow.push("the checkout is on a detached HEAD: check out a branch, or pass baseRef");
  const unregistered = await registerProject(project);
  if (unregistered) stopNow.push(unregistered);
  if (cfg.stages.coderabbit && !ok("coderabbit auth status")) missing.push({ what: "CodeRabbit is not signed in (`coderabbit auth login`)", stages: ["coderabbit", "verify"] });
  if (cfg.stages.pr && !ok("gh auth status")) missing.push({ what: "the GitHub CLI is not signed in (`gh auth login`)", stages: ["pr", "verify", "merge", "deploy"] });
  if (cfg.stages.pr && !sh("git remote", project)) missing.push({ what: "the repository has no git remote", stages: ["pr", "verify", "merge", "deploy"] });
  const warnings = readinessWarnings({
    hasTestingMd: info.memory ? existsSync(join(info.memory, "testing.md")) : false,
    checks: info.checks ?? [],
    hasUiStages: !!(cfg.stages.polish || cfg.stages.verify),
    hasPlaywrightChromium: hasPlaywrightChromium(),
  });
  return { stopNow, missing, warnings };
}

// Agent steps run inside a T3 project, so a folder T3 does not know fails at explore. Adds it as a project
// (a folder already added is left as it is); returns why that failed, or null. Without the t3 command the
// check is skipped. `t3 project add` asks this same server, which runs this workflow, so it must not block.
async function registerProject(project) {
  if (!ok("command -v t3")) return null;
  try {
    await promisify(execFile)("/bin/zsh", ["-lc", 't3 project add "$1"', "zsh", project], { encoding: "utf8", timeout: 60000 });
    return null;
  } catch (e) {
    const said = `${e.stdout ?? ""}\n${e.stderr ?? ""}`;
    if (/ProjectAlreadyExists|already exists/i.test(said)) return null;
    const why = said.split("\n").map((l) => l.trim()).find(Boolean) ?? String(e.message ?? e);
    return `T3 Code could not add this folder as a project (\`t3 project add ${project}\`): ${why}`;
  }
}

// Fails unless the build left a branch with commits the base does not have.
function checkBranch(project, branch, baseRef) {
  try { git(project, ["rev-parse", "--verify", `refs/heads/${branch}`]); } catch { return `the build returned branch "${branch}", which does not exist`; }
  const ahead = Number(git(project, ["rev-list", "--count", `${baseRef}..${branch}`]));
  return ahead > 0 ? null : `branch "${branch}" has no commits that ${baseRef} does not have`;
}

// Appends the findings the owner saved for later to the project's follow-ups file, which the Console lists.
function saveFollowUps(project, runId, date, items) {
  const file = join(project, ".t3", "harness", "follow-ups.json");
  const all = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  const next = [...all, ...items.map((it, i) => ({ id: `${runId.slice(0, 8)}-${i + 1}`, runId, date, ...it }))];
  writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
  return { saved: items.length, file };
}

// Remembers findings the owner chose to ignore, so later runs do not raise them again.
function rememberIgnored(memory, date, items) {
  const lines = items.map((it) => `- ${it.summary}${it.file ? ` (${it.file})` : ""} [ignored ${date}]`).join("\n");
  appendFileSync(join(memory, "ignored.md"), `${existsSync(join(memory, "ignored.md")) ? "" : "# Findings the owner chose to ignore\n\n"}${lines}\n`);
  return { saved: items.length, file: join(memory, "ignored.md") };
}

function saveSetting(memory, key, value) {
  const file = join(memory, SETTINGS_FILE);
  const all = readJson(file);
  all[key] = value;
  writeFileSync(file, JSON.stringify(all, null, 2) + "\n");
  return { saved: 1, file };
}

// Opens the plan (and mockups) in Plannotator for inline comments (Tailscale HTTPS first, loopback fallback),
// waits briefly for its session URL, and leaves it detached. Verdict lands in `out` (--result-file).
async function openPlannotator(files, out, label) {
  let bin = "";
  try { bin = sh("command -v plannotator"); } catch { return { opened: false, url: null }; }
  const logPath = `${out}.log`;
  const trySpawn = (withTailscale) =>
    new Promise((resolveStart) => {
      const fd = openSync(logPath, "w");
      const args = ["annotate", ...files, "--gate", "--json", ...(withTailscale ? ["--tailscale"] : []), "--result-file", out, "--title", label];
      let child;
      try {
        child = spawn(bin, args, { detached: true, env: { ...process.env, PLANNOTATOR_BROWSER: "none" }, stdio: ["ignore", fd, fd] });
      } finally {
        // The child inherits its own descriptor; close the parent's copy immediately.
        closeSync(fd);
      }
      let done = false;
      let exitedEarly = false;
      const finish = (res) => { if (!done) { done = true; clearInterval(poll); clearTimeout(timer); child.unref(); resolveStart(res); } };
      child.on("error", () => finish({ opened: false, url: null, retry: false }));
      child.on("exit", (code) => { if (!done) { exitedEarly = true; finish({ opened: false, url: null, retry: withTailscale && code !== 0 }); } });
      const poll = setInterval(() => {
        if (!existsSync(logPath)) return;
        const text = readFileSync(logPath, "utf8");
        const tsUrl = [...text.matchAll(/(https:\/\/[^\s]+ts\.net(?::\d+)?\S*)/gi)].map((m) => m[1])[0];
        const readyUrl = [...text.matchAll(/session ready:\s*(https?:\/\/\S+)/gi)].map((m) => m[1])[0];
        const url = tsUrl ?? readyUrl ?? null;
        if (url) finish({ opened: true, url, retry: false });
      }, 250);
      const timer = setTimeout(() => finish({ opened: !exitedEarly, url: null, retry: false }), 8000);
    });
  const first = await trySpawn(globalThis.process?.env?.HARNESS_TAILSCALE !== "0");
  if (first.retry) {
    const second = await trySpawn(false);
    return { opened: second.opened, url: second.url };
  }
  return { opened: first.opened, url: first.url };
}
// Fast-forwards the build branch worktree to a fresh fixer worktree's HEAD when the fixer made new commits.
function ffBranchFromWorktree(mainWt, branch, beforeSha, fixerWt, push = false) {
  if (!fixerWt || !existsSync(fixerWt)) return { changed: false, sha: beforeSha };
  let fixerSha = "";
  try { fixerSha = git(fixerWt, ["rev-parse", "HEAD"]); } catch { return { changed: false, sha: beforeSha }; }
  if (!fixerSha || fixerSha === beforeSha) return { changed: false, sha: beforeSha };
  try { git(mainWt, ["merge-base", "--is-ancestor", beforeSha, fixerSha]); } catch { return { changed: false, sha: beforeSha }; }
  git(mainWt, ["merge", "--ff-only", fixerSha]);
  if (push) git(mainWt, ["push", "origin", branch]);
  return { changed: true, sha: fixerSha };
}
// Plannotator's verdict (result file JSON or last JSONL line with `decision`), or null while still open.
function readPlannotator(out) {
  if (!existsSync(out)) return null;
  const raw = readFileSync(out, "utf8").trim();
  if (!raw) return null;
  try {
    const single = JSON.parse(raw);
    if (single && typeof single.decision === "string") return { decision: single.decision, feedback: String(single.feedback ?? "") };
  } catch {}
  for (const line of raw.split("\n").reverse()) {
    try { const v = JSON.parse(line); if (v && typeof v.decision === "string") return { decision: v.decision, feedback: String(v.feedback ?? "") }; } catch {}
  }
  return null;
}

// Removes the worktrees this run's review, test and other read-only agents used, with their t3/ branches.
// The build worktree goes too once its branch is merged.
function cleanup(project, paths) {
  const removed = [];
  const list = sh("git worktree list --porcelain", project).split("\n\n");
  for (const path of paths) {
    const entry = list.find((e) => e.startsWith(`worktree ${path}\n`) || e === `worktree ${path}`);
    if (!entry) continue;
    const branch = /branch refs\/heads\/(\S+)/.exec(entry)?.[1];
    try { git(project, ["worktree", "remove", "--force", path]); removed.push(path); } catch { continue; }
    if (branch && branch.startsWith("t3/")) { try { git(project, ["branch", "-D", branch]); } catch {} }
  }
  return removed;
}

// Writes the run's time and tokens per step to its folder and returns summary metrics. Asynchronous: the t3
// command asks this same server.
async function usageReport(runId, artifacts) {
  const { run, steps } = await workflowShow(runId);
  const turnsOf = (threadId) => {
    const safe = threadId.replace(/'/g, "''");
    const raw = execFileSync("sqlite3", ["-readonly", "-json", T3_STATE_DB, `select payload_json from orchestration_v2_projection_provider_turns where thread_id = '${safe}'`], { encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
    return raw.trim() ? JSON.parse(raw).map((r) => JSON.parse(r.payload_json)) : [];
  };
  const { line, table, activeMinutes, agentSteps } = runReport({ run, steps, turnsOf, threadModelOf: (tid) => threadModel(T3_HOME, tid) });
  const file = join(artifacts, REPORT_FILE);
  writeFileSync(file, `# Time and tokens of this run\n\n${line}.\n\n${table}\n`);
  return { line: `${line} (${file})`, file, activeMinutes, agentSteps };
}

async function writeReflectDigest({ runId, artifacts, harness, projectName, results, prUrl, merged, deployedUrl }) {
  const { run, steps } = await workflowShow(runId);
  const turnsOf = (threadId) => {
    const safe = threadId.replace(/'/g, "''");
    try {
      const raw = execFileSync("sqlite3", ["-readonly", "-json", T3_STATE_DB, `select payload_json from orchestration_v2_projection_provider_turns where thread_id = '${safe}'`], { encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
      return raw.trim() ? JSON.parse(raw).map((r) => JSON.parse(r.payload_json)) : [];
    } catch { return []; }
  };
  const failedItemsOf = (threadId) => {
    const safe = threadId.replace(/'/g, "''");
    try {
      const since = Number.isFinite(Date.parse(run.startedAt)) ? new Date(Date.parse(run.startedAt)).toISOString().replace(/'/g, "''") : "";
      const sinceClause = since ? ` and updated_at >= '${since}'` : "";
      const raw = execFileSync("sqlite3", ["-readonly", "-json", T3_STATE_DB, `select payload_json from orchestration_v2_projection_turn_items where thread_id = '${safe}' and status = 'failed' and type in ('command_execution','dynamic_tool','file_change','file_search')${sinceClause}`], { encoding: "utf8", timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
      return raw.trim() ? JSON.parse(raw).map((r) => {
        const p = JSON.parse(r.payload_json);
        return { tool: p.toolName || p.toolNonExecutionKind || "command", output: typeof p.output === "string" ? p.output : JSON.stringify(p.output ?? "") };
      }) : [];
    } catch { return []; }
  };
  const dismissedPath = join(AGENTS_HOME, "retro", "dismissed.md");
  const dismissedText = existsSync(dismissedPath) ? readFileSync(dismissedPath, "utf8") : "";
  const body = buildReflectDigest({ run, steps, turnsOf, threadModelOf: (tid) => threadModel(T3_HOME, tid), failedItemsOf, harness, projectName, results, dismissedText, prUrl, merged, deployedUrl });
  const digestPath = join(artifacts, "reflect-digest.md");
  writeFileSync(digestPath, `${body}\n`);
  return digestPath;
}

// CodeRabbit's critical and major comments on a pull request. Its check passes even when it left some.
async function prComments(url) {
  const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
  if (!m) return []; // not GitHub
  const rows = async (kind) => {
    const { stdout } = await promisify(execFile)("/bin/zsh", ["-lc", 'gh api --paginate --slurp "$1"', "zsh", `repos/${m[1]}/pulls/${m[2]}/${kind}`], { encoding: "utf8", timeout: 60_000, maxBuffer: 32 * 1024 * 1024 });
    return JSON.parse(stdout).flat();
  };
  const [comments, reviews] = await Promise.all([rows("comments"), rows("reviews")]);
  return [...seriousComments(comments), ...seriousInReviews(reviews)];
}

// The steps a config runs, in order, for the triage card ("explore, plan, build, simplify, review x2, ...").
function stepsOf(c, skip = []) {
  const on = (s) => c.stages?.[s] !== false && !skip.includes(s);
  const after = on("build")
    ? ["build", on("simplify") && "simplify", c.limits?.reviewRounds > 0 && `review x${c.limits.reviewRounds}`, on("coderabbit") && "CodeRabbit",
       on("polish") && "polish", c.limits?.testRounds > 0 && "test", on("pr") && "PR", on("pr") && on("verify") && "Verify",
       on("merge") && c.merge !== false && "merge", on("deploy") && c.merge !== false && c.deploy !== false && "deploy", on("memory") && "memory", on("reflect") && "reflect"]
    : [on("planApproval") && "Plannotator review"];
  const checkers = (c.limits?.planCheckers ?? 1) >= 2 ? "plan check x2" : "plan check";
  return ["explore", on("clarify") && "questions", "plan", on("decisions") && "decisions", on("planCheck") && checkers, on("design") && "mockups",
    on("planApproval") && on("build") && "approval", ...after].filter(Boolean).join(", ");
}

const render = (tpl, vars) => tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] === undefined ? "" : String(vars[k])));

const Setup = Schema.Struct({
  project: Schema.String,
  name: Schema.String,
  artifacts: Schema.String,
  memory: Schema.String,
  sharedMemory: Schema.String,
  date: Schema.String,
  baseRef: Schema.String,
  harness: Schema.String,
  config: Schema.String,
  settings: Schema.String,
  prompts: Schema.Record(Schema.String, Schema.String),
  paperDesign: Schema.String,
  paperBuild: Schema.String,
  presets: Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.String })),
  notes: Schema.String,
  // True when the run, the project file or triage named the harness: triage then does not run (again).
  chosen: Schema.Boolean,
  checks: Schema.Array(Schema.String),
  servicesNote: Schema.String,
});
const Preflight = Schema.Struct({
  stopNow: Schema.Array(Schema.String),
  missing: Schema.Array(Schema.Struct({ what: Schema.String, stages: Schema.Array(Schema.String) })),
  warnings: Schema.Array(Schema.String),
});
const CheckResult = Schema.Struct({ command: Schema.String, exitCode: Schema.Number, output: Schema.String });
const ChecksOut = Schema.Struct({ ok: Schema.Boolean, results: Schema.Array(CheckResult), sha: Schema.NullOr(Schema.String) });
const AccessItem = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(["env", "cli_auth", "binary", "service", "console_oauth"]),
  envVar: Schema.optional(Schema.NullOr(Schema.String)),
  binary: Schema.optional(Schema.NullOr(Schema.String)),
  cli: Schema.optional(Schema.NullOr(Schema.String)),
  whereToGet: Schema.optional(Schema.NullOr(Schema.String)),
  provisioner: Schema.optional(Schema.Literals(["auto_api", "auto_cli", "user_locker", "grok_bot_browser"])),
  requiredFor: Schema.optional(Schema.Literals(["build", "test", "deploy", "optional"])),
});
const AccessEntryOut = Schema.Struct({
  name: Schema.String,
  kind: Schema.String,
  envVar: Schema.NullOr(Schema.String),
  whereToGet: Schema.NullOr(Schema.String),
  requiredFor: Schema.String,
  provisioner: Schema.String,
});
const AccessCheckOut = Schema.Struct({
  present: Schema.Array(AccessEntryOut),
  missingRequired: Schema.Array(AccessEntryOut),
  missingOptional: Schema.Array(AccessEntryOut),
});
const PlannotatorOpenOut = Schema.Struct({ opened: Schema.Boolean, url: Schema.NullOr(Schema.String) });
const FixOut = Schema.Struct({ summary: Schema.String, worktree: Schema.String });
const FfOut = Schema.Struct({ changed: Schema.Boolean, sha: Schema.String });
const GuardOut = Schema.Struct({ clean: Schema.Boolean, detail: Schema.String });
const CodeRabbitCliOut = Schema.Struct({
  rawPath: Schema.String,
  completed: Schema.Boolean,
  hasFindings: Schema.Boolean,
  findingCount: Schema.Number,
  summary: Schema.String,
});
const TriageOut = Schema.Struct({
  taskType: Schema.Literals(TASK_TYPES),
  preset: Schema.String,
  // Stages of that preset to turn off for this task (only off: triage never adds a step).
  skip: Schema.Array(Schema.String),
  confident: Schema.optional(Schema.Boolean),
  why: Schema.String,
});
const Option_ = Schema.Struct({ label: Schema.String, description: Schema.String, recommended: Schema.Boolean, link: Schema.optional(Schema.String) });
const Decision = Schema.Struct({ question: Schema.String, why: Schema.String, visual: Schema.optional(Schema.String), options: Schema.Array(Option_) });
const Question = Schema.Struct({
  question: Schema.String,
  why: Schema.String,
  area: Schema.Literals(["product", "design", "technical"]),
  multiSelect: Schema.Boolean,
  visual: Schema.optional(Schema.String),
  options: Schema.Array(Option_),
});
// A question a step after planning may put to the owner when it hits a real unknown.
const LaterQuestion = Schema.Struct({ question: Schema.String, why: Schema.String, options: Schema.Array(Option_) });
const ClarifyOut = Schema.Struct({ understanding: Schema.optional(Schema.String), questions: Schema.Array(Question), assumptions: Schema.Array(Schema.String) });
const VariantOption = Schema.Struct({ key: Schema.String, title: Schema.String, description: Schema.String, recommended: Schema.Boolean, link: Schema.String });
const VariantChoice = Schema.Struct({ key: Schema.String, title: Schema.String, question: Schema.String, options: Schema.Array(VariantOption) });
const Platform = Schema.Literals(["web", "ios", "android", "expo", "macos", "cli", "library", "other"]);
const PlanOut = Schema.Struct({
  planPath: Schema.String,
  summary: Schema.String,
  hasUi: Schema.Boolean,
  // True when the screens the task changes already exist in the app (options are then built as real components).
  uiExists: Schema.optional(Schema.Boolean),
  platform: Schema.optional(Platform),
  // Sets the review: low = one round, high = two reviewers from different vendors every round.
  risk: Schema.optional(Schema.Literals(["low", "medium", "high"])),
  accessManifest: Schema.optional(Schema.Array(AccessItem)),
  decisions: Schema.Array(Decision),
});
const DesignOut = Schema.Struct({
  indexPath: Schema.String,
  designPlanPath: Schema.String,
  screenshots: Schema.Array(Schema.String),
  summary: Schema.String,
  choices: Schema.Array(VariantChoice),
  // Existing UI: the throwaway branch that holds the options as real components, and its worktree.
  branch: Schema.optional(Schema.NullOr(Schema.String)),
  worktree: Schema.optional(Schema.NullOr(Schema.String)),
  // Drawn in Paper: the file the build reads the picked frames back from (null when the design fell back to HTML).
  paperFileId: Schema.optional(Schema.NullOr(Schema.String)),
});
const BuildOut = Schema.Struct({
  branch: Schema.String,
  worktreePath: Schema.String,
  summary: Schema.String,
  checks: Schema.Array(Schema.String),
  notVerified: Schema.Array(Schema.String),
  question: Schema.optional(Schema.NullOr(LaterQuestion)),
});
const Finding = Schema.Struct({
  severity: Schema.Literals(["blocking", "major", "minor"]),
  file: Schema.String,
  line: Schema.optional(Schema.NullOr(Schema.Number)),
  summary: Schema.String,
  // The command or steps that show the problem, or "unproven (read only)".
  repro: Schema.optional(Schema.NullOr(Schema.String)),
});
// A problem outside the task. `clearFix`: the right fix is clear on its merits (made without asking);
// otherwise `options` lay out the trade-off for the owner.
const Scope = Schema.Struct({
  summary: Schema.String,
  file: Schema.optional(Schema.NullOr(Schema.String)),
  why: Schema.String,
  clearFix: Schema.optional(Schema.Boolean),
  // The cause is the machine, an account or a service, and it kept the agent from checking something.
  setup: Schema.optional(Schema.Boolean),
  options: Schema.optional(Schema.Array(Option_)),
});
const ReviewOut = Schema.Struct({
  verdict: Schema.Literals(["clean", "changes"]),
  findings: Schema.Array(Finding),
  outOfScope: Schema.optional(Schema.Array(Scope)),
  worktree: Schema.optional(Schema.NullOr(Schema.String)),
});
const PlanCheckOut = Schema.Struct({
  verdict: Schema.Literals(["ok", "revise"]),
  findings: Schema.Array(
    Schema.Struct({ severity: Schema.Literals(["blocking", "major", "minor"]), section: Schema.String, problem: Schema.String, suggestion: Schema.String }),
  ),
});
const TestOut = Schema.Struct({
  status: Schema.Literals(["PASSED", "PARTIAL", "FAILED", "BLOCKED"]),
  reportPath: Schema.String,
  failures: Schema.Array(Schema.String),
  notTested: Schema.Array(Schema.String),
  question: Schema.optional(Schema.NullOr(LaterQuestion)),
  outOfScope: Schema.optional(Schema.Array(Scope)),
  worktree: Schema.optional(Schema.NullOr(Schema.String)),
});
const PolishOut = Schema.Struct({
  reportPath: Schema.String,
  findings: Schema.Array(Schema.Struct({ screen: Schema.String, problem: Schema.String, fix: Schema.String, clear: Schema.Boolean })),
  worktree: Schema.optional(Schema.NullOr(Schema.String)),
});
const VerifyOut = Schema.Struct({
  status: Schema.Literals(["passed", "bugs", "not-onboarded", "failed"]),
  summary: Schema.String,
  bugs: Schema.Array(Schema.String),
  worktree: Schema.optional(Schema.NullOr(Schema.String)),
});
const Risk = Schema.Struct({
  score: Schema.Number,
  level: Schema.Literals(["Low", "Medium", "High", "Critical"]),
  verdict: Schema.Literals(["Safe to ship", "Ship with mitigations", "Block"]),
  summary: Schema.String,
  concerns: Schema.Array(Schema.String),
});
const RiskOut = Schema.Struct({ descriptionPath: Schema.String, risk: Risk, worktree: Schema.optional(Schema.NullOr(Schema.String)) });
const SaveOut = Schema.Struct({ saved: Schema.Number, file: Schema.String });
const Summary = Schema.Struct({ summary: Schema.String });
const CodeRabbitOut = Schema.Struct({ summary: Schema.String, blockers: Schema.Number, worktree: Schema.optional(Schema.NullOr(Schema.String)) });
const LearnOut = Schema.Struct({ summary: Schema.String, suggestedChecks: Schema.Array(Schema.String) });
const UsageOut = Schema.Struct({ line: Schema.String, file: Schema.String, activeMinutes: Schema.Number, agentSteps: Schema.Number });
const ReflectGateOut = Schema.Struct({ run: Schema.Boolean, reason: Schema.String });
const ReflectOut = Schema.Struct({ proposalsCount: Schema.Number, reportPath: Schema.String, inboxUrl: Schema.NullOr(Schema.String), summary: Schema.String });
// The second opinion on a merge the harness has doubts about, taken at night.
const MergeCheckOut = Schema.Struct({
  verdict: Schema.Literals(["merge", "hold"]),
  summary: Schema.String,
  findings: Schema.Array(Schema.Struct({ file: Schema.String, problem: Schema.String, fix: Schema.String })),
  worktree: Schema.optional(Schema.String),
});
const PrOut = Schema.Struct({ url: Schema.String, trackedSecrets: Schema.Array(Schema.String), worktree: Schema.optional(Schema.NullOr(Schema.String)) });
const DeployOut = Schema.Struct({ status: Schema.Literals(["live", "failed"]), url: Schema.String, summary: Schema.String });
const PrComment = Schema.Struct({ id: Schema.String, severity: Schema.String, file: Schema.String, line: Schema.NullOr(Schema.Number), url: Schema.String, body: Schema.String });
const ModelSpec = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String, value: Schema.Union([Schema.String, Schema.Number, Schema.Boolean]) }))),
});
const Pick = Schema.NullOr(Schema.Struct({ model: ModelSpec, from: Schema.NullOr(ModelSpec), why: Schema.String }));
const Hit = Schema.Struct({ limit: Schema.Boolean, error: Schema.String, resetAt: Schema.NullOr(Schema.String), at: Schema.String });
// Whether a question is answered without the owner and by what (null: ask them), and how many minutes it may stay open.
const OwnerMode = Schema.Struct({ by: Schema.NullOr(Schema.String), openMinutes: Schema.NullOr(Schema.Number), time: Schema.String, at: Schema.String });
const Outbox = Schema.Struct({
  thread: Schema.String,
  text: Schema.String,
  runId: Schema.optional(Schema.String),
  wait: Schema.optional(Schema.String),
  waitPrefix: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literals(["ask", "pause", "resume", "ended"])),
  queuedAt: Schema.optional(Schema.String),
});
const LimitMark = Schema.Struct({ resetAt: Schema.String, seenAt: Schema.String });

workflow(
  "harness",
  {
    version: 24,
    payload: Schema.Struct({
      project: Schema.String,
      task: Schema.String,
      harness: Schema.optional(Schema.String),
      // A model profile from ~/.t3/harness/models, for this run only.
      models: Schema.optional(Schema.String),
      baseRef: Schema.optional(Schema.String),
      // An existing thread to explore in (its id), so the run starts from a chat you already had.
      thread: Schema.optional(Schema.String),
      // Take the recommended option for every question and approve the plan unasked.
      autopilot: Schema.optional(Schema.Boolean),
      // false: stop after merge, never deploy.
      deploy: Schema.optional(Schema.Boolean),
      // false: open the PR and stop before merge and deploy.
      merge: Schema.optional(Schema.Boolean),
      // Override base-branch deterministic check commands for this run (e.g. intentional greenfield rewrites).
      checks: Schema.optional(Schema.Array(Schema.String)),
      // true: force end-of-run self-reflection even on a short run.
      reflect: Schema.optional(Schema.Boolean),
      // Build to merge one run at a time: true locks this repository, a name locks every run that gives that name.
      lock: Schema.optional(Schema.Union([Schema.Boolean, Schema.String])),
      // A thread (usually the orchestrator that started the run) to message when the run asks the owner something,
      // waits for quota, or ends, so it can wait for messages instead of polling.
      notifyThread: Schema.optional(Schema.String),
    }),
    // Stop sleep prevention and tell the notify thread how the run ended. Never fails: cleanup/notify must not hold the run open.
    onEnd: (payload, end) =>
      Effect.gen(function* () {
        yield* Effect.ignore(Effect.sync(() => stopRunCaffeinate(HARNESS_HOME, end.id)));
        if (!payload.notifyThread) return;
        yield* Effect.ignore(store.entry(`${NOTIFY_PREFIX}${end.id}`, Schema.String).delete);
        const text = `Harness run ${end.id} ended: ${end.outcome}${end.reason ? ` (${end.reason})` : ""}. Details: t3 workflow show ${end.id}`;
        const taken = decidedMessage(payload, end.id);
        // With answers to report, the watchdog sends it (within 5 minutes) and keeps trying: a thread still holding
        // a question the night answered takes no message now. Without, it is sent here, not awaited inside the
        // server's own call path; a failure is ignored.
        if (taken) {
          yield* store.entry(`${OUTBOX_PREFIX}${end.id}/ended`, Outbox).set({
            thread: payload.notifyThread,
            text: text + taken,
            runId: end.id,
            kind: "ended",
            queuedAt: new Date().toISOString(),
          });
        } else {
          notifyThread(payload.notifyThread, text).catch(() => {});
        }
      }),
    asks: {
      triage: "Which steps to run",
      setup: "Setup check",
      clarify: "Clarifying question",
      decision: "Plan decision",
      variant: "Mockup option",
      approval: "Approve plan and mockups",
      access: "Missing API keys or access",
      later: "Question during the build",
      test: "Tester's question",
      scope: "Out-of-scope finding",
      verify: "CodeRabbit Verify setup",
      merge: "Merge",
      deploy: "First deploy",
    },
  },
  Effect.fn(function* (payload, run) {
    yield* title(`Harness: ${payload.task.slice(0, 150)}`);
    // setup, cfg, stages and autopilot change once if triage routes the run to another preset.
    let setup = yield* step("setup", { returns: Setup }, Effect.sync(() => setupRun(payload, run.id)));
    // Prevent macOS Maintenance Sleep while this run executes; stopped in onEnd and reconciled by limit-watchdog.
    yield* step.try("caffeinate-start", { returns: Schema.NullOr(Schema.Number) }, Effect.sync(() => startRunCaffeinate(HARNESS_HOME, run.id)));
    // So the limit watchdog can tell the notify thread when this run pauses, and repair a pause a limit caused.
    if (payload.notifyThread) yield* step("notify-register", { returns: Schema.Void }, store.entry(`${NOTIFY_PREFIX}${run.id}`, Schema.String).set(payload.notifyThread));
    let cfg = JSON.parse(setup.config);
    const settings = JSON.parse(setup.settings);
    let stages = { ...cfg.stages };
    // Autopilot: for runs while the owner is away. Set on the run, or as "autopilot": true in the harness file.
    let autopilot = payload.autopilot ?? cfg.autopilot ?? false;
    const decidedForYou = []; // questions the harness answered for the owner (owner-away.mjs `decision`)
    const notRun = []; // steps that failed or timed out and were skipped instead of pausing the run
    const worktrees = []; // read-only worktrees to remove at the end

    const project = setup.project;
    const base = {
      task: payload.task, project, artifacts: setup.artifacts, memory: setup.memory, shared_memory: setup.sharedMemory,
      date: setup.date, baseRef: setup.baseRef, name: setup.name, subdomain_root: SUBDOMAIN_ROOT,
      services_note: setup.servicesNote,
    };
    const brief = (name, vars = {}) => render(`${setup.prompts.common}\n\n${setup.prompts[name]}`, { ...base, ...vars });
    const roleOf = (r) => cfg.roles[r] ?? (ROLE_FALLBACK[r] ? roleOf(ROLE_FALLBACK[r]) : undefined);
    const modeOf = (r) => cfg.runtimeModes?.[r] ?? (ROLE_FALLBACK[r] ? modeOf(ROLE_FALLBACK[r]) : "auto");
    // A new thread for a role. Its model is chosen when the step starts (routed), so a model out of quota is skipped.
    const newThread = (r) => ({ project, role: r, runtimeMode: modeOf(r) });
    const instanceOf = new Map(); // threadId -> provider instance, so a continued thread queues in its account's pool
    const roleOfThread = new Map(); // threadId -> harness role, so a continued thread can move to a stand-in
    const modelOfThread = new Map(); // threadId -> the model spec the thread runs on now
    const builtWith = new Set(); // models that built or fixed the code: checkers use them only as a last resort
    const plannedWith = new Set(); // models that wrote the plan: plan checkers use them only as a last resort
    let lastBuilt = null; // the model of the last build or fix turn that finished: checkers never use it
    let lastPlanned = null; // the model of the last plan turn that finished: plan checkers never use it
    const modelSwaps = []; // which steps ran on a stand-in and why, in the run's result
    const keepModel = new Set(); // threads the owner gave the run: they keep their model until a limit forces a move
    const strictIndependentThread = new Set(); // threads (e.g. night-time mergecheck) that always exclude builder models
    const note = (res, inst) => {
      const id = res?.thread?.threadId;
      if (id && inst) instanceOf.set(id, inst);
      if (res?.value?.worktree) worktrees.push(res.value.worktree);
      return res;
    };
    // Every agent waits for a place in its provider account's pool (DEFAULT_POOLS).
    const instOf = (opts) => opts.model?.instanceId ?? instanceOf.get(opts.thread?.threadId);
    const pooled = (inst, eff) => (inst ? within(`account:${inst}`, { limit: cfg.pools?.[inst] ?? DEFAULT_POOL_LIMIT }, eff) : eff);
    const sameSpec = (a, b) => a.instanceId === b.instanceId && a.model === b.model;
    const excludeFor = (role, strictIndependent = false) => {
      if (cfg.allowSameModelCheck && !strictIndependent) return [];
      const last = CHECKS_PLAN.includes(role) ? lastPlanned : CHECKS_BUILD.includes(role) ? lastBuilt : null;
      return last ? [last] : [];
    };
    // The other reviewer's model on the high-risk plans that get two: the one picked for it this round, else its
    // profile's, so one model doesn't review twice.
    const reviewerOn = new Map(); // review or review2 -> the model picked for it in this round
    let effectivePlanRisk = null;
    const otherReviewer = (role) => {
      const other = { review: "review2", review2: "review" }[role];
      const model = other && (effectivePlanRisk ?? plan.value.risk) === "high" ? reviewerOn.get(other) ?? roleOf(other)?.model : null;
      return model && model !== roleOf(role)?.model ? [model] : [];
    };
    const avoidFor = (role, strictIndependent = false) => {
      if (cfg.allowSameModelCheck && !strictIndependent) return CHECKS_BUILD.includes(role) ? otherReviewer(role) : [];
      return CHECKS_PLAN.includes(role) ? [...plannedWith] : CHECKS_BUILD.includes(role) ? [...builtWith, ...otherReviewer(role)] : [];
    };
    // Records the model of a build or plan turn; a finished one is the model its checkers never use.
    const credit = (role, spec, finished) => {
      if (!spec) return;
      if (role === "build") { builtWith.add(spec.model); if (finished) lastBuilt = spec.model; }
      if (role === "plan") { plannedWith.add(spec.model); if (finished) lastPlanned = spec.model; }
    };
    // A message to the notify thread; a failed send never stops the run.
    const tell = (name, text) =>
      payload.notifyThread ? step.try(`tell-${name}`, { returns: Schema.String }, Effect.promise(() => notifyThread(payload.notifyThread, text))) : Effect.void;
    // The model a role should run on now: its profile model, else the first stand-in with quota (fallbacks.json).
    const readMarks = Effect.map(store.entries(LIMITS_PREFIX, LimitMark), (rows) => rows.map((r) => ({ key: r.key.slice(LIMITS_PREFIX.length), resetAt: r.value.resetAt, seenAt: r.value.seenAt })));
    const pick = (name, role, primary, skip = [], strictIndependent = false) =>
      Effect.gen(function* () {
        const remember = (p) => { if (p && ["review", "review2"].includes(role)) reviewerOn.set(role, p.model.model); return p; };
        // Remembered inside the step, because the two reviewers pick at the same time, and after it for a replay,
        // which does not run the step again.
        return remember(yield* step(name, { returns: Pick }, Effect.gen(function* () {
          const marks = yield* readMarks;
          return remember(pickModel({ primary, role, fallbacks: readFallbacks(HARNESS_HOME), exclude: excludeFor(role, strictIndependent), avoid: avoidFor(role, strictIndependent), skip, t3Home: T3_HOME, marks }));
        })));
      });
    // A model for a fresh step. With every allowed model out of quota it sleeps until the first reset and picks again
    // (up to MAX_WAITS times). Null when nothing is allowed: every model it may use built or planned what it checks.
    const chooseModel = (name, role, primary, strictIndependent = false) =>
      Effect.gen(function* () {
        for (let i = 1; i <= MAX_WAITS; i++) {
          const key = i === 1 ? name : `${name}~wait${i}`;
          const p = yield* pick(`pick-${key}`, role, primary, [], strictIndependent);
          if (p) return p;
          const reset = yield* step(`reset-${key}`, { returns: Schema.Struct({ until: Schema.NullOr(Schema.String), at: Schema.String }) }, Effect.gen(function* () {
            const marks = yield* readMarks;
            return { until: earliestReset({ primary, role, fallbacks: readFallbacks(HARNESS_HOME), exclude: excludeFor(role, strictIndependent), t3Home: T3_HOME, marks }), at: new Date().toISOString() };
          }));
          if (!reset.until) return null;
          const minutes = Math.max(1, Math.ceil((Date.parse(reset.until) - Date.parse(reset.at)) / 60_000) + 2);
          yield* tell(`wait-${key}`, `Harness run ${run.id}: every model step ${name} may use is out of quota; it waits ${minutes} minutes, until ${reset.until}.`);
          yield* sleep(`wait-${key}`, `${minutes} minutes`);
        }
        return null;
      });
    // Step names must be unique in a run, but one step can move models twice under the same key (once before it
    // starts, again on a usage limit). The first use keeps the plain name; later uses get #2, #3. Deterministic on replay because it counts in step order.
    const usedNames = new Map();
    const uniqueName = (n) => {
      const c = (usedNames.get(n) ?? 0) + 1;
      usedNames.set(n, c);
      return c === 1 ? n : `${n}#${c}`;
    };
    // Listed in the run's result, not messaged: the harness handled it and nobody has to act. `started` is false for a
    // step that has not begun, so the line doesn't read as if its work was thrown away or done twice.
    const swapped = (key, from, to, why, started = true) => {
      const what = started ? `moved from ${modelLabel(from)} to ${modelLabel(to)}, keeping its work` : `runs on ${modelLabel(to)} instead of ${modelLabel(from)}`;
      modelSwaps.push(`${key}: ${what}${why ? ` (${why})` : ""}`);
    };
    const moveThread = (key, threadId, to) =>
      Effect.gen(function* () {
        yield* step(uniqueName(`move-${key}`), { returns: Schema.Void }, Effect.promise(() => configureThread(threadId, to)));
        modelOfThread.set(threadId, to);
        instanceOf.set(threadId, to.instanceId);
      });
    const carryOn = (opts, text) => ({ brief: `${text}\n\n${opts.brief}`, ...(opts.returns ? { returns: opts.returns } : {}), ...(opts.timeout ? { timeout: opts.timeout } : {}) });
    // One agent step that survives usage limits. Before it starts, a fresh thread gets the role's model or a stand-in,
    // and a continued thread moves to whichever of those has quota (back to the profile's model once it resets).
    // When the step fails on a usage limit, the limit is recorded for every run, the same thread moves to the next
    // stand-in (keeping its worktree and work) and carries on; with no stand-in left it sleeps until the reset.
    // Returns { r, o }: the last agent.try result and the options it ran with.
    const routed = (name, opts) =>
      Effect.gen(function* () {
        const { role: freshRole, strictIndependent: optStrict, ...rest } = opts;
        const continued = opts.thread?.threadId;
        const role = freshRole ?? (continued ? roleOfThread.get(continued) : undefined);
        const strictIndependent = Boolean(optStrict || (continued && strictIndependentThread.has(continued)));
        let o = rest;
        if (freshRole) {
          const primary = roleOf(freshRole);
          const p = primary ? yield* chooseModel(name, freshRole, primary, strictIndependent) : null;
          o = { ...rest, model: p ? p.model : primary };
          if (p?.from) swapped(name, p.from, p.model, p.why, false);
          if (primary && !p) modelSwaps.push(`${name}: no other model may check this (or none had quota), so it ran on ${modelLabel(primary)}`);
        } else if (role && continued && roleOf(role) && modelOfThread.get(continued) && !keepModel.has(continued)) {
          const current = modelOfThread.get(continued);
          const p = yield* pick(`pick-${name}`, role, roleOf(role), [], strictIndependent);
          if (p && !sameSpec(p.model, current)) {
            yield* moveThread(name, continued, p.model);
            swapped(name, current, p.model, p.from ? p.why : "its limit has reset");
          }
        }
        let triedOther = false;
        for (let attempt = 1; ; attempt++) {
          const stepName = attempt === 1 ? name : `${name}~${attempt}`;
          const inst = instOf(o);
          const r = yield* pooled(inst, agent.try(stepName, o));
          note(r, inst);
          const tid = r.thread?.threadId;
          if (tid && role) roleOfThread.set(tid, role);
          if (tid && strictIndependent) strictIndependentThread.add(tid);
          if (tid && o.model) modelOfThread.set(tid, o.model);
          const now = (tid && modelOfThread.get(tid)) ?? o.model;
          // A turn that failed may still have written code or plan, so its model counts as a builder or planner too.
          if (role) credit(role, now, r.outcome === "done");
          if (r.outcome === "done") return { r, o };
          if (!tid || !now || !role || attempt >= MAX_ATTEMPTS) return { r, o };
          // A limit is a limit when the thread's error says so, and also when the model's account is out or nearly
          // out: some providers stall until the step's timeout instead of reporting their quota.
          const hit = yield* step(`limit-${stepName}`, { returns: Hit }, Effect.gen(function* () {
            const at = new Date().toISOString();
            const t = yield* Effect.promise(() => threadLimit(tid));
            const marks = yield* readMarks;
            const out = knownOut({ t3Home: T3_HOME, instanceId: now.instanceId, model: now.model, marks });
            if (!t.limit && !out) return { limit: false, error: t.error || r.reason, resetAt: null, at };
            const h = hitDetails({ t3Home: T3_HOME, instanceId: now.instanceId, model: now.model });
            const resetAt = out ?? h.resetAt;
            yield* store.entry(`${LIMITS_PREFIX}${now.instanceId}/${h.bucket}`, LimitMark).set({ resetAt, seenAt: at });
            return { limit: true, error: t.error || r.reason, resetAt, at };
          }));
          if (!hit.limit) {
            // Another failure (a crash, a timeout with quota left): one more try on a different model before giving up.
            if (triedOther) return { r, o };
            triedOther = true;
            const p = yield* pick(`pick-${stepName}-other`, role, roleOf(role) ?? now, [now], strictIndependent);
            if (!p) return { r, o };
            yield* moveThread(stepName, tid, p.model);
            swapped(stepName, now, p.model, `its turn failed: ${String(hit.error).slice(0, 160)}`);
            o = { thread: r.thread, ...carryOn(opts, `The model that was working on this step (${modelLabel(now)}) stopped early (${String(hit.error).slice(0, 200)}), so you (${modelLabel(p.model)}) take over this thread. Continue the task from where it stopped; don't redo finished work.`) };
            continue;
          }
          const p = yield* pick(`pick-${stepName}-next`, role, roleOf(role) ?? now, [now], strictIndependent);
          if (p) {
            yield* moveThread(stepName, tid, p.model);
            swapped(stepName, now, p.model, `${now.model} hit its usage limit, which resets ${hit.resetAt}`);
            o = { thread: r.thread, ...carryOn(opts, `The model that was working on this step (${modelLabel(now)}) hit its usage limit, so you (${modelLabel(p.model)}) take over this thread. Continue the task from where it stopped; don't redo finished work.`) };
          } else {
            // Every model this role may use is out: wait for the reset, then carry on in the same thread.
            const minutes = Math.max(1, Math.ceil((Date.parse(hit.resetAt) - Date.parse(hit.at)) / 60_000) + 2);
            yield* tell(`wait-${stepName}`, `Harness run ${run.id}: every model step ${name} may use is out of quota; it waits ${minutes} minutes, until ${hit.resetAt}.`);
            yield* sleep(`wait-${stepName}`, `${minutes} minutes`);
            // The first model back may not be this thread's: move to whichever has quota now.
            const back = yield* pick(`pick-${stepName}-after`, role, roleOf(role) ?? now, [], strictIndependent);
            if (back && !sameSpec(back.model, now)) {
              yield* moveThread(`${stepName}-after`, tid, back.model);
              swapped(`${stepName}-after`, now, back.model, "first model with quota after the wait");
            }
            o = { thread: r.thread, ...carryOn(opts, "The usage limit that stopped this step has reset. Continue this task from where it stopped; don't redo finished work.") };
          }
        }
      });
    // Before a thread's last-resort turn: if its model is out or nearly out, move it to one with quota, or wait for
    // the first reset. A run must never pause on a usage limit.
    const settle = (name, tid, role) =>
      Effect.gen(function* () {
        for (let i = 1; i <= MAX_WAITS; i++) {
          const key = i === 1 ? name : `${name}~${i}`;
          const now = modelOfThread.get(tid);
          if (!now || !role) return;
          const state = yield* step(`ready-${key}`, { returns: Schema.Struct({ out: Schema.NullOr(Schema.String), at: Schema.String }) }, Effect.gen(function* () {
            const marks = yield* readMarks;
            return { out: knownOut({ t3Home: T3_HOME, instanceId: now.instanceId, model: now.model, marks }), at: new Date().toISOString() };
          }));
          if (!state.out) return;
          const p = yield* pick(`pick-${key}-ready`, role, roleOf(role) ?? now, [now]);
          if (p) {
            yield* moveThread(`${key}-ready`, tid, p.model);
            swapped(`${key}-ready`, now, p.model, `${now.model} is out of quota until ${state.out}`);
            return;
          }
          const minutes = Math.max(1, Math.ceil((Date.parse(state.out) - Date.parse(state.at)) / 60_000) + 2);
          yield* tell(`wait-${key}-ready`, `Harness run ${run.id}: every model step ${name} may use is out of quota; it waits ${minutes} minutes, until ${state.out}.`);
          yield* sleep(`wait-${key}-ready`, `${minutes} minutes`);
        }
      });
    // A required step: when it still fails (not a limit, or nothing left to try), one more turn in the same thread
    // runs as agent() on a model with quota, so only a real failure pauses the run for the owner.
    const must = (name, opts) =>
      Effect.gen(function* () {
        const { r, o } = yield* routed(name, opts);
        if (r.outcome === "done") return r;
        const role = opts.role ?? roleOfThread.get(opts.thread?.threadId);
        if (r.thread?.threadId) yield* settle(`${name}!`, r.thread.threadId, role);
        const last = r.thread
          ? { thread: r.thread, ...carryOn(opts, `Your last turn on this step ended early (${r.reason}). Continue the task from where you stopped and return the result.`) }
          : o;
        const inst = instOf(last);
        const again = note(yield* pooled(inst, agent(`${name}!`, last)), inst);
        const tid = again.thread?.threadId;
        if (tid && role) roleOfThread.set(tid, role);
        if (tid && last.model && !modelOfThread.get(tid)) modelOfThread.set(tid, last.model);
        if (role) credit(role, tid && modelOfThread.get(tid), true);
        return again;
      });
    // An optional step: a failure that no stand-in could save is recorded as "not run" and the run carries on.
    const maybe = (name, opts) =>
      Effect.map(routed(name, opts), ({ r }) => {
        if (r.outcome === "failed") { notRun.push(`${name}: ${r.reason}`); return null; }
        return r;
      });

    // Who answers the question about to be asked. Read (journaled) before each one, because away mode and the night
    // can start while a run is going.
    const ownerMode = (name) => step(`away-${name}`, { returns: OwnerMode }, Effect.map(AWAY.get, (v) => {
      const now = new Date();
      const night = quietAt(readQuietHours(HARNESS_HOME), now);
      // The night comes first: it may decide what autopilot and away mode pass over (a first deploy, a merge).
      const by = night.quiet ? "night hours" : autopilot ? "autopilot" : Option.isSome(v) && v.value === true ? "away mode" : null;
      return { by, openMinutes: night.openMinutes, time: night.time, at: now.toISOString() };
    }));
    // Lists an answer the harness took, and rewrites the run folder's list, so a run that stops early has one too.
    const decided = (d) =>
      Effect.gen(function* () {
        decidedForYou.push(decision(d));
        yield* step.try(`decided-${decidedForYou.length}`, { returns: Schema.Void }, Effect.sync(() => writeFileSync(join(setup.artifacts, DECIDED_FILE), decisionsList(decidedForYou))));
      });
    // Messages the notify thread that a question is open. If the thread cannot accept it now, queue in the outbox
    // with wait/waitPrefix metadata so limit-watchdog drops it automatically once the question is resolved.
    const tellAsk = (name, text, meta = {}) => {
      if (!payload.notifyThread) return Effect.void;
      const fullText = `Harness run ${run.id} is waiting for the owner: ${text}\nIt is the owner's to answer (T3 Needs you, or the Harness Console); don't answer it yourself unless the owner told you to.`;
      return step.try(`tell-ask-${name}`, { returns: Schema.String }, Effect.gen(function* () {
        const sent = yield* Effect.promise(() => notifyThread(payload.notifyThread, fullText).catch(() => "failed"));
        if (sent !== "sent") {
          yield* store.entry(`${OUTBOX_PREFIX}${run.id}/ask/${name}`, Outbox).set({
            thread: payload.notifyThread,
            text: fullText,
            runId: run.id,
            ...(meta.wait ? { wait: meta.wait } : {}),
            ...(meta.waitPrefix ? { waitPrefix: meta.waitPrefix } : {}),
            kind: "ask",
            queuedAt: new Date().toISOString(),
          });
        }
        return sent;
      }));
    };
    // The questions of one round in a single message, with their options, so the owner can be asked all at once.
    // Returns true when it was sent; the cards then open one after another without a message each.
    const tellRound = (name, questions, header = "") =>
      Effect.gen(function* () {
        if (questions.length < 2 || (yield* ownerMode(`round-${name}`)).by) return false;
        const listed = questions.map((q, i) => `${i + 1}. ${q.question}\n${q.options.map((o) => `   - ${o.label}${o.recommended ? " (recommended)" : ""}: ${String(o.description).slice(0, 200)}`).join("\n")}`);
        yield* tellAsk(name, `${header ? `${header}\n\n` : ""}${questions.length} questions, listed here once. Their cards open one after another, in this order.\n${listed.join("\n")}`, { waitPrefix: name });
        return true;
      });
    // Every question goes through here. Returns { by, time } when the harness must answer it, or { answer }, an Option
    // that is None when someone closed the card unanswered. An open card gives up when the night starts, and the loop
    // then sees the night. A Mac that slept through the night gives up in the morning instead, and asks again.
    // `about` is added to the message for the notify thread.
    const askOwner = (name, card, { told = false, about = "", extraLinks = [] } = {}) =>
      Effect.gen(function* () {
        for (let i = 1; ; i++) {
          const key = i === 1 ? name : `${name}~${i}`;
          const mode = yield* ownerMode(key);
          if (mode.by) return { by: mode.by, time: mode.time };
          const minutes = mode.openMinutes;
          if (!told || i > 1) yield* tellAsk(key, `"${card.title}"${about}.${minutes ? " Unanswered when the night hours start, it takes its recommended option." : ""}`, { wait: key });
          const answer = yield* ask(key, { ...card, links: [...extraLinks, ...CONSOLE_LINK], ...(minutes ? { timeout: `${minutes} minutes` } : {}) });
          if (Option.isSome(answer) || !minutes) return { answer };
          const after = yield* ownerMode(`${key}-closed`);
          if (after.by) return { by: after.by, time: after.time };
          if (Date.parse(after.at) - Date.parse(mode.at) < minutes * 60_000) return { answer };
        }
      });
    // One question card. Multi-select questions get a "Several" choice whose text names the options that apply
    // (the Harness Console sends real multi-select answers in that same shape). Returns "question\n  Owner: answer".
    const askOne = (name, kind, q, told = false) =>
      Effect.gen(function* () {
        const choices = q.options.map((o) => ({ value: o.label, description: `${o.recommended ? "Recommended. " : ""}${o.description}` }));
        if (q.multiSelect) choices.push({ value: "Several", description: "More than one applies: name them", requireReason: true });
        choices.push({ value: "Other", description: "Give your own answer", requireReason: true });
        const normOptions = q.options.map((o) => {
          const link = resolveArtifactLink(setup.artifacts, o.link);
          const { link: _drop, ...rest } = o;
          return link ? { ...rest, link } : rest;
        });
        const visual = resolveArtifactLink(setup.artifacts, q.visual);
        const { by, time, answer } = yield* askOwner(name, {
          kind,
          title: q.question.slice(0, 200),
          data: { why: q.why, area: q.area ?? null, multiSelect: !!q.multiSelect, options: normOptions, ...(visual ? { visual } : {}), ...(q.extra ?? {}) },
          choices,
        }, { told });
        if (by) {
          const pick = q.options.find((o) => o.recommended) ?? q.options[0];
          const picked = pick ? pick.label : "no options were given: use your best judgement and say what you assumed";
          yield* decided({ question: q.question, why: q.why, step: name, by, time, picked, options: q.options });
          return `- ${q.question}\n  Owner: ${picked} (decided by the harness: the owner was away)`;
        }
        const said = Option.isNone(answer)
          ? "no answer: use the recommended option"
          : `${answer.value.choice}${answer.value.reason ? ` (${answer.value.reason})` : ""}`;
        return `- ${q.question}\n  Owner: ${said}`;
      });
    // A choice question: { choice, text } with the owner's pick (and any note), the recommended option when the
    // owner is away, or null on no answer. `nightOnly`: away mode and autopilot return null instead of deciding.
    // `atNight` decides in place of the recommended option at night: an Effect of { choice, note }.
    const choose = (name, kind, titleText, data, options, { told = false, nightOnly = false, atNight = null } = {}) =>
      Effect.gen(function* () {
        const { by, time, answer } = yield* askOwner(name, {
          kind, title: titleText.slice(0, 200), data,
          choices: options.map(({ value, description, requireReason }) => ({ value, description, ...(requireReason ? { requireReason } : {}) })),
        }, { told });
        if (by) {
          if (nightOnly && by !== "night hours") return null;
          const own = atNight && by === "night hours" ? yield* atNight : null;
          const picked = own?.choice ?? (options.find((o) => o.recommended) ?? options[0]).value;
          const why = Array.isArray(data.why) ? data.why.join("; ") : data.why;
          yield* decided({ question: titleText, why, step: name, by, time, picked, note: own?.note, options: options.map((o) => ({ label: o.value, description: o.description })) });
          return { choice: picked, text: "", auto: true };
        }
        return Option.isNone(answer) ? null : { choice: answer.value.choice, text: answer.value.reason ?? "", auto: false };
      });
    // 0. Triage: a cheap model sorts the task into a type and picks the preset (and stages to drop) it needs.
    // One card shows the pick; autopilot and away mode accept it. Skipped when the run or project names a harness.
    let triageTaskType = null;
    if (!setup.chosen && stages.triage !== false) {
      const t = yield* maybe("triage", {
        ...newThread("triage"),
        brief: brief("triage", {
          task_types: TASK_TYPES.join(", "),
          presets: setup.presets.map((p) => `- ${p.name}: ${p.description}`).join("\n"),
          stage_names: Object.keys(stages).join(", "),
          notes: setup.notes || "(no notes for this project yet)",
        }),
        returns: TriageOut,
        timeout: "5 minutes",
      });
      if (t) {
        triageTaskType = t.value.taskType;
        const known = setup.presets.map((p) => p.name);
        const picked = known.includes(t.value.preset) ? t.value.preset : setup.harness;
        const routeTo = (name) => (name === setup.harness ? Effect.succeed(setup) : step(`setup-${name}`, { returns: Setup }, Effect.sync(() => setupRun(payload, run.id, name))));
        let routed = yield* routeTo(picked);
        let skip = t.value.skip.filter((s) => s in JSON.parse(routed.config).stages && !PROTECTED_STAGES.includes(s));
        const steps = stepsOf(JSON.parse(routed.config), skip);
        if (t.value.confident === false) {
          const said = yield* choose("triage-pick", "triage", `Running ${picked}: ${steps}. Change?`, { taskType: t.value.taskType, why: t.value.why, preset: picked, skip }, [
            { value: `Run ${picked}`, description: `Recommended. ${t.value.taskType}: ${t.value.why}`, recommended: true },
            ...setup.presets.filter((p) => p.name !== picked).map((p) => ({ value: p.name, description: p.description })),
            { value: "Stop", description: "End this run" },
          ]);
          if (said?.choice === "Stop") return yield* stop("stopped at triage");
          if (said && known.includes(said.choice)) { routed = yield* routeTo(said.choice); skip = []; }
          // Back to the first preset after triage wrote another's config.json: write it again, so the Console's record matches.
          if (routed === setup && picked !== setup.harness) routed = yield* step("setup-restore", { returns: Setup }, Effect.sync(() => setupRun(payload, run.id, setup.harness)));
        } else {
          yield* tell("triage-auto", `Harness run ${run.id} auto-selected preset \`${picked}\` (${t.value.taskType}: ${t.value.why}). Steps: ${steps}.`);
        }
        setup = routed;
        cfg = JSON.parse(setup.config);
        for (const s of skip) cfg.stages[s] = false;
        stages = { ...cfg.stages };
        autopilot = payload.autopilot ?? cfg.autopilot ?? false;
      }
    }
    yield* tags([`harness:${setup.harness}`, `models:${cfg.models}`, ...(autopilot ? ["autopilot"] : [])]);
    let laterAsked = 0;
    const laterCap = cfg.limits.laterQuestions ?? DEFAULT_LATER_QUESTIONS;

    // 0b. Preflight: problems that would otherwise surface hours into the run.
    const pre = yield* step("preflight", { returns: Preflight }, Effect.promise(() => preflight(project, { ...cfg, baseRef: payload.baseRef }, { memory: setup.memory, checks: setup.checks })));
    if (pre.stopNow.length) return yield* stop(`preflight: ${pre.stopNow.join("; ")}`);
    const readiness = pre.warnings ?? [];
    for (const [i, m] of pre.missing.entries()) {
      const said = yield* choose(`preflight-${i + 1}`, "setup", `Before starting: ${m.what}. Continue without it?`, { turnsOff: m.stages }, [
        { value: "Continue without it", description: `Recommended. These steps are skipped: ${m.stages.join(", ")}`, recommended: true },
        { value: "Stop", description: "Fix it, then start the run again" },
      ]);
      if (!said || said.choice === "Stop") return yield* stop(`preflight: ${m.what}`);
      for (const s of m.stages) stages[s] = false;
      notRun.push(`${m.stages.join(", ")}: ${m.what}`);
    }

    // 1. Explore (read-only by brief).
    // A thread the owner gave the run keeps its own model; it moves only if that model hits a usage limit.
    if (payload.thread) {
      const given = yield* step("seed-thread", { returns: Schema.NullOr(ModelSpec) }, Effect.sync(() => threadModel(T3_HOME, payload.thread)));
      if (given) {
        roleOfThread.set(payload.thread, "explore");
        modelOfThread.set(payload.thread, given);
        instanceOf.set(payload.thread, given.instanceId);
        keepModel.add(payload.thread);
      }
    }
    const explore = payload.thread
      ? yield* must("explore", { thread: { threadId: payload.thread, environmentId: null }, brief: brief("explore"), timeout: "1 hour" })
      : yield* must("explore", { ...newThread("explore"), brief: brief("explore"), timeout: "1 hour" });

    // 1b. Clarifying questions on the explore thread, answered before anything is planned.
    let clarifications = "";
    if (stages.clarify) {
      const clarify = yield* must("clarify", { thread: explore.thread, brief: brief("clarify"), returns: ClarifyOut, timeout: "1 hour" });
      const answers = [];
      const questions = clarify.value.questions;
      const understanding = clarify.value.understanding?.trim() ?? "";
      const told = yield* tellRound("clarify", questions, understanding ? `Understanding: ${understanding}` : "");
      for (const [i, q] of questions.entries()) {
        const cardQ = i === 0 && understanding ? { ...q, why: `Understanding: ${understanding}\n\n${q.why}` } : q;
        answers.push(yield* askOne(`clarify-${i + 1}`, "clarify", cardQ, told));
      }
      const assumed = clarify.value.assumptions.map((a) => `- ${a}`).join("\n");
      clarifications =
        (understanding ? `Understanding playback:\n${understanding}\n\n` : "") +
        (answers.length ? `The owner answered these clarifying questions; follow the answers:\n${answers.join("\n")}\n` : "") +
        (assumed ? `\nAssumptions taken without asking (the owner may override them at approval):\n${assumed}\n` : "");
    }

    // 2. Plan, with decision cards, a cross-model check, optional mockups and an approval gate.
    let version = 1;
    let notes = "";
    let plan = yield* must("plan-v1", { ...newThread("plan"), brief: brief("plan", { version, explore: explore.value, clarifications }), returns: PlanOut, timeout: "3 hours" });
    const planThread = plan.thread;
    // A second model checks the plan after the owner's decisions; the planner judges each comment on its merits.
    // A low-risk plan skips the check. limits.planCheckers 2 adds a checker from a third vendor (planReview2).
    const checkPlan = (v, ownerNotes) =>
      Effect.gen(function* () {
        if (!stages.planCheck || plan.value.risk === "low") return;
        const checker = (name, role, suffix) =>
          must(name, {
            ...newThread(role),
            brief: brief("plancheck", { version: v, plan_path: plan.value.planPath, clarifications, notes: ownerNotes, checker: suffix }),
            returns: PlanCheckOut,
            timeout: "1 hour",
          });
        const two = (cfg.limits.planCheckers ?? 1) >= 2 && roleOf("planReview2")?.instanceId !== roleOf("planReview")?.instanceId;
        const checks = two
          ? yield* Effect.all([checker(`plancheck-v${v}`, "planReview", ""), checker(`plancheck-v${v}-b`, "planReview2", "-b")], { concurrency: 2 })
          : [yield* checker(`plancheck-v${v}`, "planReview", "")];
        const findings = checks.flatMap((c) => c.value.findings);
        if (findings.length === 0) return;
        plan = yield* must(`plan-v${v}-checked`, {
          thread: planThread,
          brief:
            `Reviewers from other models checked your plan and wrote these comments:\n${JSON.stringify(findings, null, 2)}\n\n` +
            "Judge each comment on its merits, from first principles: not by deferring to the reviewer, and not by defending your plan. " +
            "Read the code, run a probe, or research (Context7, Exa, DeepWiki) where that settles it. " +
            `Where a comment is right, fix ${plan.value.planPath}. Then add a section "Plan check" to the plan with one line per comment: ` +
            "accepted or rejected, and the evidence. Return the same fields.",
          returns: PlanOut,
          timeout: "2 hours",
        });
      });
    let design = undefined;
    let designThread = undefined;
    let variantPicks = "";
    let buildNotes = "";

    // Every decision answer so far, so the plan checker can compare the plan against what the owner chose.
    const decisionLog = [];
    // Owner decisions: one card per question, then the planner folds the answers in (at most 3 rounds).
    // With the decisions stage off, the recommended option is taken and listed in the run's summary.
    // `tag` keeps step names unique: decisions are taken before the plan check and again after it.
    const decide = (tag) => Effect.gen(function* () {
      for (let round = 1; round <= 3 && plan.value.decisions.length > 0; round++) {
        const answers = [];
        const told = stages.decisions ? yield* tellRound(`decide-v${version}-${tag}-r${round}`, plan.value.decisions) : false;
        for (const [i, d] of plan.value.decisions.entries()) {
          if (stages.decisions) answers.push(yield* askOne(`decide-v${version}-${tag}-r${round}-${i + 1}`, "decision", { ...d, multiSelect: false }, told));
          else {
            const pick = d.options.find((o) => o.recommended) ?? d.options[0];
            yield* decided({ question: d.question, why: d.why, step: `plan v${version}`, by: "decision cards are off", picked: pick?.label ?? "the planner's own judgement (no options were given)", options: d.options });
            answers.push(`- ${d.question}\n  Owner: ${pick?.label ?? "use your judgement"} (recommended option, taken without asking)`);
          }
        }
        decisionLog.push(...answers);
        plan = yield* must(`plan-v${version}-decided-${tag}-${round}`, {
          thread: planThread,
          brief:
            `The owner's decisions:\n${answers.join("\n")}\n\n` +
            `Update ${plan.value.planPath} with these answers, including the "Owner decisions applied" section. ` +
            "Return the same fields. List a decision again only if an answer raised a genuinely new owner question.",
          returns: PlanOut,
          timeout: "2 hours",
        });
      }
    });

    while (true) {
      yield* decide("a");
      yield* checkPlan(version, [
        decisionLog.length && `The owner's decisions so far (check the plan follows them):\n${decisionLog.join("\n")}`,
        notes && `Owner notes on the previous version:\n${notes}`,
        variantPicks && `The owner's mockup picks:\n${variantPicks}`,
      ].filter(Boolean).join("\n\n"));
      // The plan check can raise new owner questions; a plan goes to design and approval only with none open.
      yield* decide("b");
      if (plan.value.decisions.length > 0) return yield* stop(`plan v${version} still has open decisions after 3 rounds: ${plan.value.decisions.map((d) => d.question).join("; ")}`);

      // Mockups or options, only for work with a user interface. New UI: static HTML (or Paper). Existing UI:
      // options built as real components on a throwaway worktree.
      if (stages.design && plan.value.hasUi) {
        const existing = !!plan.value.uiExists;
        const designBrief = brief("design", {
          version,
          plan_path: plan.value.planPath,
          design_mode: existing ? "existing-ui" : "new-ui",
          design_in: cfg.designIn === "paper" ? "paper" : "html",
          paper_notes: cfg.designIn === "paper" ? render(setup.paperDesign, { artifacts: setup.artifacts }) : "",
          notes: notes ? `Owner notes on the previous version, apply them:\n${notes}` : "",
        });
        design = designThread
          ? yield* must(`design-v${version}`, { thread: designThread, brief: designBrief, returns: DesignOut, timeout: "3 hours" })
          : yield* must(`design-v${version}`, {
              ...newThread("design"),
              ...(existing ? { workspace: { type: "worktree", baseRef: setup.baseRef } } : {}),
              brief: designBrief,
              returns: DesignOut,
              timeout: "3 hours",
            });
        designThread = design.thread;
      } else {
        design = undefined; // a revised plan with no UI must not carry the earlier version's mockups forward
      }

      // Mockup options: one card per section with variations; the picks go to the builder.
      let picks = "";
      if (design && design.value.choices.length > 0) {
        const said = [];
        const cards = design.value.choices.map((c) => ({
              question: `${c.title}: ${c.question}`,
              why: `${plan.value.uiExists ? "Options built as real components" : design.value.paperFileId ? "Paper frames, picked at a high level only" : "HTML mockups, picked at a high level only"}: ${design.value.indexPath}`,
              area: "design",
              multiSelect: false,
              // `link` is the mockup file, absolute, so the Console can show the options side by side.
              options: c.options.map((o) => ({
                label: o.title,
                description: `${o.description} (${o.link})`,
                recommended: o.recommended,
                link: /^https?:/.test(o.link) ? o.link : resolve(dirname(design.value.indexPath), o.link),
              })),
              extra: { mockups: design.value.indexPath },
        }));
        const told = yield* tellRound(`variant-v${version}`, cards);
        for (const [i, card] of cards.entries()) said.push(yield* askOne(`variant-v${version}-${i + 1}`, "variant", card, told));
        picks = said.join("\n");
      }
      variantPicks = picks;

      if (!stages.planApproval) break;
      // With mockups or options, or when the plan is the deliverable (build off), it opens in Plannotator (Tailscale HTTPS) for inline comments.
      const reviewOut = join(setup.artifacts, `plannotator-v${version}.json`);
      const reviewFiles = design ? [plan.value.planPath, design.value.indexPath] : [plan.value.planPath];
      const plannotatorRes = (design || stages.build === false)
        && !(yield* ownerMode(`plannotator-v${version}`)).by // nobody there to read it
        ? yield* step(`plannotator-v${version}`, { returns: PlannotatorOpenOut }, Effect.promise(() => openPlannotator(reviewFiles, reviewOut, `Plan v${version}${design ? " and mockups" : ""}`)))
        : { opened: false, url: null };
      const inPlannotator = plannotatorRes.opened;
      const approveTitle = `Approve plan v${version}${design ? " and mockups" : ""}?`;
      const approveChoices = [
        { value: "Approve", description: "Build it" },
        { value: "Approve with notes", description: "Build it, and the builder follows your notes (no new plan version)", requireReason: true },
        { value: "Revise", description: inPlannotator ? "Write your notes (comments already sent from Plannotator are added); the planner writes the next version" : "Write your notes; the planner writes the next version", requireReason: true },
        { value: "Stop", description: "End this run" },
      ];
      const extraLinks = plannotatorRes.url ? [{ label: "Open Plannotator review", url: plannotatorRes.url }] : [];
      const { by, time, answer: verdict } = yield* askOwner(`approve-v${version}`, {
        kind: "approval",
        title: approveTitle,
        data: { summary: plan.value.summary, risk: plan.value.risk ?? "medium", plan: plan.value.planPath, mockups: design ? design.value.indexPath : null, plannotator: inPlannotator, plannotatorUrl: plannotatorRes.url },
        choices: approveChoices,
      }, { about: ` (${plan.value.planPath})${plannotatorRes.url ? ` — ${plannotatorRes.url}` : ""}`, extraLinks });
      if (!by && (Option.isNone(verdict) || verdict.value.choice === "Stop")) return yield* stop("plan not approved");
      // Comments sent from Plannotator count as notes for whichever choice was made.
      const inline = inPlannotator ? yield* step(`plannotator-read-v${version}`, { returns: Schema.NullOr(Schema.Struct({ decision: Schema.String, feedback: Schema.String })) }, Effect.sync(() => readPlannotator(reviewOut))) : null;
      const said = [by ? "" : verdict.value.reason ?? "", inline?.decision === "annotated" ? inline.feedback : ""].filter(Boolean).join("\n\n");
      if (by) {
        // Comments sent before the night started still reach the builder.
        yield* decided({
          question: `${approveTitle} (${plan.value.planPath})`, why: plan.value.summary, step: `approve-v${version}`, by, time,
          picked: said ? "Approve with notes" : "Approve", options: approveChoices.map((c) => ({ label: c.value, description: c.description })),
        });
        buildNotes = said;
        break;
      }
      if (verdict.value.choice === "Approve" || verdict.value.choice === "Approve with notes") {
        buildNotes = said;
        break;
      }
      if (version >= cfg.limits.planVersions) return yield* stop(`no approval after ${version} plan versions`);
      notes = said;
      version += 1;
      plan = yield* must(`plan-v${version}`, {
        thread: planThread,
        brief: brief("plan", {
          version,
          explore: "(the explore notes are earlier in this thread)",
          notes:
            `Owner notes on version ${version - 1}, apply them and keep everything else. Start the plan with a section "Changed since v${version - 1}":\n${notes}` +
            (variantPicks ? `\n\nThe owner's picks among the mockup options:\n${variantPicks}` : ""),
        }),
        returns: PlanOut,
        timeout: "3 hours",
      });
    }

    // Design-doc runs end here: the approved plan is the deliverable.
    if (stages.build === false) {
      const usage = yield* step.try("usage", { returns: UsageOut }, Effect.promise(() => usageReport(run.id, setup.artifacts)));
      return {
        models: cfg.models, plan: plan.value.planPath, mockups: design ? design.value.indexPath : null, buildNotes, decidedForYou, notRun, modelSwaps,
        time: usage.outcome === "done" ? usage.value.line : "not reported",
        artifacts: setup.artifacts,
      };
    }

    // 2b. Post-approval, pre-build access gate: verify all required API keys, CLI logins, and binaries
    // in one upfront batch before build starts (never auto-skipped during quiet hours).
    const deployEnabledForGate = stages.deploy !== false && cfg.deploy !== false && settings.deploy !== false && stages.merge !== false && cfg.merge !== false && stages.pr !== false;
    let proceedWithoutAccess = false;
    let accessRes = yield* step("access-gate", { returns: AccessCheckOut }, Effect.sync(() => checkAccessManifest(project, plan.value.accessManifest ?? [], { deployEnabled: deployEnabledForGate })));
    for (let attempt = 1; accessRes.missingRequired.length > 0 && attempt <= 3; attempt++) {
      const list = accessRes.missingRequired.map((x) => `${x.name}${x.envVar ? ` (${x.envVar})` : ""} [${x.requiredFor}]${x.whereToGet ? ` - ${x.whereToGet}` : ""}`);
      const lockerNote = LOCKER_WEBHOOK_URL ? ` (or deposit endpoint ${LOCKER_WEBHOOK_URL})` : "";
      yield* tellAsk(`access-${attempt}`, `Missing required access before build starts:\n- ${list.join("\n- ")}\nDeposit secrets into ~/.locker/keys.txt${lockerNote} or run the listed auth/install commands.`, { wait: `access-gate-ask-${attempt}` });
      const ans = yield* ask(`access-gate-ask-${attempt}`, {
        kind: "access",
        title: `Missing ${accessRes.missingRequired.length} required key(s)/tool(s) before build`,
        data: {
          missingRequired: accessRes.missingRequired,
          missingOptional: accessRes.missingOptional,
          ...(LOCKER_WEBHOOK_URL ? { lockerWebhook: LOCKER_WEBHOOK_URL } : {}),
        },
        choices: [
          { value: "All keys/access ready", description: "Re-check now and start build once green" },
          { value: "Proceed anyway", description: "Continue build; live steps needing missing access will report unverified/blocked" },
          { value: "Stop", description: "Stop before burning build tokens" },
        ],
        links: CONSOLE_LINK,
      });
      if (Option.isNone(ans) || ans.value.choice === "Stop") return yield* stop(`access-gate: missing ${accessRes.missingRequired.map((x) => x.name).join(", ")}`);
      if (ans.value.choice === "Proceed anyway") {
        proceedWithoutAccess = true;
        notRun.push(`access-gate: proceeded without ${accessRes.missingRequired.map((x) => x.name).join(", ")}`);
        break;
      }
      accessRes = yield* step(`access-gate-recheck-${attempt}`, { returns: AccessCheckOut }, Effect.sync(() => checkAccessManifest(project, plan.value.accessManifest ?? [], { confirmedManual: true, deployEnabled: deployEnabledForGate })));
    }
    if (accessRes.missingRequired.length > 0 && !proceedWithoutAccess) {
      return yield* stop(`access-gate: still missing ${accessRes.missingRequired.map((x) => x.name).join(", ")} after 3 checks`);
    }
    if (accessRes.missingOptional.length > 0) {
      readiness.push(`Optional access missing (non-blocking): ${accessRes.missingOptional.map((x) => x.name).join(", ")}`);
    }

    const platform = plan.value.platform ?? (plan.value.hasUi ? "web" : "other");
    const planVars = {
      plan_path: plan.value.planPath,
      platform,
      design_line: design
        ? ` and the approved ${plan.value.uiExists ? "options" : "mockups"} in \`${design.value.indexPath}\`` +
          (design.value.branch ? ` (built as real components on branch \`${design.value.branch}\`: start from the picked option's code there)` : "") +
          (design.value.paperFileId ? ` (drawn in Paper, file \`${design.value.paperFileId}\`, frames listed in \`${design.value.designPlanPath}\`: read the picked frames and the owner's comments there, as the build steps say)` : "") +
          (variantPicks ? `. Where a screen has several options, build the one the owner picked:\n${variantPicks}\n` : "")
        : "",
    };

    // Build to merge, holding the run's lock when it has one ("lock" on the run or in harness.json), so runs that
    // would touch the same code take turns. Owner questions inside still hold it. (Body kept at its old indent.)
    const lockName = cfg.lock === true ? `repo:${project}` : typeof cfg.lock === "string" && cfg.lock ? `lock:${cfg.lock}` : null;
    const buildChecksNote = setup.checks.length
      ? `Deterministic checks the harness will run right after build (make sure every command passes on your branch):\n${setup.checks.map((c) => `- \`${c}\``).join("\n")}`
      : "No deterministic checks are configured for this repo.";
    const afterApproval = Effect.gen(function* () {
    yield* step.try("caffeinate-build", { returns: Schema.NullOr(Schema.Number) }, Effect.sync(() => startRunCaffeinate(HARNESS_HOME, run.id)));
    // 3. Build in its own worktree; later fix rounds continue this same thread and worktree.
    let build = yield* must("build", {
      ...newThread("build"),
      // cfg.buildNotes: a preset's standing note for the builder (setup: changes outside the repository are the task).
      brief: brief("build", { ...planVars, checks: buildChecksNote, paper_notes: design?.value?.paperFileId ? setup.paperBuild : "", build_notes: [cfg.buildNotes, buildNotes && `The owner approved the plan with these notes; follow them:\n${buildNotes}`].filter(Boolean).join("\n\n") }),
      workspace: { type: "worktree", baseRef: setup.baseRef },
      returns: BuildOut,
      timeout: "6 hours",
    });
    // The builder may ask the owner when it hits a real unknown (shared cap with other later questions).
    while (build.value.question && laterAsked < laterCap) {
      laterAsked += 1;
      const answer = yield* askOne(`later-${laterAsked}`, "later", { ...build.value.question, area: "technical", multiSelect: false });
      build = yield* must(`build-answered-${laterAsked}`, {
        thread: build.thread,
        brief: `The owner answered your question:\n${answer}\n\nContinue the build from where you stopped and return the same fields. Ask again only if you are blocked again.`,
        returns: BuildOut,
        timeout: "6 hours",
      });
    }
    if (build.value.question) return yield* stop(`the builder is blocked on a question it could not ask (later-question cap ${laterCap}): ${build.value.question.question ?? JSON.stringify(build.value.question)}`);
    const branch = build.value.branch;
    const buildThread = build.thread;
    const branchProblem = yield* step("check-branch", { returns: Schema.NullOr(Schema.String) }, Effect.sync(() => checkBranch(project, branch, setup.baseRef)));
    // A run with nothing after the build that reads the branch (setup: no review, polish, test, Verify or PR) may
    // leave it empty, when the whole change lived outside the repository.
    const branchRead = stages.pr || stages.polish || stages.verify || cfg.limits.reviewRounds > 0 || cfg.limits.testRounds > 0;
    if (branchProblem && branchRead) return yield* stop(`build: ${branchProblem}`);
    if (branchProblem) notRun.push(`commit: ${branchProblem}`);
    const fix = (name, label, findings, { push = false } = {}) =>
      Effect.gen(function* () {
        const beforeSha = branchProblem ? setup.baseRef : yield* step(`${name}-sha0`, { returns: Schema.String }, Effect.sync(() => git(project, ["rev-parse", `refs/heads/${branch}`])));
        const res = yield* must(name, {
          ...newThread("build"),
          brief: brief("fix", { label, findings }) + (push ? PUSH_FIXES : ""),
          workspace: { type: "worktree", baseRef: branch },
          returns: FixOut,
          timeout: "2 hours",
        });
        const ff = branchProblem
          ? { changed: false, sha: beforeSha }
          : yield* step(`${name}-ff`, { returns: FfOut }, Effect.sync(() => ffBranchFromWorktree(build.value.worktreePath, branch, beforeSha, res.value.worktree, push)));
        return { ...res, changed: ff.changed, sha: ff.sha };
      });
    const unchecked = []; // fixes made in the last round of a loop, which nothing checked again
    let activeChecks = [...setup.checks];
    let lastChecks = { ok: true, results: [], sha: null };
    const runChecks = (name) =>
      Effect.gen(function* () {
        if (!activeChecks.length || branchProblem) return { ok: true, results: [], sha: null };
        const res = yield* step(name, { returns: ChecksOut }, Effect.promise(async () => {
          const sha = git(project, ["rev-parse", `refs/heads/${branch}`]);
          const out = await runProjectChecks(build.value.worktreePath, activeChecks);
          const afterSha = git(project, ["rev-parse", `refs/heads/${branch}`]);
          const clean = !git(build.value.worktreePath, ["status", "--porcelain"]);
          const same = clean && afterSha === sha;
          return { ...out, ok: out.ok && same, sha: same ? sha : null };
        }));
        lastChecks = res;
        return res;
      });
    const checksSummary = () =>
      activeChecks.length === 0
        ? "No deterministic checks are configured for this repo."
        : lastChecks.sha
          ? `Deterministic checks already ran on \`${lastChecks.sha.slice(0, 7)}\`: ${lastChecks.results.map((r) => `\`${r.command}\` (exit ${r.exitCode})`).join(", ")}.`
          : "No deterministic checks have completed on the current commit yet.";
    const guardReadOnly = (name, wt) =>
      Effect.gen(function* () {
        if (!wt || branchProblem) return;
        const g = yield* step.try(`guard-${name}`, { returns: GuardOut }, Effect.sync(() => guardReadOnlyWorktree(project, wt, branch, name)));
        if (g.outcome === "done" && !g.value.clean) notRun.push(g.value.detail);
      });

    // Initial diff size (for simplify threshold and diff-growth guard). Risk stays at the planner's rating.
    const buildDiffLines = branchProblem ? 0 : yield* step("diff-lines-0", { returns: Schema.Number }, Effect.sync(() => countDiffLines(project, setup.baseRef, branch)));
    effectivePlanRisk = plan.value.risk ?? "medium";
    const computeQaMode = () =>
      effectivePlanRisk === "high" || ["new-app", "redesign"].includes(triageTaskType) || (plan.value.hasUi && plan.value.uiExists === false)
        ? "deep"
        : "fast";

    // 3b. Simplify before review and checks, so every edited line is reviewed and tested. Skip on tiny diffs.
    if (stages.simplify && buildDiffLines >= SIMPLIFY_MIN_LINES) {
      yield* maybe("simplify", { thread: buildThread, brief: brief("simplify"), returns: Summary, timeout: "1 hour" });
    }

    let reworkEvents = 0;
    // 3c. Deterministic checks (typecheck / lint / test) before spending review tokens.
    let checksRes = yield* runChecks("checks-build");
    if (!checksRes.ok) {
      reworkEvents += 1;
      yield* fix("fix-checks-build", "deterministic checks failed after build", formatCheckFailures(checksRes));
      checksRes = yield* runChecks("checks-build-2");
      if (!checksRes.ok) {
        const failing = checksRes.results.filter((r) => r.exitCode !== 0);
        const missingScriptCmds = failing.filter(isMissingScriptFailure).map((r) => r.command);
        let droppedMissing = false;
        if (missingScriptCmds.length > 0 && missingScriptCmds.length === failing.length && checksRes.sha) {
          const said = yield* choose(
            "checks-missing-script",
            "setup",
            `Drop missing base check(s) for this run? ${missingScriptCmds.join(", ")}`,
            { missingChecks: missingScriptCmds, why: "All remaining check failures are missing package scripts on this branch." },
            [
              { value: "Keep failing (do not drop)", description: "Recommended. Keep base-branch checks enforced; you can override at merge.", recommended: true },
              { value: "Drop missing check(s) for this run", description: `Remove ${missingScriptCmds.join(", ")} from active checks for this run only (for greenfield rewrites).` },
            ],
          );
          if (said?.choice === "Drop missing check(s) for this run") {
            activeChecks = activeChecks.filter((c) => !missingScriptCmds.includes(c));
            notRun.push(`checks dropped by owner: ${missingScriptCmds.join(", ")}`);
            lastChecks = { ok: true, results: checksRes.results.filter((r) => activeChecks.includes(r.command)), sha: checksRes.sha };
            droppedMissing = true;
          }
        }
        if (!droppedMissing) unchecked.push(...failing.map((r) => `check failed: ${r.command} (exit ${r.exitCode})`));
      }
    }

    // 4. Cross-vendor review, each round in a fresh worktree of the build branch. Every round's real findings
    // are fixed, the last one too; the builder's reasons for leaving a finding go to the next reviewer.
    let review = undefined;
    let previous = "";
    const scope = []; // problems outside the task, from the reviewer and the tester
    // Out-of-scope findings. A fix that is clear on its merits is made without asking and
    // listed in the summary and the PR; one with a real trade-off goes to the owner with options. The tester's
    // findings come after the test loop and are saved or asked about, never fixed in this run (that would ship
    // untested code). A report that looks like one already listed, in this call or an earlier one, is not asked again.
    // Setup problems are always the owner's: they are asked right after the review round that hit them.
    const scopeLog = [];
    const savedItems = [];
    const ignoredItems = [];
    const scopeGroups = []; // every problem listed so far, with each wording it was reported in
    const handleScope = (prefix, list, allowFix) =>
      Effect.gen(function* () {
        const { fresh: items, repeats } = addFindings(scopeGroups, list);
        for (const { report, of } of repeats) scopeLog.push(`- ${report.summary}: taken as a repeat of "${of.summary}", not handled on its own`);
        // Past the limit nothing is asked or fixed, but nothing is lost either.
        const overflow = items.splice(MAX_SCOPE_ITEMS);
        savedItems.push(...overflow);
        scopeLog.push(...overflow.map((item) => `- ${item.summary}${item.file ? ` (${item.file})` : ""}: saved for a new run (more than ${MAX_SCOPE_ITEMS} at once)`));
        const isClear = (item) => item.clearFix && allowFix && !item.setup;
        const choicesFor = (item) => {
          const later = { value: "Save for a new run", description: "Keep it in the project's follow-ups list" };
          const given = (item.options ?? []).map((o) => ({ value: o.label, description: o.description, recommended: o.recommended }));
          const offered = given.length ? given : [item.setup ? { value: SETUP_SKIP, description: "The run goes on; what this blocks stays unchecked", recommended: true } : { ...later, recommended: true }];
          const extra = [
            ...(item.setup ? [{ value: SETUP_DONE, description: "It works now; the next steps try again" }, { value: SETUP_SKIP, description: "The run goes on; what this blocks stays unchecked" }] : []),
            ...(allowFix && !item.setup ? [{ value: "Fix now", description: "The builder fixes it on this branch before the pull request" }] : []),
            later,
            { value: "Ignore", description: "Drop it; later runs won't raise it again" },
          ].filter((x) => !offered.some((o) => o.value === x.value));
          return [...offered, ...extra];
        };
        const titleOf = (item) => `${item.setup ? "Setup problem" : "Outside this task"}: ${item.summary}`;
        const toAsk = items.filter((item) => !isClear(item));
        const told = yield* tellRound(prefix, toAsk.map((item) => ({ question: titleOf(item), options: choicesFor(item).map((o) => ({ ...o, label: o.value })) })));
        const fixNow = [];
        for (const [i, item] of items.entries()) {
          let choice;
          let autoDecided = false;
          if (isClear(item)) choice = "Fix now";
          else {
            const said = yield* choose(`${prefix}-${i + 1}`, "scope", titleOf(item), { why: item.why, file: item.file ?? null }, choicesFor(item), { told });
            autoDecided = Boolean(said?.auto);
            choice = said ? `${said.choice}${said.text ? `: ${said.text}` : ""}` : "Save for a new run";
            if (said && ["Fix now", "Ignore", "Save for a new run", SETUP_SKIP].includes(said.choice)) choice = said.choice;
          }
          if (choice === "Fix now") fixNow.push(item);
          else if (choice === "Ignore") {
            ignoredItems.push(item);
            if (!autoDecided) {
              const dropped = findIgnoredCheckCommands(activeChecks, item);
              if (dropped.length > 0) {
                activeChecks = activeChecks.filter((c) => !dropped.includes(c));
                notRun.push(`checks dropped by owner (ignored in ${prefix}): ${dropped.join(", ")}`);
                for (let j = unchecked.length - 1; j >= 0; j--) {
                  if (/^(?:final )?check failed\b/.test(unchecked[j]) && dropped.some((cmd) => unchecked[j].includes(`: ${cmd} (exit `))) {
                    unchecked.splice(j, 1);
                  }
                }
                const kept = lastChecks.results.filter((r) => activeChecks.includes(r.command));
                if (lastChecks.sha && kept.every((r) => r.exitCode === 0)) {
                  lastChecks = { ok: true, results: kept, sha: lastChecks.sha };
                }
              }
            }
          }
          else if (choice === "Save for a new run") savedItems.push(item);
          else if (choice !== SETUP_SKIP && !choice.startsWith(SETUP_DONE)) fixNow.push({ ...item, why: `${item.why}\nThe owner chose: ${choice}` });
          scopeLog.push(`- ${item.summary}${item.file ? ` (${item.file})` : ""}: ${isClear(item) ? "fixed without asking (clear fix)" : choice}`);
        }
        if (fixNow.length > 0 && allowFix) yield* fix(`fix-${prefix}`, "problems outside the task (fix the clear ones as described; the owner chose the others)", JSON.stringify(fixNow, null, 2));
        else if (fixNow.length > 0) savedItems.push(...fixNow);
      });
    // What the next reviewer or tester must not report again, and what the owner said about setup problems.
    const knownScope = () => {
      const lines = [...scopeLog, ...scope.map((s) => `- ${s.summary}${s.file ? ` (${s.file})` : ""}: recorded, handled later in this run`)];
      return lines.length ? `Already recorded outside this task, with what was decided. Leave these out of \`outOfScope\`, in any wording:\n${lines.join("\n")}` : "";
    };

    // Effective risk (planner rating): low gets one round; high gets two vendors on round 1, single reviewer on delta rounds.
    const reviewRounds = effectivePlanRisk === "low" ? Math.min(1, cfg.limits.reviewRounds) : cfg.limits.reviewRounds;
    let prevReviewSha = branchProblem ? setup.baseRef : yield* step("review-sha-0", { returns: Schema.String }, Effect.sync(() => git(project, ["rev-parse", `refs/heads/${branch}`])));
    const reviewer = (name, role, r, suffix = "", roundScopeOverride = null) =>
      must(name, {
        ...newThread(role),
        brief: brief("review", {
          ...planVars, round: r, checker: suffix, branch, previous, known: knownScope(),
          checks_summary: checksSummary(),
          round_scope: roundScopeOverride ?? (r >= 2
            ? `Round ${r} focus: first verify round ${r - 1}'s findings against the code, then review ONLY the new diff since round ${r - 1} (\`git diff ${prevReviewSha}...HEAD\`) for regressions. Do not re-open unchanged lines from round 1 unless a new bug was introduced.`
            : ""),
        }),
        workspace: { type: "worktree", baseRef: branch },
        returns: ReviewOut,
        timeout: "2 hours",
      });
    for (let r = 1; r <= reviewRounds; r++) {
      reviewerOn.clear();
      const reviewedSha = r === 1 || branchProblem
        ? prevReviewSha
        : yield* step(`review-head-${r}`, { returns: Schema.String }, Effect.sync(() => git(project, ["rev-parse", `refs/heads/${branch}`])));
      // Run the second reviewer on round 1 only, when it uses another provider account than the first.
      if (r === 1 && effectivePlanRisk === "high" && roleOf("review2")?.instanceId !== roleOf("review")?.instanceId) {
        const [a, b] = yield* Effect.all([reviewer(`review-${r}`, "review", r, ""), reviewer(`review-${r}-b`, "review2", r, "-b")], { concurrency: 2 });
        yield* guardReadOnly(`review-${r}`, a.value.worktree);
        yield* guardReadOnly(`review-${r}-b`, b.value.worktree);
        review = {
          ...a,
          value: {
            verdict: a.value.verdict === "clean" && b.value.verdict === "clean" ? "clean" : "changes",
            findings: [...a.value.findings, ...b.value.findings],
            outOfScope: [...(a.value.outOfScope ?? []), ...(b.value.outOfScope ?? [])],
          },
        };
      } else {
        review = yield* reviewer(`review-${r}`, "review", r, "");
        yield* guardReadOnly(`review-${r}`, review.value.worktree);
      }
      const outside = review.value.outOfScope ?? [];
      scope.push(...outside.filter((x) => !x.setup));
      // Asked now, so the next round and the later steps can use the answer.
      yield* handleScope(`setup-r${r}`, outside.filter((x) => x.setup), true);
      const open = dedupeFindings(review.value.findings.filter((f) => f.severity !== "minor"));
      if (review.value.verdict === "clean" || open.length === 0) break;
      reworkEvents += 1;
      const fixed = yield* fix(`fix-review-${r}`, `review round ${r}`, JSON.stringify(open, null, 2));
      if (!fixed.changed) {
        const msg = `review round ${r}: fixer made no commits; stopping loop (${fixed.value.summary.slice(0, 120)})`;
        scopeLog.push(`- ${msg}`);
        unchecked.push(...open.map((f) => `review: ${f.summary} (${f.file})`));
        break;
      }
      // Keep the SHA this round inspected so round r+1 sees all changes introduced by fix-review-r.
      prevReviewSha = reviewedSha;
      const postReviewChecks = yield* runChecks(`checks-review-${r}`);
      const postReviewLines = yield* step(`diff-lines-${r}`, { returns: Schema.Number }, Effect.sync(() => countDiffLines(project, setup.baseRef, branch)));
      if (diffGrowthExceeded(buildDiffLines, postReviewLines)) {
        const msg = `review: stopped early after round ${r} because fixes grew the diff from ${buildDiffLines} to ${postReviewLines} lines`;
        scopeLog.push(`- ${msg}`);
        unchecked.push(msg);
        break;
      }
      if (!postReviewChecks.ok && r === reviewRounds) {
        unchecked.push(...postReviewChecks.results.filter((x) => x.exitCode !== 0).map((x) => `check failed after review ${r}: ${x.command} (exit ${x.exitCode})`));
      }
      previous =
        `Findings from round ${r}:\n${JSON.stringify(open, null, 2)}\n\nThe builder's answer:\n${fixed.value.summary}\n\n` +
        (postReviewChecks.ok ? "" : `Deterministic checks failed after round ${r}'s fixes:\n${formatCheckFailures(postReviewChecks)}\n\n`) +
        "Check each finding is really fixed. Where the builder left one, its reason is a claim: judge it against the code and say whether it holds.";
      if (r === reviewRounds) {
        if (open.some((f) => f.severity === "blocking")) {
          reviewerOn.clear();
          const verify = yield* reviewer(
            "review-verify",
            "review",
            r,
            "-verify",
            `Final verify-only check (no further fix round): verify each round ${r} finding against the code and inspect ONLY \`git diff ${prevReviewSha}...HEAD\` for regressions introduced by the final fixes. Report only findings that remain unfixed or newly introduced blocking/major regressions.`,
          );
          yield* guardReadOnly("review-verify", verify.value.worktree);
          const verifyOutside = verify.value.outOfScope ?? [];
          const verifySetup = verifyOutside.filter((x) => x.setup);
          scope.push(...verifyOutside.filter((x) => !x.setup));
          yield* handleScope("setup-verify", verifySetup, true);
          const verifyOpen = dedupeFindings(verify.value.findings.filter((f) => f.severity !== "minor"));
          if (verify.value.verdict !== "clean" && verifyOpen.length > 0) {
            unchecked.push(...verifyOpen.map((f) => `review: ${f.summary} (${f.file})`));
          } else if (verify.value.verdict !== "clean" || verifySetup.length > 0) {
            unchecked.push(...open.map((f) => `review: ${f.summary} (${f.file})`));
          }
        } else {
          unchecked.push(...open.map((f) => `review: ${f.summary} (${f.file})`));
        }
        break;
      }
    }

    // 6. The review's other out-of-scope findings.
    yield* handleScope("scope", scope.splice(0), true);

    // 7. CodeRabbit: run the CLI deterministically first; only call the builder when findings exist or the run did not finish.
    let coderabbit = null;
    if (stages.coderabbit) {
      const crCli = yield* step.try("coderabbit-run", { returns: CodeRabbitCliOut }, Effect.promise(() => runCodeRabbitCli(build.value.worktreePath, setup.baseRef, setup.artifacts)));
      if (crCli.outcome === "done" && crCli.value.completed && !crCli.value.hasFindings) {
        coderabbit = { value: { summary: "CodeRabbit CLI completed cleanly (0 findings); no agent fix needed.", blockers: 0 } };
      } else {
        const rawPath = crCli.outcome === "done" ? crCli.value.rawPath : "";
        const crBeforeSha = branchProblem ? setup.baseRef : yield* step("coderabbit-sha0", { returns: Schema.String }, Effect.sync(() => git(project, ["rev-parse", `refs/heads/${branch}`])));
        coderabbit = yield* maybe("coderabbit", { ...newThread("build"), brief: brief("coderabbit", { coderabbit_output: rawPath }), workspace: { type: "worktree", baseRef: branch }, returns: CodeRabbitOut, timeout: "2 hours" });
        if (coderabbit && !branchProblem) {
          yield* step("coderabbit-ff", { returns: FfOut }, Effect.sync(() => ffBranchFromWorktree(build.value.worktreePath, branch, crBeforeSha, coderabbit.value.worktree, false)));
        }
        const postCrChecks = yield* runChecks("checks-coderabbit");
        if (!postCrChecks.ok) unchecked.push(...postCrChecks.results.filter((x) => x.exitCode !== 0).map((x) => `check failed after CodeRabbit: ${x.command} (exit ${x.exitCode})`));
      }
    }

    // 8. UI polish: a second model grades desktop and phone screenshots once; the builder fixes the clear
    // problems; one re-shoot. It never loops.
    let polishNote = "not run";
    if (stages.polish && plan.value.hasUi) {
      const graded = yield* maybe("polish-1", { ...newThread("polish"), brief: brief("polish", { ...planVars, branch, round: 1 }), workspace: { type: "worktree", baseRef: branch }, returns: PolishOut, timeout: "2 hours" });
      if (graded?.value?.worktree) yield* guardReadOnly("polish-1", graded.value.worktree);
      const clear = graded ? graded.value.findings.filter((f) => f.clear) : [];
      polishNote = graded ? `${graded.value.findings.length} problems, ${clear.length} clear; report ${graded.value.reportPath}` : "failed";
      if (clear.length > 0) {
        yield* fix("fix-polish", "UI polish (fix each clear problem; leave the rest)", JSON.stringify(clear, null, 2));
        const again = yield* maybe("polish-2", { ...newThread("polish"), brief: brief("polish", { ...planVars, branch, round: 2 }), workspace: { type: "worktree", baseRef: branch }, returns: PolishOut, timeout: "1 hour" });
        if (again?.value?.worktree) yield* guardReadOnly("polish-2", again.value.worktree);
        if (again) polishNote += `; after fixes: ${again.value.findings.length} left, report ${again.value.reportPath}`;
      }
    }

    let qaMode = computeQaMode();

    // 9. Test the branch the way its user gets it; real failures go back to the builder, the last round's too.
    // A PARTIAL or BLOCKED result starts no fix round: the setup stopped the tester, not the code.
    let test = undefined;
    let asked = 0;
    for (let t = 1; t <= cfg.limits.testRounds; t++) {
      test = yield* must(`test-${t}`, {
        ...newThread("test"),
        brief: brief("test", { ...planVars, round: t, branch, known: knownScope(), qa_mode: qaMode }),
        workspace: { type: "worktree", baseRef: branch },
        returns: TestOut,
        timeout: "3 hours",
      });
      yield* guardReadOnly(`test-${t}`, test.value.worktree);
      // A blocked tester asks the owner instead of giving up, then carries on in the same thread.
      while (test.value.question && asked < (cfg.limits.testQuestions ?? DEFAULT_TEST_QUESTIONS)) {
        asked += 1;
        scope.push(...(test.value.outOfScope ?? [])); // the follow-up reply replaces this one
        const answer = yield* askOne(`test-question-${asked}`, "test", { ...test.value.question, area: "technical", multiSelect: false });
        test = yield* must(`test-${t}-answered-${asked}`, {
          thread: test.thread,
          brief:
            `The owner answered your question:\n${answer}\n\n` +
            "Continue testing from where you stopped, update the report, and return the same fields. Ask again only if you are blocked again.",
          returns: TestOut,
          timeout: "3 hours",
        });
        yield* guardReadOnly(`test-${t}-answered-${asked}`, test.value.worktree);
      }
      scope.push(...(test.value.outOfScope ?? []));
      if (test.value.status !== "FAILED" || test.value.failures.length === 0) break;
      reworkEvents += 1;
      const fixedTest = yield* fix(`fix-test-${t}`, `test round ${t}`, `${test.value.failures.join("\n")}\n\nFull report: ${test.value.reportPath}`);
      if (!fixedTest.changed) {
        scopeLog.push(`- test round ${t}: fixer made no commits; stopping loop`);
        unchecked.push(...test.value.failures.map((f) => `test: ${f}`));
        break;
      }
      const postTestChecks = yield* runChecks(`checks-test-${t}`);
      qaMode = computeQaMode();
      if (!postTestChecks.ok && t === cfg.limits.testRounds) {
        unchecked.push(...postTestChecks.results.filter((x) => x.exitCode !== 0).map((x) => `check failed after test ${t}: ${x.command} (exit ${x.exitCode})`));
      }
      if (t === cfg.limits.testRounds) { unchecked.push(...test.value.failures.map((f) => `test: ${f}`)); break; }
    }
    yield* handleScope("scope-test", scope.splice(0), false);
    if (ignoredItems.length) yield* step("remember-ignored", { returns: SaveOut }, Effect.sync(() => rememberIgnored(setup.memory, setup.date, ignoredItems)));
    if (savedItems.length) yield* step("save-follow-ups", { returns: SaveOut }, Effect.sync(() => saveFollowUps(project, run.id, setup.date, savedItems)));

    // Bind verification and merge to this exact commit: run configured checks if the branch moved since lastChecks.
    let verifiedSha = null;
    let mergeTargetSha = null;
    let finalChecksFailed = false;
    if (!branchProblem) {
      const headNow = yield* step("head-before-pr", { returns: Schema.String }, Effect.sync(() => git(project, ["rev-parse", `refs/heads/${branch}`])));
      mergeTargetSha = headNow;
      if (activeChecks.length > 0) {
        if (lastChecks.sha !== headNow || !lastChecks.ok) yield* runChecks("checks-final");
        if (lastChecks.ok && lastChecks.sha === headNow) verifiedSha = headNow;
        else {
          finalChecksFailed = true;
          unchecked.push(...lastChecks.results.filter((r) => r.exitCode !== 0).map((r) => `final check failed at ${headNow.slice(0, 7)}: ${r.command} (exit ${r.exitCode})`));
          if (!lastChecks.results.some((r) => r.exitCode !== 0)) unchecked.push(`final checks did not verify ${headNow.slice(0, 7)}`);
        }
      } else {
        verifiedSha = headNow;
      }
    }
    const checksStatus = activeChecks.length === 0
      ? "none configured"
      : lastChecks.sha
        ? `${lastChecks.ok ? "passed" : "failed"} at ${lastChecks.sha.slice(0, 7)}`
        : "not verified on current commit";

    // What happened, for the risk assessment, project memory and the run's summary.
    const openFindings = review ? review.value.findings.filter((f) => f.severity !== "minor").length : 0;
    const results = [
      `Model profile: ${cfg.models}`,
      `Risk: ${effectivePlanRisk}`,
      `QA mode: ${qaMode}`,
      readiness.length ? `Readiness warnings:\n${readiness.map((w) => `- ${w}`).join("\n")}` : "",
      `Build: ${build.value.summary}`,
      `Checks the builder ran: ${build.value.checks.join("; ") || "none"}`,
      `Deterministic checks: ${checksStatus}`,
      `Not verified by the builder: ${build.value.notVerified.join("; ") || "nothing listed"}`,
      `Review: ${review ? `${review.value.verdict}, ${openFindings} blocking or major findings in the last round` : "not run"}`,
      `Fixed, not re-checked (fixes from the last round of a loop): ${unchecked.join("; ") || "none"}`,
      `CodeRabbit: ${coderabbit ? `${coderabbit.value.summary} (${coderabbit.value.blockers} blockers left)` : "not run"}`,
      `UI polish: ${polishNote}`,
      `Test: ${test ? `${test.value.status}; report ${test.value.reportPath}; failures: ${test.value.failures.join("; ") || "none"}; not tested: ${test.value.notTested.join("; ") || "nothing listed"}` : "not run"}`,
      `Out-of-scope findings and what happened to each:\n${scopeLog.join("\n") || "None."}`,
      `Decided by the harness while the owner was away, or by recommendation: ${decidedForYou.map((d) => `${d.question} -> ${d.picked}`).join("; ") || "nothing"}`,
      `Steps not run: ${notRun.join("; ") || "none"}`,
      clarifications ? `Owner's answers before planning:\n${clarifications}` : "",
    ].filter(Boolean).join("\n\n");

    // 11. Security & risk description runs before PR so its body feeds the PR.
    const risk = stages.pr
      ? yield* maybe("risk", { ...newThread("risk"), brief: brief("risk", { ...planVars, branch, results }), workspace: { type: "worktree", baseRef: branch }, returns: RiskOut, timeout: "1 hour" })
      : null;
    if (risk?.value?.worktree) yield* guardReadOnly("risk", risk.value.worktree);

    // 13. Pull request, CodeRabbit Verify (PR-based, web opt-in), merge and deploy.
    let verify = null;
    let prUrl = null;
    let merged = false;
    let prCommentNote = null; // what happened to CodeRabbit's serious comments on the pull request
    let deployed = null;
    if (stages.pr) {
      const r2 = risk ? risk.value.risk : null;
      const body_line =
        (risk ? `Use \`${risk.value.descriptionPath}\` as the body. Update it first if anything changed since it was written. ` : "") +
        "If that file is missing or lacks a section, write the body yourself with these sections: Summary, Changes, Out-of-scope findings, " +
        `Testing (status ${test ? test.value.status : "not run"}${test ? `, report ${test.value.reportPath}` : ""}; every command run and its result, and the proof for each requirement), ` +
        `and Risk assessment${r2 ? ` (${r2.score}/10, ${r2.level}, ${r2.verdict}: ${r2.summary})` : ""}.`;
      const prBeforeSha = yield* step("sha0-pr", { returns: Schema.String }, Effect.sync(() => git(project, ["rev-parse", `refs/heads/${branch}`])));
      const pr = yield* must("pr", {
        ...newThread("build"),
        brief: brief("pr", { branch, body_line }),
        workspace: { type: "worktree", baseRef: branch },
        returns: PrOut,
        timeout: "1 hour",
      });
      prUrl = pr.value.url;
      const hasPrUrl = /^https?:\/\//.test(prUrl);
      const isGitHubPr = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(prUrl);
      // Ties the run to its pull request, so the PR's view and `t3 workflow list --subject <url>` show it.
      if (hasPrUrl) yield* subject(prUrl);
      if (pr.value.worktree && pr.value.trackedSecrets.length === 0) {
        const prOpenFf = yield* step("ff-pr", { returns: FfOut }, Effect.sync(() =>
          ffBranchFromWorktree(build.value.worktreePath, branch, prBeforeSha, pr.value.worktree, hasPrUrl)
        ));
        if (prOpenFf.changed) {
          if (activeChecks.length > 0) {
            const postPrOpenChecks = yield* runChecks("checks-pr");
            if (postPrOpenChecks.ok) {
              finalChecksFailed = false;
              for (let i = unchecked.length - 1; i >= 0; i--) {
                if (/^final checks?\b/.test(unchecked[i])) unchecked.splice(i, 1);
              }
              verifiedSha = postPrOpenChecks.sha ?? prOpenFf.sha;
              mergeTargetSha = verifiedSha;
            } else {
              finalChecksFailed = true;
              verifiedSha = null;
              mergeTargetSha = prOpenFf.sha;
            }
          } else {
            verifiedSha = prOpenFf.sha;
            mergeTargetSha = prOpenFf.sha;
          }
        }
      }

      // CodeRabbit Verify runs against the open GitHub PR (local CLI verify is disabled upstream).
      if (stages.verify && plan.value.hasUi && platform === "web" && settings.verify !== false && isGitHubPr) {
        verify = yield* maybe("verify", { ...newThread("test"), brief: brief("verify", { pr: prUrl, branch, head_sha: mergeTargetSha ?? "", setup_allowed: "no" }), workspace: { type: "worktree", baseRef: branch }, returns: VerifyOut, timeout: "1 hour" });
        if (verify?.value?.worktree) yield* guardReadOnly("verify", verify.value.worktree);
        if (verify && verify.value.status === "not-onboarded") {
          const said = yield* choose("verify-onboard", "verify", `Set up CodeRabbit Verify for ${setup.name}? Runs consume paid Carrots under CodeRabbit Agent.`, { project }, [
            { value: "Not for this project", description: "Recommended. Skip Verify (Verify consumes paid Carrots separate from review allowance)", recommended: true },
            { value: "Set it up", description: "About 15 minutes once via CLI; requires Verify enabled + Carrot balance under CodeRabbit Agent" },
          ]);
          if (said?.choice === "Set it up") {
            verify = yield* maybe("verify-setup", { thread: verify.thread, brief: brief("verify", { pr: prUrl, branch, head_sha: mergeTargetSha ?? "", setup_allowed: "yes" }), returns: VerifyOut, timeout: "1 hour" });
            if (verify?.value?.worktree) yield* guardReadOnly("verify-setup", verify.value.worktree);
            if (verify && verify.value.status !== "not-onboarded") yield* step("verify-on", { returns: SaveOut }, Effect.sync(() => saveSetting(setup.memory, "verify", true)));
          } else if (said?.choice === "Not for this project") yield* step("verify-off", { returns: SaveOut }, Effect.sync(() => saveSetting(setup.memory, "verify", false)));
        }
      }
      const verifyLine = verify ? `CodeRabbit Verify: ${verify.value.status}: ${verify.value.summary}${verify.value.bugs.length ? `\n${verify.value.bugs.join("\n")}` : ""}` : "";
      const checks = (name) => pullRequests.wait(name, { project, url: prUrl }, { until: "checks", timeout: "1 hour" });
      const passed = (at) => Option.isSome(at) && at.value.state === "open" && ["passing", "none"].includes(at.value.checks);
      const comments = (name) => step.try(name, { returns: Schema.Array(PrComment) }, Effect.promise(() => prComments(prUrl)));
      let prAt = Option.none();
      let prHold = "";
      const seenPrCommentIds = new Set();
      let secondOpinionPushed = false;

      // Wait for PR checks and fix serious CodeRabbit comments on every open PR (even when merge: false),
      // skipping only when tracked secrets exist so the harness never auto-pushes on top of secrets.
      if (hasPrUrl && pr.value.trackedSecrets.length === 0) {
        // GitHub takes 15-60s to register checks/CodeRabbit on a newly created PR.
        if (isGitHubPr && !verify) yield* sleep("pr-register", "90 seconds");
        prAt = yield* checks("pr-checks");
        if (passed(prAt)) {
          // The check passes even when CodeRabbit left a serious comment, so the comments are read too. The builder
          // answers them once; a new serious one on its fix, or comments that can't be read, go to the owner.
          const first = yield* comments("pr-comments");
          if (first.outcome === "failed") prHold = `CodeRabbit's comments on the pull request could not be read (${first.reason})`;
          else if (first.value.length > 0) {
            for (const c of first.value) seenPrCommentIds.add(c.id);
            reworkEvents += 1;
            const prBeforeSha = yield* step("sha0-pr-comments", { returns: Schema.String }, Effect.sync(() => git(project, ["rev-parse", `refs/heads/${branch}`])));
            const answered = yield* must("fix-pr-comments", {
              ...newThread("build"),
              brief: brief("fix", { label: "CodeRabbit's comments on the pull request", findings: JSON.stringify(first.value, null, 2) }) +
                PUSH_FIXES,
              workspace: { type: "worktree", baseRef: branch },
              returns: CodeRabbitOut,
              timeout: "2 hours",
            });
            const prFf = yield* step("ff-pr-comments", { returns: FfOut }, Effect.sync(() => ffBranchFromWorktree(build.value.worktreePath, branch, prBeforeSha, answered.value.worktree, true)));
            prCommentNote = answered.value.summary;
            if (prFf.changed) {
              const postPrChecks = yield* runChecks("checks-post-pr");
              // Update verified/target SHA right after checks independently of comment holds so an override targets this commit.
              if (postPrChecks.ok) {
                finalChecksFailed = false;
                for (let i = unchecked.length - 1; i >= 0; i--) {
                  if (/^final checks?\b/.test(unchecked[i])) unchecked.splice(i, 1);
                }
                verifiedSha = postPrChecks.sha ?? (yield* step("verified-sha-post-pr", { returns: Schema.String }, Effect.sync(() => git(project, ["rev-parse", `refs/heads/${branch}`]))));
                mergeTargetSha = verifiedSha;
              } else {
                finalChecksFailed = true;
                verifiedSha = null;
                mergeTargetSha = yield* step("target-sha-post-pr", { returns: Schema.String }, Effect.sync(() => git(project, ["rev-parse", `refs/heads/${branch}`])));
              }
              // CodeRabbit registers its check on the new commit a little after the push.
              yield* sleep("pr-settle", "2 minutes");
              prAt = yield* checks("pr-checks-2");
              const second = yield* comments("pr-comments-2");
              const seen = new Set(first.value.map((c) => c.id));
              const fresh = second.outcome === "failed" ? [] : second.value.filter((c) => !seen.has(c.id));
              if (second.outcome === "done") for (const c of second.value) seenPrCommentIds.add(c.id);
              if (!postPrChecks.ok) prHold = `deterministic checks failed after fixing CodeRabbit comments`;
              else if (second.outcome === "failed") prHold = `CodeRabbit's comments on the fixes could not be read (${second.reason})`;
              else if (answered.value.blockers > 0) prHold = `the builder left ${answered.value.blockers} serious CodeRabbit comments unfixed: ${answered.value.summary}`;
              else if (fresh.length) prHold = `CodeRabbit left ${fresh.length} new serious comments on the fixes: ${fresh.map((c) => c.url || c.file).join(", ")}`;
            } else if (answered.value.blockers > 0) {
              prHold = `the builder left ${answered.value.blockers} serious CodeRabbit comments unfixed: ${answered.value.summary}`;
            }
          }
        }
      }

      const resultsForMerge = [results, verifyLine, prCommentNote ? `PR CodeRabbit fixes: ${prCommentNote}` : ""].filter(Boolean).join("\n\n");

      // Merge only when nothing is left that a person should weigh first; otherwise ask once.
      const why = [
        pr.value.trackedSecrets.length ? `secret files are tracked in git: ${pr.value.trackedSecrets.join(", ")}` : "",
        finalChecksFailed && !prHold.startsWith("deterministic checks failed") ? "final deterministic checks did not pass on the current commit" : "",
        test && test.value.status !== "PASSED" ? `the test loop ended ${test.value.status}` : "",
        verify && verify.value.status === "bugs" && verify.value.bugs.length > 0 ? `CodeRabbit Verify reported ${verify.value.bugs.length} bug(s)` : "",
        coderabbit && coderabbit.value.blockers > 0 ? `CodeRabbit left ${coderabbit.value.blockers} blockers` : "",
        r2 && r2.verdict === "Block" ? `the risk check says Block: ${r2.summary}` : "",
        unchecked.length ? `${unchecked.length} fixes from a last round were not re-checked` : "",
        prHold,
      ].filter(Boolean);
      // At night a model from another vendor weighs the doubts, the builder answers what it found, and it looks once
      // more. Secrets in git, or a step that could not finish, leave the pull request open.
      const secondOpinion = (name, doubts) =>
        Effect.gen(function* () {
          const leave = (note) => ({ choice: LEAVE_OPEN, note });
          if (pr.value.trackedSecrets.length) return leave("Not sent to a second model: secret files in git always wait for you.");
          const first = yield* maybe(`review-${name}`, {
            ...newThread("review"),
            strictIndependent: true,
            brief: brief("mergecheck", { ...planVars, branch, pr: prUrl, why: doubts.map((d) => `- ${d}`).join("\n"), results: resultsForMerge }),
            workspace: { type: "worktree", baseRef: branch },
            returns: MergeCheckOut,
            timeout: "2 hours",
          });
          if (!first) return leave("The second model could not finish its check.");
          yield* guardReadOnly(`review-${name}`, first.value.worktree);
          let last = first;
          const found = first.value.findings;
          const notes = [`Second model (${modelOfThread.get(first.thread?.threadId)?.model ?? "unknown"}): ${first.value.verdict}. ${first.value.summary}`];
          if (found.length > 0) {
            notes.push(`It asked for: ${found.map((f) => `${f.problem} (${f.file})`).join("; ")}`);
            const secBeforeSha = yield* step(`sha0-second-${name}`, { returns: Schema.String }, Effect.sync(() => git(project, ["rev-parse", `refs/heads/${branch}`])));
            const fixed = yield* maybe(`fix-${name}`, {
              ...newThread("build"),
              brief: brief("fix", { label: "a second opinion before the merge", findings: JSON.stringify(found, null, 2) }) + PUSH_FIXES,
              workspace: { type: "worktree", baseRef: branch },
              returns: CodeRabbitOut,
              timeout: "2 hours",
            });
            if (!fixed) return leave([...notes, "The builder could not finish the changes."].join("\n"));
            const secFf = yield* step(`ff-second-${name}`, { returns: FfOut }, Effect.sync(() => ffBranchFromWorktree(build.value.worktreePath, branch, secBeforeSha, fixed.value.worktree, true)));
            if (secFf.changed) secondOpinionPushed = true;
            const postSecondChecks = yield* runChecks(`checks-second-${name}`);
            if (!postSecondChecks.ok) return leave([...notes, "Deterministic checks failed after the second-opinion fixes."].join("\n"));
            verifiedSha = postSecondChecks.sha ?? (yield* step(`verified-sha-second-${name}`, { returns: Schema.String }, Effect.sync(() => git(project, ["rev-parse", `refs/heads/${branch}`]))));
            mergeTargetSha = verifiedSha;
            notes.push(`Builder: ${fixed.value.summary}`);
            const again = yield* maybe(`review-${name}-again`, {
              thread: first.thread,
              brief:
                `The builder's answer to your findings:\n${fixed.value.summary}\n\nMove this worktree to the new commits (\`git checkout --detach ${branch}\`), ` +
                "check each fix, and judge each finding the builder left on its merits. Then give the final verdict by the same rules, on the branch as it stands now. There is no further fix round, so `merge` here means without more changes: a blocker still open is a `hold`. In `findings`, list what is still open, for the owner to follow up.",
              returns: MergeCheckOut,
              timeout: "1 hour",
            });
            if (!again) return leave([...notes, "The second model could not check the changes."].join("\n"));
            yield* guardReadOnly(`review-${name}-again`, again.value.worktree ?? first.value.worktree);
            last = again;
            notes.push(`Second model, after the changes: ${last.value.verdict}. ${last.value.summary}`);
            if (last.value.findings.length) notes.push(`Still open, for you to follow up: ${last.value.findings.map((f) => `${f.problem} (${f.file})`).join("; ")}`);
            // The pull request's checks register on the new commits a little after the push.
            yield* sleep(`settle-${name}`, "2 minutes");
          }
          // With every other model out of quota the check can fall back to one that built or fixed the code, which can't approve.
          const checker = modelOfThread.get(first.thread?.threadId)?.model;
          if (!checker || builtWith.has(checker)) return leave([...notes, "Left open: no model that had no part in the code was available for the check."].join("\n"));
          return { choice: last.value.verdict === "merge" ? MERGE_ANYWAY : LEAVE_OPEN, note: notes.join("\n") };
        });
      const mergeOptions = [
        { value: LEAVE_OPEN, description: "Recommended. Look at it first", recommended: true },
        { value: MERGE_ANYWAY, description: "Merge and deploy now" },
      ];
      const mergeIt = stages.merge && cfg.merge !== false && hasPrUrl;
      if (mergeIt) {
        let go = pr.value.trackedSecrets.length === 0 ? passed(prAt) : true;
        if (!go) {
          notRun.push(`merge: the pull request's checks are ${Option.isSome(prAt) ? `${prAt.value.state}/${prAt.value.checks}` : "still pending after an hour"}${prHold ? ` (${prHold})` : ""}`);
        } else if (why.length) {
          const said = yield* choose("merge-anyway", "merge", `Merge ${branch}? ${why.join("; ")}`, { pr: prUrl, commit: mergeTargetSha, why }, mergeOptions, { atNight: secondOpinion("merge-anyway", why) });
          go = said?.choice === MERGE_ANYWAY;
          if (!go) notRun.push(`merge: left open (${why.join("; ")})`);
          else {
            // The question may have been open for hours: only a pull request whose checks still pass is merged.
            prAt = yield* checks("pr-checks-3");
            go = passed(prAt);
            if (!go) notRun.push("merge: the pull request's checks no longer pass");
            else if (secondOpinionPushed) {
              const afterSecond = yield* comments("pr-comments-3");
              if (afterSecond.outcome === "failed") {
                go = false;
                notRun.push(`merge: CodeRabbit's comments on the second-opinion fixes could not be read (${afterSecond.reason})`);
              } else {
                const freshAfterSecond = afterSecond.value.filter((c) => !seenPrCommentIds.has(c.id));
                if (freshAfterSecond.length > 0) {
                  go = false;
                  notRun.push(`merge: CodeRabbit left ${freshAfterSecond.length} new serious comment(s) on the second-opinion fixes: ${freshAfterSecond.map((c) => c.url || c.file).join(", ")}`);
                }
              }
            }
          }
        }
        const expectedSha = verifiedSha ?? mergeTargetSha;
        if (go && expectedSha) {
          const prSha = yield* step("check-merge-sha", { returns: Schema.NullOr(Schema.String) }, Effect.promise(() => getPrHeadSha(prUrl)));
          if (prSha && prSha !== expectedSha) {
            go = false;
            notRun.push(`merge: PR head SHA (${prSha}) does not match expected SHA (${expectedSha})`);
          } else if (!prSha && /^https:\/\/github\.com\//.test(prUrl)) {
            go = false;
            notRun.push(`merge: could not verify PR head SHA matches expected SHA (${expectedSha})`);
          }
        }
        if (go) {
          if (expectedSha && /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/.test(prUrl)) {
            yield* step("merge", { returns: Schema.Void }, Effect.promise(() => mergePrAtSha(prUrl, expectedSha)));
          } else {
            yield* step("merge", { returns: Schema.Void }, pullRequests.act({ project, url: prUrl }, "merge"));
          }
          merged = true;
        }
      } else if (hasPrUrl) {
        if (pr.value.trackedSecrets.length) notRun.push(`pr: secret files are tracked in git: ${pr.value.trackedSecrets.join(", ")}`);
        else {
          if (!passed(prAt)) notRun.push(`pr-checks: the pull request's checks are ${Option.isSome(prAt) ? `${prAt.value.state}/${prAt.value.checks}` : "still pending after an hour"}`);
          if (prHold) notRun.push(`pr-comments: ${prHold}`);
        }
      }

      // Deploy: web projects only, unless the project is marked no-deploy. The first deploy asks where it goes
      // (a new subdomain is a DNS change, which the owner confirms once); later runs reuse the saved answer.
      const deployOn = merged && stages.deploy && platform === "web" && cfg.deploy !== false && settings.deploy !== false;
      if (deployOn) {
        let target = settings.deploy ?? null;
        if (!target) {
          const said = yield* choose("deploy-first", "deploy", `First deploy of ${setup.name}: where should it go?`, { project, subdomain: `${setup.name}.${SUBDOMAIN_ROOT}` }, [
            { value: `Public at ${setup.name}.${SUBDOMAIN_ROOT}`, description: "Recommended. Anyone with the link can open it", recommended: true },
            { value: `Behind a login at ${setup.name}.${SUBDOMAIN_ROOT}`, description: "Only people with the login get in" },
            { value: "Other address", description: "Name the subdomain and public or login", requireReason: true },
            { value: "Don't deploy this project", description: "Stop after merge, now and in later runs" },
          ], { nightOnly: true });
          if (said === null) notRun.push("deploy: a first deploy needs the owner's answer (it adds a DNS record), and the owner was away or did not answer");
          else if (said.choice.startsWith("Don't deploy")) yield* step("deploy-off", { returns: SaveOut }, Effect.sync(() => saveSetting(setup.memory, "deploy", false)));
          else {
            const chosen = said.text ? `${said.choice}: ${said.text}` : said.choice;
            target = chosen;
            yield* step("deploy-target", { returns: SaveOut }, Effect.sync(() => saveSetting(setup.memory, "deploy", chosen)));
          }
        }
        if (target) {
          const d = yield* maybe("deploy", { ...newThread("build"), brief: brief("deploy", { target, pr: prUrl }), returns: DeployOut, timeout: "2 hours" });
          deployed = d ? d.value : null;
        }
      }
    }

    // 14. Post-deploy project memory, cleanup, metrics, and gated long-run self-reflection.
    const finalResults = [
      results,
      verify ? `CodeRabbit Verify: ${verify.value.status}: ${verify.value.summary}${verify.value.bugs.length ? `\n${verify.value.bugs.join("\n")}` : ""}` : "",
      prUrl ? `PR: ${prUrl} (merged: ${merged})` : "",
      prCommentNote ? `PR CodeRabbit fixes: ${prCommentNote}` : "",
      deployed ? `Deploy: ${deployed.status} ${deployed.url} (${deployed.summary})` : "",
    ].filter(Boolean).join("\n\n");
    const learned = stages.memory
      ? yield* maybe("learn", { ...newThread("memory"), brief: brief("learn", { results: `${finalResults}\n\nRun files: ${setup.artifacts}` }), returns: LearnOut, timeout: "1 hour" })
      : null;

    if (merged) worktrees.push(build.value.worktreePath);
    if (design?.value.worktree) worktrees.push(design.value.worktree);
    yield* step.try("cleanup", { returns: Schema.Array(Schema.String) }, Effect.sync(() => cleanup(project, [...new Set(worktrees)])));
    const usage = yield* step.try("usage", { returns: UsageOut }, Effect.promise(() => usageReport(run.id, setup.artifacts)));
    const activeMinutes = usage.outcome === "done" ? usage.value.activeMinutes : 0;
    const agentSteps = usage.outcome === "done" ? usage.value.agentSteps : 0;
    const totalRework = reworkEvents + modelSwaps.length + notRun.length + (test && test.value.status !== "PASSED" ? 1 : 0);
    yield* step.try("metrics", { returns: Schema.Void }, Effect.sync(() => {
      appendFileSync(join(setup.memory, METRICS_FILE), `${formatMetricRow({
        runId: run.id, date: setup.date, harness: setup.harness, taskType: triageTaskType,
        risk: effectivePlanRisk, qaMode, pr: prUrl, merged, verifiedSha,
        testStatus: test ? test.value.status : null,
        reviewVerdict: review ? review.value.verdict : null,
        notRunCount: notRun.length, decidedCount: decidedForYou.length, swapsCount: modelSwaps.length,
        activeMinutes, agentSteps, reworkEvents: totalRework,
      })}\n`);
    }));

    let reflection = null;
    let reflectAttempted = false;
    if (payload.reflect === true || stages.reflect !== false) {
      const gate = yield* step("reflect-gate", { returns: ReflectGateOut }, Effect.sync(() => shouldReflectRun({
        harness: setup.harness, activeMinutes, agentSteps, reworkEvents: totalRework, diffLines: buildDiffLines, force: payload.reflect === true,
      })));
      if (gate.run) {
        const digestStep = yield* step.try("reflect-digest", { returns: Schema.String }, Effect.promise(() => writeReflectDigest({
          runId: run.id, artifacts: setup.artifacts, harness: setup.harness, projectName: setup.name,
          results: finalResults, prUrl, merged, deployedUrl: deployed?.url ?? null,
        })));
        if (digestStep.outcome === "done") {
          reflectAttempted = true;
          const ref = yield* maybe("reflect", {
            ...newThread("reflect"),
            brief: brief("reflect", { digest_path: digestStep.value, pr: prUrl ?? "none", merged: String(merged), deployed_url: deployed?.url ?? "none" }),
            returns: ReflectOut,
            timeout: "1 hour",
          });
          if (ref) {
            reflection = ref.value;
            if (reflection.proposalsCount > 0 && reflection.inboxUrl) {
              yield* tell("reflect-done", `Harness run ${run.id} reflection posted ${reflection.proposalsCount} proposal(s) to Plannotator Inbox: ${reflection.inboxUrl}`);
            }
          }
        }
      }
    }

    let finalUsage = usage;
    if (reflectAttempted) {
      finalUsage = yield* step.try("usage-final", { returns: UsageOut }, Effect.promise(() => usageReport(run.id, setup.artifacts)));
    }

    // The list opens with how the run came out: a merge decided at night can still stop on a failed check.
    if (decidedForYou.length) {
      const outcome = [
        prUrl && `Pull request: ${merged ? "merged" : "not merged"}, ${prUrl}`,
        deployed && `Deploy: ${deployed.status}, ${deployed.url}`,
        notRun.length && `Not done: ${notRun.join("; ")}`,
      ].filter(Boolean);
      yield* step.try("decided-outcome", { returns: Schema.Void }, Effect.sync(() => writeFileSync(join(setup.artifacts, DECIDED_FILE), decisionsList(decidedForYou, outcome))));
    }

    return {
      branch,
      worktree: merged ? null : build.value.worktreePath,
      models: cfg.models,
      plan: plan.value.planPath,
      mockups: design ? design.value.indexPath : null,
      test: test ? test.value.status : null,
      testReport: test ? test.value.reportPath : null,
      openReviewFindings: openFindings,
      fixedNotRechecked: unchecked,
      risk: risk ? risk.value.risk : null,
      effectiveRisk: effectivePlanRisk,
      verifiedSha,
      readinessWarnings: readiness,
      followUpsSaved: savedItems.length,
      decidedForYou,
      notRun,
      modelSwaps,
      memory: learned ? learned.value.summary : null,
      suggestedChecks: learned ? learned.value.suggestedChecks : [],
      reflection,
      pr: prUrl,
      prComments: prCommentNote,
      merged,
      deployed,
      time: finalUsage.outcome === "done" ? finalUsage.value.line : "not reported",
      artifacts: setup.artifacts,
    };
    });
    return yield* (lockName ? within(lockName, { limit: 1 }, afterApproval) : afterApproval);
  }),
);
