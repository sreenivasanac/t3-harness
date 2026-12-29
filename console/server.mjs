#!/usr/bin/env node
// Harness Console: a local page for the T3 Code harness workflow.
//   - answers workflow questions (with real multi-select), starts runs, edits harness settings and prompts
//   - opens plan + mockup reviews in Plannotator (inline comments, pinned notes) and sends the result to the run
// It only talks to this machine: the `t3` CLI, files under ~/.t3/harness and the project's .t3 folder, and
// T3's own database (read-only, for the project list). Bound to 127.0.0.1 and guarded by a token cookie.
import http from "node:http";
import { execFile, spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  ROLES, OPTIONAL_ROLES, ROLE_FALLBACK, RUNTIME_MODES, STAGES, NEW_STAGES, LIMITS, PROMPTS, DESIGN_IN, WORKFLOW_STEPS,
  merge, diff, validateConfig, validateProfile, validName, fromPlannotator, parseGateOutput, isInside, clip,
  EFFORT_OPTION, stepRole, effortOf, mergeChain, mergeRoles, roleIn,
} from "./public/shared.mjs";

// ---- configuration (everything tunable in one place) ----
const PORT = Number(process.env.HARNESS_CONSOLE_PORT ?? 4317);
const HOST = "127.0.0.1";
const T3_HOME = process.env.T3CODE_HOME ?? join(homedir(), ".t3");
const HARNESS_HOME = process.env.T3_HARNESS_HOME ?? join(T3_HOME, "harness");
const T3_BIN = process.env.T3_BIN ?? "t3";
const PLANNOTATOR_BIN = process.env.PLANNOTATOR_BIN ?? "plannotator";
const WORKFLOW = "harness";
const TOKEN_FILE = join(HARNESS_HOME, "console-token");
const EXTRA_PROJECTS_FILE = join(HARNESS_HOME, "console-projects.json"); // folders typed by hand
// Plannotator reviews that were open, so a restart (sleep, launchd, a crash) reopens them with their drafts.
const OPEN_REVIEWS_FILE = join(HARNESS_HOME, "console-reviews.json");
const DEFAULT_PROFILE = "default"; // same as workflow/harness.ts
const CONSOLE_URL_FILE = join(HARNESS_HOME, "console-url");
const TAILSCALE_ON = process.env.HARNESS_TAILSCALE !== "0";
// Set by the launchd service: the log is a file, so the start line leaves out the token.
const AS_SERVICE = process.env.HARNESS_CONSOLE_SERVICE === "1";
const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), "public");
const MAX_BODY = 2 * 1024 * 1024;
const MAX_REVIEW_FILES = 40;
const RUN_CONFIG_FILE = "config.json"; // a run's roles and modes, written by the workflow's setup step
// Plannotator runs with sharing, telemetry, the web reader and its AI helper turned off: nothing leaves the machine.
// Keep PLANNOTATOR_REMOTE=0 only when Tailscale publishing is disabled.
const PLANNOTATOR_ENV = {
  ...(TAILSCALE_ON ? {} : { PLANNOTATOR_REMOTE: "0" }),
  PLANNOTATOR_BROWSER: "none", PLANNOTATOR_SHARE: "disabled", PLANNOTATOR_AI: "disabled",
  PLANNOTATOR_JINA: "0", NO_ANON_PING: "1", DO_NOT_TRACK: "1",
};

function detectPublicBaseUrl() {
  const fromEnv = (process.env.HARNESS_CONSOLE_URL ?? "").trim();
  if (fromEnv) { try { return new URL(fromEnv).origin; } catch {} }
  try {
    if (existsSync(CONSOLE_URL_FILE)) {
      const text = readFileSync(CONSOLE_URL_FILE, "utf8").trim();
      if (text) return new URL(text).origin;
    }
  } catch {}
  return null;
}
const PUBLIC_BASE = detectPublicBaseUrl();
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
if (PUBLIC_BASE) {
  try {
    const u = new URL(PUBLIC_BASE);
    ALLOWED_HOSTS.add(u.host);
    ALLOWED_HOSTS.add(u.hostname);
  } catch {}
}

const run = promisify(execFile);
const t3 = async (args) => (await run(T3_BIN, args, { maxBuffer: 32 * 1024 * 1024 })).stdout;
const t3json = async (args) => JSON.parse(await t3([...args, "--json"]));
const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {});
const writeJson = (p, v) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(v, null, 2) + "\n"); };

class Fail extends Error { constructor(status, message) { super(message); this.status = status; } }
const need = (cond, message, status = 400) => { if (!cond) throw new Fail(status, message); };

// ---- token ----
function loadToken() {
  mkdirSync(HARNESS_HOME, { recursive: true });
  if (!existsSync(TOKEN_FILE)) writeFileSync(TOKEN_FILE, randomBytes(24).toString("hex") + "\n", { mode: 0o600 });
  chmodSync(TOKEN_FILE, 0o600);
  return readFileSync(TOKEN_FILE, "utf8").trim();
}
const TOKEN = loadToken();
const tokenOk = (given) => {
  const a = Buffer.from(String(given ?? "")), b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
};

// ---- T3 data ----
// Projects come from T3's database, opened read-only. If that fails (schema change, no database) the
// Console still works: the person types a folder path instead of picking a project.
async function listProjects() {
  const fromT3 = await t3Projects();
  const known = new Set(fromT3.map((p) => p.path));
  const extra = extraProjects().filter((p) => !known.has(p) && existsSync(p)).map((p) => ({ id: null, title: basename(p), path: p }));
  return [...fromT3, ...extra];
}
// Folders the person typed instead of picking. Remembered so their runs' files stay readable when the
// database cannot be read.
const extraProjects = () => { try { const v = readJson(EXTRA_PROJECTS_FILE); return Array.isArray(v) ? v.filter((p) => typeof p === "string") : []; } catch { return []; } };
function rememberProject(path) {
  const all = extraProjects();
  if (!all.includes(path)) writeJson(EXTRA_PROJECTS_FILE, [...all, path]);
}
async function t3Projects() {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(T3_HOME, "userdata", "statev2.sqlite"), { readOnly: true });
    try {
      return db.prepare(
        "select project_id as id, title, workspace_root as path from projection_projects where deleted_at is null and archived_at is null order by updated_at desc",
      ).all().filter((p) => existsSync(p.path));
    } finally { db.close(); }
  } catch { return []; }
}

function listProviders() {
  const out = [];
  const dir = join(T3_HOME, "caches");
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    if (!f.endsWith(".json")) continue;
    try {
      const c = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (!c.instanceId || !Array.isArray(c.models) || c.enabled === false || c.installed === false) continue;
      out.push({
        instanceId: c.instanceId, name: c.displayName ?? c.instanceId, status: c.status ?? null,
        models: c.models.map((m) => ({
          slug: m.slug, name: m.name ?? m.slug,
          options: (m.capabilities?.optionDescriptors ?? []).filter((o) => o.type === "select").map((o) => ({
            id: o.id, label: o.label, values: o.options.map((v) => ({ id: v.id, label: v.label })),
            default: o.options.find((v) => v.isDefault)?.id ?? null,
          })),
        })),
      });
    } catch {}
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// ---- harness and model-profile files ----
// kind "harnesses" (presets) or "models" (model profiles); both follow "inherits" like workflow/harness.ts loadChain().
const KIND_LABEL = { harnesses: "harness", models: "model profile" };
const chainFile = (kind, name) => join(HARNESS_HOME, kind, `${name}.json`);
const chainNames = (kind) => {
  const dir = join(HARNESS_HOME, kind);
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort() : [];
};
function loadChain(kind, name, seen = []) {
  need(!seen.includes(name), `${KIND_LABEL[kind]} "inherits" loop: ${[...seen, name].join(" > ")}`);
  need(existsSync(chainFile(kind, name)), `no ${KIND_LABEL[kind]} named "${name}"`, 404);
  const own = readJson(chainFile(kind, name));
  return own.inherits ? mergeChain(loadChain(kind, own.inherits, [...seen, name]), own) : own;
}
const harnessFile = (name) => chainFile("harnesses", name);
const harnessNames = () => chainNames("harnesses");
const loadHarness = (name) => loadChain("harnesses", name);
const profileNames = () => chainNames("models");
const loadProfile = (name) => loadChain("models", name);

// Saves `effective` as the difference from its parent, so a child keeps following its parent where it does not differ.
// Refuses an unknown parent and an "inherits" loop before anything is written.
function saveChain(kind, b, validate) {
  need(validName(b.name), "name: lowercase letters, digits and dashes");
  const error = validate(b.effective ?? {});
  need(!error, error);
  const inherits = b.inherits || null;
  need(!(b.create && existsSync(chainFile(kind, b.name))), `a ${KIND_LABEL[kind]} named "${b.name}" already exists`);
  if (inherits) {
    need(validName(inherits) && inherits !== b.name && existsSync(chainFile(kind, inherits)), `unknown parent ${KIND_LABEL[kind]}`);
    // Walk up from the parent: reaching this file again would be a loop, and the file must not be written.
    for (let up = inherits, seen = new Set(); up; up = readJson(chainFile(kind, up)).inherits) {
      need(up !== b.name && !seen.has(up), `"${b.name}" cannot follow "${inherits}": that would be a loop`);
      seen.add(up);
    }
  }
  const { description: _d, inherits: _i, ...effective } = b.effective;
  const own = inherits ? diff(loadChain(kind, inherits), effective) : effective;
  writeJson(chainFile(kind, b.name), { ...(b.description ? { description: String(b.description) } : {}), ...(inherits ? { inherits } : {}), ...own });
  return { saved: b.name };
}
// A harness or project setting may name only a profile that exists.
const knownProfile = (cfg) => need(cfg.models === undefined || profileNames().includes(cfg.models), `no model profile named "${cfg.models}"`);
const projectFile = (project) => join(project, ".t3", "harness.json");

async function projectPath(input) {
  need(typeof input === "string" && input.trim(), "choose a project");
  const p = resolve(input.trim().replace(/^~(?=\/|$)/, homedir()));
  need(existsSync(p) && statSync(p).isDirectory(), `folder not found: ${p}`);
  if (!(await t3Projects()).some((x) => x.path === p)) rememberProject(p);
  return p;
}

// The config a run in `project` would use, plus where each part comes from.
function projectConfig(project) {
  const local = readJson(projectFile(project));
  const { harness = "full", ...overrides } = local;
  // named: the project file names a harness, so a run skips triage; otherwise New run offers triage first.
  return { harness, named: !!local.harness, overrides, effective: merge(loadHarness(harness), overrides) };
}

// ---- follow-ups ----
const followUpsFile = (project) => join(project, ".t3", "harness", "follow-ups.json");
function readFollowUps(project) {
  try { const v = readJson(followUpsFile(project)); return Array.isArray(v) ? v.filter((it) => it && typeof it.summary === "string") : []; } catch { return []; }
}

// ---- prompts ----
const promptFile = (name, project) =>
  project ? join(project, ".t3", "harness", "prompts", `${name}.md`) : join(HARNESS_HOME, "prompts", `${name}.md`);
function readPrompts(project) {
  return PROMPTS.map((name) => {
    const global = existsSync(promptFile(name)) ? readFileSync(promptFile(name), "utf8") : "";
    const over = project && existsSync(promptFile(name, project)) ? readFileSync(promptFile(name, project), "utf8") : null;
    return { name, text: over ?? global, overridden: over !== null, global };
  });
}

// ---- questions and reviews ----
const reviews = new Map(); // "runId:name" -> { url, status, files, error }
// T3 can keep listing a question for a few seconds after it is answered (until the run's next step starts).
// Answered ones are left out of the inbox for a while so nobody answers twice.
const ANSWERED_HIDE_MS = 120000;
const answeredAt = new Map(); // "runId:name" -> time sent
// Open Plannotator processes, stopped when the Console stops so none is left running.
const children = new Set();
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { for (const c of children) c.kill(); process.exit(0); });

// Open reviews on disk: { runId, name, files }. An entry lives from "session ready" until Plannotator ends,
// so a Console that stops mid-review (sleep, restart) finds it at the next start and reopens it.
const savedReviews = () => { try { const v = readJson(OPEN_REVIEWS_FILE); return Array.isArray(v) ? v.filter((r) => r?.runId && r?.name) : []; } catch { return []; } };
const keepReview = (runId, name, files) => writeJson(OPEN_REVIEWS_FILE, [...savedReviews().filter((r) => r.runId !== runId || r.name !== name), { runId, name, files }]);
const dropReview = (runId, name) => writeJson(OPEN_REVIEWS_FILE, savedReviews().filter((r) => r.runId !== runId || r.name !== name));
// Reopens each saved review whose question is still open; Plannotator offers its saved drafts back when the
// same files reopen. T3 may not be up yet right after login, so the question list is retried for a while.
const RESTORE_TRIES = 20, RESTORE_WAIT_MS = 30000;
async function restoreReviews(left = RESTORE_TRIES) {
  const saved = savedReviews();
  if (!saved.length) return;
  let questions;
  try { questions = await t3json(["workflow", "questions"]); }
  catch { if (left > 1) setTimeout(() => restoreReviews(left - 1), RESTORE_WAIT_MS).unref(); return; }
  for (const r of saved) {
    if (!questions.some((q) => q.runId === r.runId && q.name === r.name)) { dropReview(r.runId, r.name); continue; }
    startReview(r.runId, r.name).catch((e) => console.error(`Could not reopen the review of ${r.name}: ${e.message}`));
  }
}

// A run's project and files, found by looking for its folder in the known projects.
// (`t3 workflow show` cuts long step results short, so the setup step's result cannot be parsed.)
async function runPlace(runId) {
  for (const p of await listProjects()) {
    const artifacts = join(p.path, ".t3", "harness", "runs", runId);
    if (existsSync(artifacts)) return { project: p.path, artifacts };
  }
  return { project: null, artifacts: null };
}

// Roots a browser may read files from: the run folders of known projects (plans, mockups, test reports).
async function fileRoots() {
  const roots = [];
  for (const p of await listProjects()) {
    const dir = join(p.path, ".t3", "harness", "runs");
    if (existsSync(dir)) roots.push(realpathSync(dir));
  }
  return roots;
}

// The files of a run a person would open: plans, the mockup index, review notes and test reports.
function runFiles(artifacts) {
  if (!artifacts || !existsSync(artifacts)) return [];
  const out = [];
  for (const f of readdirSync(artifacts).sort()) {
    if (/^(plan-v\d+|notes-.+|pr-description|decided-for-you)\.md$/.test(f) || /^plancheck-v\d+\.json$/.test(f)) out.push({ label: f, path: join(artifacts, f) });
    else if (f === "design" && existsSync(join(artifacts, f, "index.html"))) out.push({ label: "mockups", path: join(artifacts, f, "index.html") });
    else if (f === "visuals") {
      for (const m of readdirSync(join(artifacts, f)).sort()) {
        if (/\.(html|svg|png|jpe?g)$/i.test(m)) out.push({ label: `visuals/${m}`, path: join(artifacts, f, m) });
      }
    }
    else if (/^test-\d+$/.test(f)) {
      if (existsSync(join(artifacts, f, "report.md"))) out.push({ label: `${f} report`, path: join(artifacts, f, "report.md") });
      for (const m of readdirSync(join(artifacts, f)).sort()) {
        if (/\.(mp4|webm|png|m4a)$/i.test(m)) out.push({ label: `${f}/${m}`, path: join(artifacts, f, m) });
      }
    }
  }
  return out;
}

// A thread link reaches the page only as an http(s) URL.
const webLink = (s) => { try { return ["http:", "https:"].includes(new URL(s).protocol) ? s : null; } catch { return null; } };

// Display name and effort label from T3's provider lists; the raw slug and value when T3 no longer lists them.
function modelLabel(providers, instanceId, slug, role) {
  const m = providers.find((p) => p.instanceId === instanceId)?.models.find((x) => x.slug === slug) ?? providers.flatMap((p) => p.models).find((x) => x.slug === slug);
  const effort = effortOf(role);
  const label = effort && m?.options.find((o) => EFFORT_OPTION.test(o.id))?.values.find((v) => v.id === effort)?.label;
  return { slug, name: m?.name ?? slug, effort: effort ? label ?? effort : null };
}

// Each step of a run with its model, permission mode and thread. A thread that still exists is the truth;
// a removed one falls back to the run's recorded config.json. `recorded` and `threads` let the page say why
// a value is missing ("none": no project or no agent steps, so threads were not read).
async function runSteps(steps, artifacts, project) {
  let record = null;
  try { record = JSON.parse(readFileSync(join(artifacts, RUN_CONFIG_FILE), "utf8")); } catch {}
  let threads = "none", byId = new Map();
  if (project && steps.some((s) => s.kind === "agent")) {
    try { byId = new Map((await t3json(["thread", "list", "--project", project])).map((t) => [t.threadId, t])); threads = "ok"; }
    catch { threads = "unavailable"; }
  }
  const providers = listProviders();
  const model = (instanceId, slug, role) => modelLabel(providers, instanceId, slug, role);
  return {
    recorded: !!record, threads,
    steps: steps.map(({ name, kind, status, detail, startedAt = null, endedAt = null, threadId, environmentId }) => {
      const base = { name, kind, status, detail, startedAt, endedAt, model: null, mode: null, thread: null, link: null };
      if (kind !== "agent") return base;
      // explore and clarify ran in the person's own thread, not with the explore role.
      const roles = record?.exploreThread && ["explore", "clarify"].includes(name) ? null : stepRole(name);
      const roleName = roles?.find((r) => record?.roles?.[r]);
      const role = roleName ? record.roles[roleName] : null;
      const recorded = role ? { model: model(role.instanceId, role.model, role), mode: roles.map((r) => record.runtimeModes?.[r]).find(Boolean) ?? "auto" } : {};
      if (environmentId) return { ...base, ...recorded, thread: "remote" };
      const t = byId.get(threadId);
      if (t) return { ...base, model: model(t.providerInstanceId, t.model, role?.model === t.model ? role : null), mode: t.runtimeMode ?? null, thread: "open", link: webLink(t.link) };
      return { ...base, ...recorded, thread: threads === "ok" ? "removed" : null };
    }),
  };
}

async function inbox() {
  const [questions, runs] = await Promise.all([t3json(["workflow", "questions"]), t3json(["workflow", "list"])]);
  // Questions from every workflow are shown: any workflow's choice question can be answered here.
  const titles = new Map(runs.map((r) => [r.runId, r.title]));
  const open = questions.filter((q) => Date.now() - (answeredAt.get(`${q.runId}:${q.name}`) ?? 0) > ANSWERED_HIDE_MS);
  return open.map((q) => ({ ...q, runTitle: titles.get(q.runId) ?? q.runId, review: reviews.get(`${q.runId}:${q.name}`) ?? null }));
}

async function answer(runId, name, value) {
  need(/^[a-f0-9]{16,64}$/.test(runId ?? ""), "bad run id");
  need(typeof name === "string" && /^[\w.-]{1,80}$/.test(name), "bad question name");
  need(value && typeof value.choice === "string" && value.choice, "an answer needs a choice");
  const payload = value.reason ? { choice: value.choice, reason: String(value.reason) } : { choice: value.choice };
  await t3(["workflow", "signal", JSON.stringify(payload), "--run", runId, "--wait", name]);
  answeredAt.set(`${runId}:${name}`, Date.now());
  return payload;
}

// Opens the plan (and mockups) of an approval question in Plannotator. When the person decides there,
// the decision becomes the question's answer: Approve, or Revise with the inline notes as the reason.
const startingReviews = new Map(); // "runId:name" -> promise, so two requests at once share one Plannotator
function startReview(runId, name) {
  const key = `${runId}:${name}`;
  const open = reviews.get(key);
  if (open?.status === "open") return Promise.resolve(open);
  if (!startingReviews.has(key)) startingReviews.set(key, openReview(runId, name, key).finally(() => startingReviews.delete(key)));
  return startingReviews.get(key);
}
async function openReview(runId, name, key) {
  const question = (await t3json(["workflow", "questions"])).find((q) => q.runId === runId && q.name === name);
  need(question, "that question is no longer open", 404);
  const data = question.request?.data ?? {};
  need(data.plan && existsSync(data.plan), "this question has no plan file to review");
  const roots = await fileRoots();
  const files = [data.plan];
  if (data.mockups && existsSync(data.mockups)) {
    const dir = dirname(data.mockups);
    files.push(...readdirSync(dir).filter((f) => f.endsWith(".html") && f !== "index.html").sort().map((f) => join(dir, f)));
  }
  const safe = files.filter((f) => isInside(realpathSync(f), roots)).slice(0, MAX_REVIEW_FILES);
  need(safe.length > 0 && safe[0] === data.plan, "the plan is outside the project's run folder", 403);

  const review = { status: "starting", url: null, files: safe.length, error: null };
  reviews.set(key, review);
  const startAnnotate = (withTailscale) => new Promise((ok, fail) => {
    const annotateArgs = ["annotate", ...safe, "--gate", "--json", ...(withTailscale ? ["--tailscale"] : []), "--title", `${name}: plan${safe.length > 1 ? " and mockups" : ""}`];
    const child = spawn(PLANNOTATOR_BIN, annotateArgs, {
      env: { ...process.env, ...PLANNOTATOR_ENV }, stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let started = false;
    let settled = false;
    let timer;
    const settle = (fn, arg) => { if (settled) return; settled = true; clearTimeout(timer); fn(arg); };
    const seen = (chunk) => {
      const text = String(chunk);
      const urls = [...text.matchAll(/session ready:\s*(https?:\/\/\S+)/gi)].map((m) => m[1]);
      const tsUrl = [...text.matchAll(/(https:\/\/[^\s]+ts\.net(?::\d+)?\S*)/gi)].map((m) => m[1])[0];
      const picked = tsUrl ?? urls.find((u) => u.startsWith("https://")) ?? urls[0];
      if (picked && !started) {
        started = true;
        review.url = picked;
        review.status = "open";
        keepReview(runId, name, safe);
        settle(ok, { child, getOut: () => out });
      }
    };
    child.stdout.on("data", (c) => { out += c; seen(c); });
    child.stderr.on("data", seen);
    // Plannotator ending before it is ready (e.g., Tailscale unavailable) can fall back once to loopback.
    child.on("close", (code) => {
      if (started) return;
      if (withTailscale && code !== 0) { settle(ok, { retry: true }); return; }
      review.status = "failed"; review.error = `Plannotator stopped while starting (exit ${code})`;
      settle(fail, new Fail(500, review.error));
    });
    child.on("error", (e) => {
      if (started) return;
      review.status = "failed"; review.error = e.code === "ENOENT" ? "Plannotator is not installed" : e.message;
      settle(fail, new Fail(500, review.error));
    });
    timer = setTimeout(() => {
      if (started || settled) return;
      review.status = "failed"; review.error = "Plannotator did not start in 20 seconds";
      child.kill(); settle(fail, new Fail(504, review.error));
    }, 20000);
    timer.unref();
  });
  let started = await startAnnotate(TAILSCALE_ON);
  if (started.retry) started = await startAnnotate(false);
  const { child, getOut } = started;
  children.add(child);
  child.on("close", async () => {
    children.delete(child);
    dropReview(runId, name); // the review ended (answered, dismissed or crashed): nothing to reopen
    if (review.status === "failed") return;
    const result = parseGateOutput(getOut());
    const value = fromPlannotator(result);
    try {
      if (value?.reason) {
        const notes = join(dirname(data.plan), `notes-${name}.md`);
        writeFileSync(notes, result.feedback);
        value.reason = clip(result.feedback.trim(), notes);
      }
      if (value) { await answer(runId, name, value); review.status = "sent"; review.sent = value.choice; }
      else review.status = "closed"; // dismissed: the question stays open
    } catch (e) { review.status = "failed"; review.error = e.message; }
  });
  return review;
}

// ---- HTTP ----
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".mp4": "video/mp4", ".webm": "video/webm", ".m4a": "audio/mp4", ".md": "text/plain; charset=utf-8", ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8" };

async function body(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; need(size <= MAX_BODY, "request too large", 413); chunks.push(c); }
  try { return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}; } catch { throw new Fail(400, "invalid JSON"); }
}

const routes = {
  "GET /api/state": async () => ({
    projects: await listProjects(), providers: listProviders(), harnesses: harnessNames(), profiles: profileNames(),
    constants: { ROLES, OPTIONAL_ROLES, ROLE_FALLBACK, RUNTIME_MODES, STAGES, NEW_STAGES, LIMITS, PROMPTS, DESIGN_IN, WORKFLOW_STEPS, DEFAULT_PROFILE },
  }),
  "GET /api/inbox": async () => ({ questions: await inbox() }),
  "POST /api/answer": async (_q, b) => ({ sent: await answer(b.runId, b.name, b.value) }),
  "POST /api/review": async (_q, b) => ({ review: await startReview(b.runId, b.name) }),
  "GET /api/runs": async () => ({ runs: (await t3json(["workflow", "list"])).filter((r) => r.workflow === WORKFLOW).slice(0, 40) }),
  "GET /api/run": async (q) => {
    need(/^[a-f0-9]{16,64}$/.test(q.get("id") ?? ""), "bad run id");
    const [shown, place] = await Promise.all([t3json(["workflow", "show", q.get("id")]), runPlace(q.get("id"))]);
    return { run: shown.run, ...(await runSteps(shown.steps, place.artifacts, place.project)), project: place.project, files: runFiles(place.artifacts) };
  },
  "POST /api/cancel": async (_q, b) => { need(/^[a-f0-9]{16,64}$/.test(b.runId ?? ""), "bad run id"); await t3(["workflow", "cancel", b.runId]); return { ok: true }; },
  "POST /api/start": async (_q, b) => {
    const project = await projectPath(b.project);
    need(typeof b.task === "string" && b.task.trim().length >= 3, "describe the task");
    const input = { project, task: b.task.trim() };
    if (b.harness) { need(harnessNames().includes(b.harness), `no harness named "${b.harness}"`); input.harness = b.harness; }
    // A model profile for this run only; left out, the run takes the project's, then the harness's.
    if (b.models) { need(validName(b.models) && profileNames().includes(b.models), `no model profile named "${b.models}"`); input.models = b.models; }
    if (b.baseRef) { need(/^[\w./-]{1,200}$/.test(b.baseRef), "bad branch name"); input.baseRef = b.baseRef; }
    if (b.thread) { need(/^[\w:%.-]{1,300}$/.test(b.thread), "bad thread id"); input.thread = b.thread; }
    // Sent as true or false, so an unticked box turns off a harness's own autopilot setting too.
    if (typeof b.autopilot === "boolean") input.autopilot = b.autopilot;
    if (typeof b.merge === "boolean") input.merge = b.merge;
    if (Array.isArray(b.checks) && b.checks.every((x) => typeof x === "string")) input.checks = b.checks;
    const started = await t3json(["workflow", "start", WORKFLOW, "--input", JSON.stringify(input), "--key", `console-${Date.now()}`]);
    return { run: started.run };
  },
  "GET /api/project": async (q) => {
    const project = await projectPath(q.get("path"));
    let branches = [], current = null, threads = [];
    try {
      branches = (await run("git", ["-C", project, "branch", "--format=%(refname:short)"])).stdout.split("\n").filter(Boolean);
      current = (await run("git", ["-C", project, "rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
    } catch {}
    try {
      threads = (await t3json(["thread", "list", "--project", project])).filter((t) => !String(t.threadId).startsWith("workflow:")).slice(0, 30).map((t) => ({ id: t.threadId, title: t.title }));
    } catch {}
    return { project, branches, current, threads, isGit: current !== null, ...projectConfig(project) };
  },
  // Findings a run found outside its task and the owner saved for later (written by the workflow).
  "GET /api/followups": async (q) => ({ items: readFollowUps(await projectPath(q.get("project"))) }),
  "POST /api/followups/remove": async (_q, b) => {
    const project = await projectPath(b.project);
    const left = readFollowUps(project).filter((it) => it.id !== b.id);
    writeJson(followUpsFile(project), left);
    return { items: left };
  },
  "GET /api/harness": async (q) => {
    const name = q.get("name");
    need(validName(name), "bad harness name");
    const own = readJson(harnessFile(name));
    return { name, inherits: own.inherits ?? null, description: own.description ?? "", effective: loadHarness(name) };
  },
  // Saves a harness as the difference from its parent, so "quick" keeps following "full" where it does not differ.
  "PUT /api/harness": async (_q, b) => saveChain("harnesses", b, (cfg) => { knownProfile(cfg); return validateConfig(cfg); }),
  "GET /api/models": async () => ({
    profiles: profileNames().map((name) => { const own = readJson(chainFile("models", name)); return { name, description: own.description ?? "", inherits: own.inherits ?? null }; }),
  }),
  "GET /api/model": async (q) => {
    const name = q.get("name");
    need(validName(name), "bad model profile name");
    const own = readJson(chainFile("models", name));
    return { name, inherits: own.inherits ?? null, description: own.description ?? "", own, effective: loadProfile(name) };
  },
  // Same as a harness: written as the difference from the parent profile, validated after the merge.
  "PUT /api/model": async (_q, b) => saveChain("models", b, validateProfile),
  "PUT /api/project": async (_q, b) => {
    const project = await projectPath(b.path);
    need(harnessNames().includes(b.harness), `no harness named "${b.harness}"`);
    const error = validateConfig(b.effective ?? {});
    need(!error, error);
    knownProfile(b.effective);
    const { description: _d, inherits: _i, ...effective } = b.effective;
    writeJson(projectFile(project), { harness: b.harness, ...diff(loadHarness(b.harness), effective) });
    return { saved: projectFile(project) };
  },
  // The Workflow page: every step in run order with what a run of this harness (in this project) would use.
  // Files are read on every request, so an edit elsewhere shows on the next load.
  "GET /api/workflow": async (q) => {
    const project = q.get("project") ? await projectPath(q.get("project")) : null;
    const local = project ? readJson(projectFile(project)) : {};
    const harness = q.get("harness") || local.harness || "full";
    need(validName(harness) && harnessNames().includes(harness), `no harness named "${harness}"`);
    const { harness: _h, ...overrides } = local;
    const cfg = merge(loadHarness(harness), overrides);
    const models = cfg.models ?? DEFAULT_PROFILE;
    const profile = loadProfile(models);
    // Same order as setupRun: profile first, harness and project role overrides on top.
    const effective = { roles: mergeRoles(profile.roles, cfg.roles), runtimeModes: { ...(profile.runtimeModes ?? {}), ...(cfg.runtimeModes ?? {}) } };
    const providers = listProviders();
    const prompts = new Map(readPrompts(project).map((p) => [p.name, p]));
    return {
      harness, models, project, designIn: cfg.designIn ?? "html", autopilot: !!cfg.autopilot,
      steps: WORKFLOW_STEPS.map(({ match: _m, ...s }, i) => {
        // With build off (design-doc) the run ends after approval, so every later step is off too.
        const afterBuild = cfg.stages?.build === false && i > WORKFLOW_STEPS.findIndex((x) => x.id === "build");
        const offByDeps = (s.id === "deploy" && (cfg.deploy === false || cfg.merge === false))
          || (s.stage === "merge" && cfg.merge === false)
          || (s.id === "verify" && cfg.stages?.pr === false);
        const on = !afterBuild && (!s.stage || ((cfg.stages?.[s.stage] ?? NEW_STAGES.includes(s.stage)) && !offByDeps));
        const r = s.role ? roleIn(effective, s.role) : null;
        const p = s.prompt ? prompts.get(s.prompt) : null;
        return {
          ...s, on,
          model: r?.role ? { ...modelLabel(providers, r.role.instanceId, r.role.model, r.role), instanceId: r.role.instanceId, from: r.from } : null,
          mode: r ? r.mode : null,
          promptFile: p ? (p.overridden ? promptFile(s.prompt, project) : promptFile(s.prompt)) : null,
          overridden: p?.overridden ?? false,
        };
      }),
    };
  },
  "GET /api/prompts": async (q) => ({ prompts: readPrompts(q.get("project") ? await projectPath(q.get("project")) : null) }),
  "PUT /api/prompt": async (_q, b) => {
    need(PROMPTS.includes(b.name), "unknown prompt");
    need(typeof b.text === "string" && b.text.trim(), "a prompt cannot be empty");
    const file = promptFile(b.name, b.project ? await projectPath(b.project) : null);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, b.text.endsWith("\n") ? b.text : b.text + "\n");
    return { saved: file };
  },
  // Removes a project's override by renaming it, so the text is never lost.
  "POST /api/prompt/reset": async (_q, b) => {
    need(PROMPTS.includes(b.name), "unknown prompt");
    const file = promptFile(b.name, await projectPath(b.project));
    if (existsSync(file)) renameSync(file, `${file}.removed-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    return { ok: true };
  },
};

async function serveFile(res, path, sandbox) {
  const type = TYPES[extname(path).toLowerCase()];
  need(type && existsSync(path), "not found", 404);
  res.writeHead(200, {
    "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff",
    // Run files (mockups) are agent-written HTML: sandboxed so they cannot reach the Console's API or cookie.
    ...(sandbox ? { "content-security-policy": "sandbox allow-scripts; default-src 'self' 'unsafe-inline' data: blob:; media-src 'self' data: blob:" } : { "content-security-policy": "default-src 'self'; frame-src 'self' https: http://localhost:* http://127.0.0.1:*; img-src 'self' data: https:; media-src 'self' data: blob:" }),
  });
  res.end(readFileSync(path));
}

const server = http.createServer(async (req, res) => {
  try {
    // Only this machine or its Tailscale host: reject other Host headers (DNS rebinding) and cross-site writes.
    const host = req.headers.host ?? "";
    need(ALLOWED_HOSTS.has(host), "wrong host", 403);
    const proto = req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
    const url = new URL(req.url, `${proto}://${host}`);
    const cookie = /(?:^|;\s*)hc=([a-f0-9]+)/.exec(req.headers.cookie ?? "")?.[1];

    if (url.searchParams.has("t")) {
      need(tokenOk(url.searchParams.get("t")), "wrong token", 403);
      const secureFlag = proto === "https" ? "; Secure" : "";
      res.writeHead(302, { "set-cookie": `hc=${TOKEN}; HttpOnly; SameSite=Strict${secureFlag}; Path=/; Max-Age=31536000`, location: "/" });
      return res.end();
    }
    if (!tokenOk(cookie)) {
      res.writeHead(401, { "content-type": "text/plain; charset=utf-8" });
      return res.end("Harness Console: open the link that `t3-harness-console` printed (it carries the access token).\n");
    }
    if (req.method !== "GET") {
      const origin = req.headers.origin;
      need(!origin || origin === `http://${host}` || origin === `https://${host}`, "cross-site request refused", 403);
    }

    const route = routes[`${req.method} ${url.pathname}`];
    if (route) {
      const result = await route(url.searchParams, req.method === "GET" ? {} : await body(req));
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      return res.end(JSON.stringify(result));
    }
    if (req.method === "GET" && url.pathname === "/file") {
      const wanted = url.searchParams.get("path") ?? "";
      need(existsSync(wanted), "not found", 404);
      const real = realpathSync(wanted);
      need(isInside(real, await fileRoots()), "that file is outside the projects' run folders", 403);
      return await serveFile(res, real, true);
    }
    if (req.method === "GET") {
      const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      need(/^[\w.-]+$/.test(rel), "not found", 404);
      return await serveFile(res, join(PUBLIC, rel), false);
    }
    throw new Fail(404, "not found");
  } catch (e) {
    const status = e instanceof Fail ? e.status : 500;
    // A failed `t3` call carries its own stderr, which is the useful part for the person.
    const message = e instanceof Fail ? e.message : String(e.stderr || e.message || e).trim().split("\n").slice(-3).join(" ");
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: message }));
  }
});

server.listen(PORT, HOST, () => {
  const showBase = PUBLIC_BASE ?? `http://${HOST}:${PORT}`;
  if (AS_SERVICE) console.log(`Harness Console running on ${showBase} (bound ${HOST}:${PORT}; run t3-harness-console to print the sign-in link)`);
  else {
    console.log(`Harness Console: ${showBase}/?t=${TOKEN}`);
    console.log("Open that link once (in T3's browser panel or any browser); it sets a cookie and the token leaves the address bar.");
  }
  restoreReviews();
});
server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is in use: the Console may already be running. Set HARNESS_CONSOLE_PORT to use another port.` : e.message);
  process.exit(1);
});
