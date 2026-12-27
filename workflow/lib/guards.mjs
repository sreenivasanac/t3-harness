// Deterministic guard, readiness, services.yaml, and CodeRabbit parsing helpers for harness.ts.
// Pure functions plus small read-only filesystem checks; zero external dependencies.
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

// High-blast-radius paths that bump review risk to "high" regardless of the planner's self-rating.
export const DEFAULT_HOT_ZONES = [
  /(^|\/)(auth|login|session|oauth|jwt|rbac|permission|security|crypto|webhook)/i,
  /(^|\/)(billing|payment|stripe|checkout|subscription|pricing)/i,
  /(^|\/)(migrations?|schema|prisma|drizzle).*\.(sql|ts|js|py|prisma)$/i,
  /(^|\/)(\.github\/workflows\/|nginx|dockerfile|docker-compose|wrangler\.|caddy|systemd|hooks\/|secret)/i,
];

const RISK_ORDER = { low: 0, medium: 1, high: 2 };

// Converts a simple glob (*, **, ?) into an anchored case-insensitive RegExp.
export function globToRegex(glob) {
  const clean = String(glob ?? "").trim().replace(/^\/+/, "");
  let re = "";
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === "*") {
      if (clean[i + 1] === "*") {
        re += clean[i + 2] === "/" ? "(?:.*/)?" : ".*";
        i += clean[i + 2] === "/" ? 2 : 1;
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  return new RegExp(`^${re}$`, "i");
}

// Checks changed relative file paths against DEFAULT_HOT_ZONES plus any extra globs from baseRef config.
export function matchHotZones(files = [], extraGlobs = []) {
  const extras = (Array.isArray(extraGlobs) ? extraGlobs : [])
    .filter((g) => typeof g === "string" && g.trim())
    .map(globToRegex);
  const matched = [];
  for (const raw of files) {
    const f = String(raw ?? "").trim().replace(/^\.\//, "");
    if (!f) continue;
    if (DEFAULT_HOT_ZONES.some((r) => r.test(f)) || extras.some((r) => r.test(f))) matched.push(f);
  }
  return { hit: matched.length > 0, matched };
}

// Floor only: never downgrades planRisk, and bumps to "high" whenever a hot-zone file is touched.
export function effectiveRisk(planRisk, files = [], extraGlobs = []) {
  const base = Object.hasOwn(RISK_ORDER, planRisk) ? planRisk : "medium";
  const { hit, matched } = matchHotZones(files, extraGlobs);
  if (!hit) return { risk: base, bumped: false, matched };
  return { risk: "high", bumped: RISK_ORDER[base] < RISK_ORDER.high, matched };
}

// Stops review-fix loops when fixes expand the diff substantially beyond the initial build.
export function diffGrowthExceeded(baseLines, nowLines, { ratio = 1.5, minDelta = 200 } = {}) {
  if (!Number.isFinite(baseLines) || !Number.isFinite(nowLines)) return false;
  if (baseLines <= 0) return nowLines >= minDelta * 2;
  return nowLines - baseLines >= minDelta && nowLines > baseLines * ratio;
}

const unquote = (s) => {
  const t = String(s ?? "").trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  return t;
};

// Minimal zero-dependency parser for optional `.t3/services.yaml`.
// Supports top-level `checks:`, `offLimits:`, and `services:` blocks (`start`, `stop`, `healthcheck`, `port`, `offLimits`).
export function parseServicesYaml(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  try {
    const out = { checks: [], offLimits: [], services: {} };
    let section = null;
    let service = null;
    for (const raw of text.split(/\r?\n/)) {
      if (!raw.trim() || raw.trim().startsWith("#")) continue;
      const indent = raw.match(/^ */)[0].length;
      const line = raw.trim();
      if (indent === 0) {
        service = null;
        if (line === "checks:") section = "checks";
        else if (line === "offLimits:") section = "offLimits";
        else if (line === "services:") section = "services";
        else section = null;
        continue;
      }
      if (section === "checks" && line.startsWith("- ")) {
        const val = unquote(line.slice(2));
        if (val) out.checks.push(val);
      } else if (section === "offLimits" && line.startsWith("- ")) {
        const val = unquote(line.slice(2));
        if (val) out.offLimits.push(val);
      } else if (section === "services") {
        if (indent === 2 && line.endsWith(":")) {
          service = unquote(line.slice(0, -1));
          if (service) out.services[service] = {};
        } else if (service && indent >= 4 && line.includes(":")) {
          const idx = line.indexOf(":");
          const k = line.slice(0, idx).trim();
          const v = unquote(line.slice(idx + 1));
          if (k === "port" && /^\d+$/.test(v)) out.services[service][k] = Number(v);
          else if (["start", "stop", "healthcheck", "offLimits"].includes(k) && v) out.services[service][k] = v;
        }
      }
    }
    const empty = out.checks.length === 0 && out.offLimits.length === 0 && Object.keys(out.services).length === 0;
    return empty ? null : out;
  } catch {
    return null;
  }
}

// Formats parsed `.t3/services.yaml` into a concise prompt block, or "" when absent.
export function formatServicesNote(services) {
  if (!services) return "";
  const lines = ["Project services (`.t3/services.yaml`):"];
  for (const [name, cfg] of Object.entries(services.services ?? {})) {
    const parts = [
      cfg.port ? `port ${cfg.port}` : "",
      cfg.start ? `start: \`${cfg.start}\`` : "",
      cfg.stop ? `stop: \`${cfg.stop}\`` : "",
      cfg.healthcheck ? `healthcheck: \`${cfg.healthcheck}\`` : "",
      cfg.offLimits ? `off-limits: ${cfg.offLimits}` : "",
    ].filter(Boolean);
    lines.push(`- ${name}: ${parts.join("; ")}`);
  }
  if (services.offLimits?.length) lines.push(`- Off-limits resources: ${services.offLimits.join(", ")}`);
  return lines.join("\n");
}

const INTERACTIVE_SCRIPT = /(?:^|[\s;&|(])(?:--watch(?:All|-all)?(?:=true)?|watch)(?=$|[\s;&|)])|(?:^|[\s;&|(])vite\s*$|\bnext\s+dev\b/i;
const UNIT_TEST_SCRIPT = /^test:(?!watch$|e2e$|live$|smoke$|integration$|perf$|bench$)[a-z0-9_-]+$/i;
const BROWSER_OR_LIVE_BODY = /\b(playwright|cypress)\b/i;
const SAFE_PYTEST_ARG = /^(?:-[vq]+|--verbose|--quiet|-s|-x|--exitfirst|--color=(?:yes|no|auto)|--tb=(?:auto|long|short|line|native|no)|--no-header|--no-summary|--strict-markers|-r[fEsxXpPaA]+)$/;
const SAFE_UV_FLAGS = new Set(["--frozen", "--locked", "--no-sync", "--offline", "--isolated", "--no-dev", "--all-extras", "-q", "--quiet", "-v", "--verbose"]);
const UNSAFE_CWD_CMDS = new Set(["pushd", "popd", "builtin", "command", "eval", "exec", "source", "."]);

const splitAndChain = (body) => {
  const parts = [];
  let cur = "";
  let quote = null;
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < body.length) { cur += ch + body[++i]; continue; }
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if (ch === "\\" && i + 1 < body.length) { cur += ch + body[++i]; continue; }
    if (ch === "`" || ch === "$" || ch === "\n" || ch === "\r" || ch === "{" || ch === "}") return null;
    if (ch === "#" && (i === 0 || /[\s&|;()<>]/.test(body[i - 1]))) return null;
    if (ch === "(") { depth += 1; cur += ch; continue; }
    if (ch === ")") {
      if (depth === 0) return null;
      depth -= 1;
      cur += ch;
      continue;
    }
    if (depth === 0) {
      if (ch === "&" && body[i + 1] === "&") { parts.push(cur.trim()); cur = ""; i += 1; continue; }
      if (ch === ";" || ch === "|" || ch === "&" || ch === "<" || ch === ">") return null;
    }
    cur += ch;
  }
  if (quote || depth !== 0) return null;
  parts.push(cur.trim());
  if (parts.some((p) => !p || /^!\s*/.test(p))) return null;
  return parts;
};

const isSingleSubshell = (s) => {
  if (!s.startsWith("(") || !s.endsWith(")")) return false;
  let depth = 0;
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < s.length) { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    if (ch === "\\" && i + 1 < s.length) { i += 1; continue; }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0 && i < s.length - 1) return false;
      if (depth < 0) return false;
    }
  }
  return depth === 0 && !quote;
};

const tokenizeSimple = (stmt) => {
  const tokens = [];
  let cur = "";
  let inTok = false;
  let quote = null;
  for (let i = 0; i < stmt.length; i++) {
    const ch = stmt[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < stmt.length) { cur += stmt[++i]; continue; }
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; inTok = true; continue; }
    if (ch === "\\" && i + 1 < stmt.length) { cur += stmt[++i]; inTok = true; continue; }
    if (ch === "(" || ch === ")") return null;
    if (/\s/.test(ch)) {
      if (inTok) { tokens.push(cur); cur = ""; inTok = false; }
      continue;
    }
    cur += ch;
    inTok = true;
  }
  if (quote) return null;
  if (inTok) tokens.push(cur);
  return tokens;
};

// Deterministic check commands to run in the worktree (base config overrides, then services.yaml, then auto-detect).
// `readFile` and `hasPath` let callers resolve manifests/lockfiles from baseRef instead of the working copy.
export function detectChecks(project, { baseConfig = {}, services = null, readFile = null, hasPath = null } = {}) {
  if (Array.isArray(baseConfig?.checks)) {
    return baseConfig.checks.filter((c) => typeof c === "string" && c.trim());
  }
  if (Array.isArray(services?.checks) && services.checks.length > 0) {
    return services.checks.filter((c) => typeof c === "string" && c.trim());
  }
  const exists = hasPath ?? ((rel) => existsSync(join(project, rel)));
  const read = readFile ?? ((rel) => {
    const full = join(project, rel);
    return existsSync(full) ? readFileSync(full, "utf8") : null;
  });
  const found = [];
  let hasRootTest = false;
  const pytestDirs = new Set();
  const normalizePytestDir = (raw) => {
    const cleaned = String(raw ?? "").trim().replace(/\\/g, "/");
    if (!cleaned || cleaned.startsWith("/") || cleaned.startsWith("-") || cleaned.startsWith("~") || cleaned.includes("$") || cleaned.includes("`")) return null;
    const norm = posix.normalize(cleaned).replace(/\/+$/, "");
    if (norm === "." || norm === "") return "";
    if (norm === ".." || norm.startsWith("../")) return null;
    return norm;
  };
  const recordPytestDir = (body) => {
    if (!/\bpytest\b/i.test(body)) return;
    if (/\b(?:PYTEST_ADDOPTS|UV_PROJECT|UV_DIRECTORY|UV_WORKING_DIRECTORY)\b/.test(body)) return;
    const parts = splitAndChain(body);
    if (!parts) return;
    let cwd = "";
    for (const part of parts) {
      if (isSingleSubshell(part)) continue; // subshell cd cannot alter enclosing cwd
      const tokens = tokenizeSimple(part);
      if (!tokens || tokens.length === 0) return;
      let i = 0;
      while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) {
        if (tokens[i].startsWith("CDPATH=") && tokens[i] !== "CDPATH=") return;
        i += 1;
      }
      if (i >= tokens.length) continue;
      if (UNSAFE_CWD_CMDS.has(tokens[i])) return;
      if (tokens[i] === "export") {
        if (tokens.slice(i + 1).some((t) => /^CDPATH(?:=|$)/.test(t))) return;
        continue;
      }
      if (tokens[i] === "cd") {
        let idx = i + 1;
        if (tokens[idx] === "--") idx += 1;
        if (idx !== tokens.length - 1) return;
        const stepDir = normalizePytestDir(tokens[idx]);
        if (stepDir === null) return;
        const nextCwd = normalizePytestDir(cwd ? posix.join(cwd, stepDir || ".") : (stepDir || "."));
        if (nextCwd === null) return;
        cwd = nextCwd;
        continue;
      }
      let dirOverride = null;
      if (tokens[i] === "uv") {
        i += 1;
        let sawRun = false;
        let okUv = true;
        while (i < tokens.length) {
          const t = tokens[i];
          if (!sawRun && t === "run") { sawRun = true; i += 1; continue; }
          if (t === "--directory" || t === "-C") {
            if (dirOverride !== null || i + 1 >= tokens.length) { okUv = false; break; }
            dirOverride = tokens[i + 1];
            i += 2;
            continue;
          }
          if (t.startsWith("--directory=")) {
            if (dirOverride !== null) { okUv = false; break; }
            dirOverride = t.slice("--directory=".length);
            i += 1;
            continue;
          }
          if (SAFE_UV_FLAGS.has(t)) { i += 1; continue; }
          break;
        }
        if (!okUv || !sawRun) continue; // e.g. --project, uv sync, or unknown uv flags: do not record
      } else if (["poetry", "pipenv", "pdm"].includes(tokens[i]) && tokens[i + 1] === "run") {
        i += 2;
      }
      if (i + 2 <= tokens.length && /(?:^|\/)python3?$/i.test(tokens[i]) && tokens[i + 1] === "-m") {
        i += 2;
      }
      if (i >= tokens.length || !/(?:^|\/)pytest$/i.test(tokens[i])) continue;
      const args = tokens.slice(i + 1);
      if (!args.every((tok) => SAFE_PYTEST_ARG.test(tok))) continue;
      let runDir = cwd;
      if (dirOverride !== null) {
        const flagDir = normalizePytestDir(dirOverride);
        if (flagDir === null) continue;
        const composed = normalizePytestDir(cwd ? posix.join(cwd, flagDir || ".") : (flagDir || "."));
        if (composed === null) continue;
        runDir = composed;
      }
      pytestDirs.add(runDir);
    }
  };
  const pkgText = read("package.json");
  if (typeof pkgText === "string" && pkgText.trim()) {
    try {
      const pkg = JSON.parse(pkgText);
      const scripts = pkg.scripts ?? {};
      const runner = exists("pnpm-lock.yaml") ? "pnpm run" : "npm run";
      for (const name of ["typecheck", "lint", "test"]) {
        const body = scripts[name];
        if (typeof body !== "string" || !body.trim()) continue;
        if (INTERACTIVE_SCRIPT.test(body) && !/--run\b|\bCI=1\b/.test(body)) continue;
        found.push(`${runner} ${name}`);
        if (name === "test") {
          hasRootTest = true;
          recordPytestDir(body);
        }
      }
      if (!hasRootTest) {
        for (const name of Object.keys(scripts).sort()) {
          if (!UNIT_TEST_SCRIPT.test(name)) continue;
          const body = scripts[name];
          if (typeof body !== "string" || !body.trim()) continue;
          if (INTERACTIVE_SCRIPT.test(body) && !/--run\b|\bCI=1\b/.test(body)) continue;
          if (BROWSER_OR_LIVE_BODY.test(body)) continue;
          found.push(`${runner} ${name}`);
          recordPytestDir(body);
        }
      }
    } catch {}
  }
  for (const dir of ["", "backend"]) {
    const testsDir = dir ? `${dir}/tests` : "tests";
    const pyprojectPath = dir ? `${dir}/pyproject.toml` : "pyproject.toml";
    if (!exists(testsDir)) continue;
    try {
      const pyprojectText = read(pyprojectPath);
      if (typeof pyprojectText !== "string" || !pyprojectText.trim()) continue;
      const prefix = dir ? `cd ${dir} && ` : "";
      if (/\[tool\.ruff\b|\bruff\b/i.test(pyprojectText)) {
        const ruffCmd = `${prefix}uv run ruff check .`;
        if (!found.includes(ruffCmd)) found.push(ruffCmd);
      }
      if (!pytestDirs.has(dir) && /pytest/i.test(pyprojectText)) {
        found.push(`${prefix}uv run pytest`);
        pytestDirs.add(dir);
      }
    } catch {}
  }
  return found;
}

// Non-blocking repo readiness warnings reported by preflight().
export function readinessWarnings({ hasTestingMd, checks = [], hasUiStages = false, hasPlaywrightChromium = true }) {
  const warnings = [];
  if (!hasTestingMd) warnings.push("No testing.md in project memory yet (first run will discover how to start and test).");
  if (!checks.length) warnings.push("No deterministic check commands detected (add `checks` in .t3/harness.json or .t3/services.yaml).");
  if (hasUiStages && !hasPlaywrightChromium) {
    warnings.push("Playwright Chromium not found in ~/Library/Caches/ms-playwright; install with: npx -y playwright@$(pnpm view @playwright/mcp@0.0.87 dependencies.playwright) install chromium");
  }
  return warnings;
}

// Parses JSONL stdout from `cr-review --deep --agent ...` (or `coderabbit review`).
export function parseCodeRabbitOutput(stdout = "", exitCode = 1) {
  const text = String(stdout ?? "");
  const okCode = exitCode === 0 || exitCode === 2;
  let completed = false;
  let findingCount = 0;
  let summary = "";
  let sawFindingText = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    try {
      const obj = JSON.parse(line);
      if (obj?.type === "finding") findingCount += 1;
      if (obj?.type === "complete" && obj?.status === "review_completed") {
        completed = okCode;
        if (Array.isArray(obj.findings)) findingCount = Math.max(findingCount, obj.findings.length);
        else if (typeof obj.findingsCount === "number") findingCount = Math.max(findingCount, obj.findingsCount);
        else if (typeof obj.findingCount === "number") findingCount = Math.max(findingCount, obj.findingCount);
        if (typeof obj.summary === "string") summary = obj.summary;
        if (Array.isArray(obj.findings) && obj.findings.length > 0) sawFindingText = true;
      }
    } catch {}
  }
  if (/\"type\":\"finding\"|\"severity\":\"(critical|major|minor|high|medium)\"/i.test(text)) sawFindingText = true;
  const hasFindings = findingCount > 0 || sawFindingText || (completed && exitCode === 2);
  return { completed, hasFindings, findingCount, summary };
}

export function formatMetricRow(row) {
  return JSON.stringify(row);
}

// Security checklist added to review briefs when hot-zone files are touched (mined from Factory-AI/skills & Cloudflare).
export const HOT_ZONE_SECURITY_FOCUS = [
  "Hot-zone security focus (these files have higher blast radius; verify exploitability before reporting):",
  "- Trace reachability from entry points (`EXTERNAL`, `AUTHENTICATED`, `INTERNAL`, `UNREACHABLE`).",
  "- Check authentication, authorization, and user/tenant isolation on every touched route, action, or query.",
  "- Trace attacker-controlled input from source to sink (SQL, shell commands, HTML/XSS, SSRF, path traversal, redirects).",
  "- Check secret/token handling, env fallbacks, and error messages so internals or credentials never leak.",
  "- Check billing, webhook signature verification, migration idempotency, and rollback safety.",
  "- Filter out unreachable or non-exploitable theoretical concerns; cite concrete file:line and repro steps.",
].join("\n");
