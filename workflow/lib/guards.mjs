// Deterministic guard, readiness, access-manifest, services.yaml, and CodeRabbit parsing helpers for harness.ts.
// Pure functions plus small read-only filesystem checks; zero external dependencies.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, join, posix, relative, resolve } from "node:path";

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

const CLI_AUTH_CHECKS = {
  gh: ["gh", "auth", "status"],
  coderabbit: ["coderabbit", "auth", "status"],
  gcloud: ["gcloud", "auth", "list", "--filter=status:ACTIVE", "--format=value(account)"],
  modal: ["modal", "token", "info"],
  wrangler: ["wrangler", "whoami", "--json"],
  cf: ["cf", "whoami"],
};

const envFileHasKey = (text, key) => {
  if (typeof text !== "string" || !text) return false;
  const lineRe = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=[ \\t]*(.*)$`);
  for (const raw of text.split(/\r?\n/)) {
    const m = lineRe.exec(raw);
    if (!m) continue;
    const rhs = m[1].trim();
    if (!rhs || rhs.startsWith("#")) continue;
    if (rhs.startsWith('"')) {
      const q = /^"([^"]*)"(?:\s+#.*)?$/.exec(rhs);
      if (q && q[1].trim().length > 0) return true;
      continue;
    }
    if (rhs.startsWith("'")) {
      const q = /^'([^']*)'(?:\s+#.*)?$/.exec(rhs);
      if (q && q[1].trim().length > 0) return true;
      continue;
    }
    return true;
  }
  return false;
};

// Matches either KEY=value or locker-webhook format: "# Label (KEY)" followed by a non-empty value line.
const lockerFileHasKey = (text, key) => {
  if (typeof text !== "string" || !text) return false;
  if (envFileHasKey(text, key)) return true;
  const lines = text.split(/\r?\n/);
  const tagRe = new RegExp(`^#.*\\(${key}\\)\\s*$`);
  for (let i = 0; i < lines.length - 1; i++) {
    if (!tagRe.test(lines[i])) continue;
    const next = lines[i + 1].trim();
    if (next && !next.startsWith("#")) return true;
  }
  return false;
};

// Deterministic post-approval, pre-build access check. Never reads or returns secret values.
export function checkAccessManifest(project, manifest = [], opts = {}) {
  const env = opts.env ?? process.env;
  const readText = opts.readText ?? ((p) => {
    try { return existsSync(p) ? readFileSync(p, "utf8") : ""; } catch { return ""; }
  });
  const safeRead = (p) => {
    try { return readText(p); } catch { return ""; }
  };
  const hasBin = opts.hasBin ?? ((bin) => {
    try {
      execFileSync("/bin/zsh", ["-lc", 'command -v "$1" >/dev/null 2>&1', "zsh", bin], { timeout: 10_000, stdio: "ignore" });
      return true;
    } catch { return false; }
  });
  const checkCli = opts.checkCli ?? ((cli) => {
    const argv = CLI_AUTH_CHECKS[cli];
    if (!argv) return false;
    try {
      const out = execFileSync("/bin/zsh", ["-lc", '"$@"', "zsh", ...argv], { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] });
      return cli === "gcloud" ? Boolean(out.trim()) : true;
    } catch { return false; }
  });
  let envFiles = null;
  const loadEnvFiles = () => {
    if (!envFiles) {
      envFiles = {
        dotEnv: safeRead(join(project, ".env")),
        sharedEnv: safeRead(join(homedir(), ".agents", "secrets.env")),
        lockerText: safeRead(join(homedir(), ".locker", "keys.txt")),
      };
    }
    return envFiles;
  };
  const hasKey = (v) => {
    if (Boolean(String(env[v] ?? "").trim())) return true;
    const { dotEnv, sharedEnv, lockerText } = loadEnvFiles();
    return envFileHasKey(dotEnv, v) || envFileHasKey(sharedEnv, v) || lockerFileHasKey(lockerText, v);
  };
  const present = [];
  const missingRequired = [];
  const missingOptional = [];
  const deployEnabled = opts.deployEnabled !== false;

  for (const item of Array.isArray(manifest) ? manifest : []) {
    if (!item || typeof item.name !== "string" || !item.name.trim()) continue;
    const requiredFor = item.requiredFor ?? "build";
    if (requiredFor === "deploy" && !deployEnabled) continue;
    let ok = false;
    if (item.kind === "env") {
      const v = String(item.envVar ?? "").trim();
      if (/^[A-Z_][A-Z0-9_]*$/.test(v)) ok = hasKey(v);
    } else if (item.kind === "binary") {
      const bin = String(item.binary ?? item.name).trim();
      ok = /^[A-Za-z0-9._-]+$/.test(bin) && hasBin(bin);
    } else if (item.kind === "cli_auth") {
      const cli = String(item.cli ?? item.name).trim().toLowerCase();
      ok = Object.hasOwn(CLI_AUTH_CHECKS, cli) && checkCli(cli);
    } else {
      const v = String(item.envVar ?? "").trim();
      if (v) {
        if (/^[A-Z_][A-Z0-9_]*$/.test(v)) ok = hasKey(v);
      } else {
        ok = Boolean(opts.confirmedManual);
      }
    }
    const entry = {
      name: item.name.trim(),
      kind: item.kind ?? "service",
      envVar: item.envVar ?? null,
      whereToGet: item.whereToGet ?? null,
      requiredFor,
      provisioner: item.provisioner ?? "user_locker",
    };
    if (ok) present.push(entry);
    else if (requiredFor === "optional") missingOptional.push(entry);
    else missingRequired.push(entry);
  }
  return { present, missingRequired, missingOptional };
}

// Validates a clarify/decision/variant visual link: allows https:// non-loopback URLs
// or filesystem paths strictly inside `artifactsDir`. Rejects http://, loopback, and traversal.
export function resolveArtifactLink(artifactsDir, raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) {
    try {
      const u = new URL(s);
      if (u.protocol !== "https:") return null;
      const host = u.hostname.toLowerCase();
      if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") return null;
      return u.href;
    } catch {
      return null;
    }
  }
  if (!artifactsDir || typeof artifactsDir !== "string") return null;
  const base = resolve(artifactsDir);
  const target = resolve(base, s);
  const rel = relative(base, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  return target;
}

const TEST_CMD_RE = /\b(pytest|vitest|jest|mocha|playwright|bun\s+test|cargo\s+test|go\s+test)\b|\bnode\s+--test\b|\b(?:pnpm|npm)\s+(?:run\s+)?test(?::[\w-]+)?\b/i;

// Flags test commands that exited 0 while running zero tests (anti-false-green guard).
export function detectZeroTestsRun(command, output) {
  const cmd = String(command ?? "");
  if (!TEST_CMD_RE.test(cmd)) return false;
  const text = String(output ?? "");
  if (!text.trim()) return false;
  const isPkgTest = /\b(?:pnpm|npm)\s+(?:run\s+)?test(?::[\w-]+)?\b/i.test(cmd);
  if ((/\bpytest\b/i.test(cmd) || isPkgTest) && /(collected 0 items|no tests ran)/i.test(text) && !/\b[1-9]\d*\s+(?:passed|failed)\b/i.test(text)) return true;
  if ((/\bnode\s+--test\b/i.test(cmd) || isPkgTest) && (/^\s*(?:ℹ|#)\s+tests\s+0\s*$/m.test(text) || (/^\s*(?:ℹ|#)\s+pass\s+0\s*$/m.test(text) && /^\s*(?:ℹ|#)\s+fail\s+0\s*$/m.test(text))) && !/^\s*(?:ℹ|#)\s+(?:pass|fail)\s+[1-9]\d*\s*$/m.test(text)) return true;
  if ((/\bmocha\b/i.test(cmd) || isPkgTest) && /^\s*0\s+passing\b/m.test(text) && !/^\s*[1-9]\d*\s+(?:passing|failing)\b/m.test(text)) return true;
  if (/(No test files found|No tests found|\bTests:\s+0 total\b|\bTest Files\s+0\b)/i.test(text)) return true;
  if (/\bcargo\s+test\b/i.test(cmd) && /running 0 tests/i.test(text) && !/test result:\s*ok\.\s+[1-9]\d*\s+passed/i.test(text)) return true;
  if (/\bgo\s+test\b/i.test(cmd) && /\[no test files\]|\[no tests to run\]/i.test(text)) {
    const ranAny = text.split(/\r?\n/).some((line) => (/^ok\s+\S+/.test(line) && !/\[no test files\]|\[no tests to run\]/i.test(line)) || /^---\s+PASS:/.test(line));
    if (!ranAny) return true;
  }
  return false;
}

// Balanced gate for end-of-run self-reflection: skips quick/bug/setup/design-doc and clean short runs.
export function shouldReflectRun({ harness, activeMinutes = 0, agentSteps = 0, reworkEvents = 0, diffLines = 0, force = false } = {}) {
  if (force === true) return { run: true, reason: "forced by run config" };
  if (harness !== "full") return { run: false, reason: `preset "${harness}" skips reflection` };
  if (activeMinutes >= 25) return { run: true, reason: `active work ${activeMinutes}m >= 25m` };
  if (agentSteps >= 8) return { run: true, reason: `${agentSteps} agent steps >= 8` };
  if (reworkEvents >= 2 && diffLines >= 150) return { run: true, reason: `${reworkEvents} rework events across ${diffLines} diff lines` };
  return { run: false, reason: `short clean run (${activeMinutes}m active, ${agentSteps} agent steps, ${reworkEvents} rework, ${diffLines} lines)` };
}

// ---- macOS caffeinate lifecycle (per-run sleep prevention bound to server PID) ----
const CAFFEINATE_BIN = "/usr/bin/caffeinate";
const SAFE_RUN_ID_RE = /^[A-Za-z0-9._-]+$/;

function isCaffeinateProcess(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    const out = execFileSync("/bin/ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
    return /\bcaffeinate$/.test(out.trim());
  } catch {
    return false;
  }
}

export function startRunCaffeinate(harnessHome, runId, opts = {}) {
  const platform = opts.platform ?? process.platform;
  if (platform !== "darwin") return null;
  if (typeof runId !== "string" || !SAFE_RUN_ID_RE.test(runId)) return null;
  const hasBin = opts.hasBin ? opts.hasBin(CAFFEINATE_BIN) : existsSync(CAFFEINATE_BIN);
  if (!hasBin) return null;
  const serverPid = opts.serverPid ?? process.pid;
  const checkPid = opts.isCaffeinatePid ?? isCaffeinateProcess;
  const dir = join(harnessHome, "caffeinate");
  const file = join(dir, `${runId}.json`);
  if (existsSync(file)) {
    try {
      const prev = JSON.parse(readFileSync(file, "utf8"));
      if (prev && prev.serverPid === serverPid && checkPid(prev.pid)) return prev.pid;
    } catch {}
  }
  const spawner = opts.spawn ?? spawn;
  const child = spawner(CAFFEINATE_BIN, ["-ims", "-w", String(serverPid)], { detached: true, stdio: "ignore" });
  child?.on?.("error", () => {});
  child?.unref?.();
  if (!child?.pid) return null;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${JSON.stringify({ pid: child.pid, serverPid, startedAt: new Date().toISOString() })}\n`);
  return child.pid;
}

export function stopRunCaffeinate(harnessHome, runId, opts = {}) {
  if (typeof runId !== "string" || !SAFE_RUN_ID_RE.test(runId)) return false;
  const file = join(harnessHome, "caffeinate", `${runId}.json`);
  if (!existsSync(file)) return false;
  const checkPid = opts.isCaffeinatePid ?? isCaffeinateProcess;
  const killPid = opts.killPid ?? ((p) => process.kill(p, "SIGTERM"));
  try {
    const prev = JSON.parse(readFileSync(file, "utf8"));
    if (prev && checkPid(prev.pid)) {
      try { killPid(prev.pid); } catch {}
    }
  } catch {}
  rmSync(file, { force: true });
  return true;
}

export function reconcileRunCaffeinate(harnessHome, awakeRunIds, opts = {}) {
  const awakeSet = awakeRunIds instanceof Set ? awakeRunIds : new Set(awakeRunIds ?? []);
  const dir = join(harnessHome, "caffeinate");
  if (existsSync(dir)) {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -5);
      if (!awakeSet.has(id)) stopRunCaffeinate(harnessHome, id, opts);
    }
  }
  for (const id of awakeSet) startRunCaffeinate(harnessHome, id, opts);
}

// ---- Outbox staleness filter (drops resolved ask/pause notices instead of waking orchestrators late) ----
const ASK_TEXT_RE = /^Harness run ([a-f0-9]+) is waiting for the owner:/i;
const PAUSE_TEXT_RE = /^Harness run ([a-f0-9]+) paused:/i;

export function shouldDropOutboxEntry(entry, state = {}) {
  const text = String(entry?.text ?? "");
  let kind = entry?.kind ?? null;
  let runId = entry?.runId ?? null;
  if (!kind || !runId) {
    const askMatch = ASK_TEXT_RE.exec(text);
    const pauseMatch = PAUSE_TEXT_RE.exec(text);
    if (askMatch) {
      kind = kind ?? "ask";
      runId = runId ?? askMatch[1];
    } else if (pauseMatch) {
      kind = kind ?? "pause";
      runId = runId ?? pauseMatch[1];
    }
  }
  if (kind === "ask" && runId) {
    if (!Array.isArray(state.openQuestions)) {
      return { drop: false, defer: false, reason: "questions unavailable" };
    }
    const isOpen = entry?.wait
      ? state.openQuestions.some((q) => q.runId === runId && q.name === entry.wait)
      : entry?.waitPrefix
        ? state.openQuestions.some((q) => q.runId === runId && (q.name === entry.waitPrefix || q.name.startsWith(`${entry.waitPrefix}-`)))
        : state.openQuestions.some((q) => q.runId === runId);
    if (isOpen) return { drop: false, defer: false, reason: "" };
    const minAgeMs = state.minAgeMs ?? 30_000;
    const now = state.now ?? Date.now();
    const queuedMs = entry?.queuedAt ? Date.parse(entry.queuedAt) : NaN;
    if (Number.isFinite(queuedMs) && now - queuedMs < minAgeMs) {
      return { drop: false, defer: true, reason: "ask may still be opening" };
    }
    return { drop: true, defer: false, reason: `question already resolved for run ${runId}` };
  }
  if (kind === "pause" && runId) {
    if (state.pausedRunIds instanceof Set && !state.pausedRunIds.has(runId)) {
      return { drop: true, defer: false, reason: `run ${runId} is no longer paused` };
    }
  }
  return { drop: false, defer: false, reason: "" };
}

// ---- Stale base-branch check helpers (used only with explicit owner approval) ----
const MISSING_SCRIPT_RE = /ERR_PNPM_NO_SCRIPT|\bMissing script:\s*"?[\w:-]+"?/i;
const SCRIPT_CTX_RE = /\b(?:script|check|missing|package\.json|ERR_PNPM_NO_SCRIPT)\b/i;
const SINGLE_PKG_SCRIPT_RE = /^(?:pnpm|npm)\s+(?:run\s+)?([A-Za-z0-9_:-]+)$/;
const NAMESPACED_PKG_CHECK_RE = /^(?:pnpm|npm)\s+(?:run\s+)?([A-Za-z0-9_-]+:[A-Za-z0-9_:-]+)$/;
const DIR_SCOPED_CMD_RE = /\bcd\s|(?:^|\s)(?:--dir|--directory|-C)(?:=|\s)/;
const UNMATCHED_DIR_CMD_RE = /\bcd\s+[^;&|\n`"'()]+(?:&&|;)[^;&|\n`"'()]*/g;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const checkTokenRe = (token, flags = "") =>
  new RegExp(`(?<![A-Za-z0-9_:-])${escapeRe(token)}(?![A-Za-z0-9_:-])`, flags);

export function isMissingScriptFailure(result) {
  if (!result || result.exitCode === 0) return false;
  const cmd = String(result.command ?? "").trim();
  const m = SINGLE_PKG_SCRIPT_RE.exec(cmd);
  if (!m) return false;
  const out = String(result.output ?? "");
  return MISSING_SCRIPT_RE.test(out) && checkTokenRe(m[1], "").test(out);
}

export function findIgnoredCheckCommands(activeChecks = [], item = {}) {
  const haystack = `${item?.summary ?? ""}\n${item?.why ?? ""}`;
  if (!haystack.trim()) return [];
  const unique = [];
  for (const raw of Array.isArray(activeChecks) ? activeChecks : []) {
    const cmd = String(raw ?? "").trim();
    if (cmd && !unique.includes(cmd)) unique.push(cmd);
  }
  const dirScoped = unique.filter((cmd) => DIR_SCOPED_CMD_RE.test(cmd)).sort((a, b) => b.length - a.length);
  const rootScoped = unique.filter((cmd) => !DIR_SCOPED_CMD_RE.test(cmd)).sort((a, b) => b.length - a.length);
  const matched = new Set();
  let remaining = haystack;
  // Pass 1: match directory-scoped active commands longest-first (case-sensitive) and mask matched spans.
  for (const cmd of dirScoped) {
    const re = checkTokenRe(cmd, "g");
    if (re.test(remaining)) {
      matched.add(cmd);
      remaining = remaining.replace(re, "\0");
    }
  }
  // Pass 2: mask unmatched directory-prefixed commands so `cd frontend; pnpm run test:ext` never hits root.
  remaining = remaining.replace(UNMATCHED_DIR_CMD_RE, "\0");
  // Pass 3: match root active commands longest-first (case-sensitive) and mask matched spans.
  for (const cmd of rootScoped) {
    const re = checkTokenRe(cmd, "g");
    if (re.test(remaining)) {
      matched.add(cmd);
      remaining = remaining.replace(re, "\0");
    }
  }
  // Pass 4: match colon-namespaced script aliases case-sensitively when script context is present.
  if (SCRIPT_CTX_RE.test(haystack)) {
    for (const cmd of rootScoped) {
      if (matched.has(cmd)) continue;
      const ns = NAMESPACED_PKG_CHECK_RE.exec(cmd);
      if (ns && checkTokenRe(ns[1], "").test(remaining)) {
        matched.add(cmd);
      }
    }
  }
  return unique.filter((cmd) => matched.has(cmd));
}
