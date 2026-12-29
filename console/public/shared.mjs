// Pure helpers shared by the Console's server and page: no I/O and no Node imports,
// so the browser loads this same file and `node --test console/test.mjs` covers it.

// Roles live in model profiles (~/.t3/harness/models/<name>.json), apart from the harness settings.
export const ROLES = ["triage", "explore", "plan", "planReview", "planReview2", "design", "build", "review", "review2", "polish", "test", "risk", "memory", "reflect"];
// A profile may leave these out: the workflow then uses the fallback role's model (same as workflow/harness.ts).
export const ROLE_FALLBACK = { planReview: "review", polish: "review", risk: "review", review2: "risk", memory: "explore", planReview2: "risk", triage: "explore", reflect: "plan" };
export const OPTIONAL_ROLES = Object.keys(ROLE_FALLBACK);
export const RUNTIME_MODES = ["auto", "auto-accept-edits", "approval-required", "full-access"];
export const STAGES = ["triage", "clarify", "decisions", "planCheck", "planApproval", "design", "build", "simplify", "coderabbit", "polish", "verify", "memory", "pr", "merge", "deploy", "reflect"];
// planCheckers and laterQuestions may be left out (the workflow then uses 1 and 3).
// Stages added after initial presets: an older harness file leaves them out, and the workflow reads that as on.
export const NEW_STAGES = ["triage", "build", "reflect"];
export const LIMITS = ["planVersions", "reviewRounds", "testRounds", "testQuestions", "laterQuestions", "planCheckers"];
const OPTIONAL_LIMITS = ["laterQuestions", "planCheckers"];
export const DESIGN_IN = ["html", "paper"];
export const PROMPTS = ["common", "triage", "explore", "clarify", "plan", "plancheck", "design", "build", "review", "fix", "simplify", "polish", "test", "verify", "coderabbit", "risk", "pr", "mergecheck", "deploy", "learn", "reflect"];
// T3 caps nothing we know of, but a huge reason is unreadable on a question card; the full text is saved beside the plan.
export const MAX_REASON = 20000;

// Same two-level merge as workflow/harness.ts, so the Console shows what a run will use.
export function merge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) {
    const both = v && a[k] && typeof v === "object" && typeof a[k] === "object" && !Array.isArray(v);
    out[k] = both ? { ...a[k], ...v } : v;
  }
  return out;
}

const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

// What to write to a harness (or project) file so that merge(parent, diff) gives `effective`:
// only the keys that differ from the parent, one level deep, like merge().
export function diff(parent, effective) {
  const out = {};
  for (const [k, v] of Object.entries(effective)) {
    const p = parent?.[k];
    if (same(p, v)) continue;
    if (v && p && typeof v === "object" && typeof p === "object" && !Array.isArray(v)) {
      const inner = Object.fromEntries(Object.entries(v).filter(([ik, iv]) => !same(p[ik], iv)));
      if (Object.keys(inner).length) out[k] = inner;
    } else out[k] = v;
  }
  return out;
}

// Rejects a model profile the workflow would fail on. `effective` is the profile after its "inherits" chain.
export function validateProfile(effective) {
  if (effective.allowSameModelCheck !== undefined && typeof effective.allowSameModelCheck !== "boolean") return "allowSameModelCheck must be on or off";
  for (const r of ROLES) {
    const role = effective.roles?.[r];
    if (!role && OPTIONAL_ROLES.includes(r)) continue;
    if (!role?.instanceId || !role?.model) return `step "${r}" needs a provider and a model`;
    if (!Array.isArray(role.options ?? [])) return `step "${r}": options must be a list`;
    const mode = effective.runtimeModes?.[r];
    if (mode !== undefined && !RUNTIME_MODES.includes(mode)) return `step "${r}": unknown permission mode "${mode}"`;
  }
  return null;
}

// Rejects harness settings the workflow would fail on, with a message a person can act on.
// Roles here are optional overrides on top of the profile (one field of one role is enough).
export function validateConfig(cfg) {
  if (cfg.models !== undefined && !validName(cfg.models)) return `model profile "${cfg.models}" is not a valid name`;
  if (cfg.designIn !== undefined && !DESIGN_IN.includes(cfg.designIn)) return `designIn must be one of ${DESIGN_IN.join(", ")}`;
  for (const [r, role] of Object.entries(cfg.roles ?? {})) {
    if (!ROLES.includes(r)) return `unknown step "${r}"`;
    if (role?.options !== undefined && !Array.isArray(role.options)) return `step "${r}": options must be a list`;
  }
  for (const [r, mode] of Object.entries(cfg.runtimeModes ?? {})) if (!RUNTIME_MODES.includes(mode)) return `step "${r}": unknown permission mode "${mode}"`;
  for (const s of Object.keys(cfg.stages ?? {})) if (typeof cfg.stages[s] !== "boolean") return `stage "${s}" must be on or off`;
  if (cfg.autopilot !== undefined && typeof cfg.autopilot !== "boolean") return "autopilot must be on or off";
  if (cfg.allowSameModelCheck !== undefined && typeof cfg.allowSameModelCheck !== "boolean") return "allowSameModelCheck must be on or off";
  if (cfg.deploy !== undefined && typeof cfg.deploy !== "boolean") return "deploy must be on or off";
  if (cfg.merge !== undefined && typeof cfg.merge !== "boolean") return "merge must be on or off";
  if (cfg.checks !== undefined && (!Array.isArray(cfg.checks) || cfg.checks.some((x) => typeof x !== "string"))) return "checks must be a list of commands";
  for (const l of LIMITS) {
    const n = cfg.limits?.[l];
    if (n === undefined && OPTIONAL_LIMITS.includes(l)) continue;
    if (!Number.isInteger(n) || n < 0 || n > 20) return `limit "${l}" must be a whole number from 0 to 20`;
  }
  return null;
}

// Per-role merge: an override of one field of a role keeps the role's other fields.
export function mergeRoles(base = {}, over = {}) {
  const out = { ...base };
  for (const [r, v] of Object.entries(over ?? {})) out[r] = { ...(base[r] ?? {}), ...v };
  return out;
}

export const validName = (s) => typeof s === "string" && /^[a-z0-9][a-z0-9-]{0,40}$/.test(s);

// Turns the Console's form state into the {choice, reason} a workflow question accepts.
// `picked` are option labels; `other` is free text; `multi` says the question allows several;
// `needsText` lists the choices that must come with text (Revise).
export function toAnswer({ picked = [], other = "", multi = false, needsText = [] }) {
  const text = other.trim();
  if (picked.length === 0 && !text) return { error: "Pick an option or write an answer." };
  if (picked.length === 1 && !text) return needsText.includes(picked[0]) ? { error: `Write your notes for "${picked[0]}".` } : { choice: picked[0] };
  if (picked.length === 0) return { choice: "Other", reason: text };
  if (!multi) return { choice: picked[0], reason: text };
  return { choice: "Several", reason: [...picked, ...(text ? [`Also: ${text}`] : [])].join("; ") };
}

// Maps Plannotator's gate result to a workflow answer. `null` means "no answer": leave the question open.
export function fromPlannotator(result) {
  const feedback = typeof result?.feedback === "string" ? result.feedback.trim() : "";
  if (result?.decision === "approved") return feedback ? { choice: "Approve", reason: clip(feedback) } : { choice: "Approve" };
  if (result?.decision === "annotated") return feedback ? { choice: "Revise", reason: clip(feedback) } : null;
  return null;
}

export function clip(text, pointer = "") {
  if (text.length <= MAX_REASON) return text;
  return `${text.slice(0, MAX_REASON)}\n\n[Cut here.${pointer ? ` The full notes are in ${pointer}.` : ""}]`;
}

// The last JSON line with a `decision` in Plannotator's stdout (it also prints banner lines).
export function parseGateOutput(stdout) {
  for (const line of stdout.trim().split("\n").reverse()) {
    try {
      const v = JSON.parse(line);
      if (v && typeof v.decision === "string") return v;
    } catch {}
  }
  return null;
}

// True when the absolute, already-resolved path `file` is one of `roots` or inside one.
export function isInside(file, roots) {
  return roots.some((r) => file === r || file.startsWith(r.endsWith("/") ? r : r + "/"));
}

// ---- run detail ----
// The option id that carries a model's effort: "effort" (Claude), "reasoningEffort" (Codex).
export const EFFORT_OPTION = /effort|reasoning|thought_level/i;

// The roles whose model a workflow step used, in the order the workflow tries them (its newThread(r, fallback)).
// The first role also names the permission mode. Null for a step name the workflow does not produce.
export function stepRole(name) {
  // "build~2" (the same step moved to a stand-in model after a usage limit) and "build!" (its last retry) are build.
  const n = String(name ?? "").replace(/(~\d+|!)$/, "");
  if (n === "triage") return ["triage", "explore"];
  if (n === "explore" || n === "clarify") return ["explore"];
  if (/^plancheck-v\d+-b$/.test(n)) return ["planReview2", "risk", "review"]; // third vendor on design docs
  if (/^plancheck-v\d/.test(n)) return ["planReview", "review"]; // before plan-v: both start with "plan"
  if (/^plan-v\d/.test(n)) return ["plan"];
  if (/^design-v\d/.test(n)) return ["design"];
  if (/^polish-\d/.test(n)) return ["polish", "review"];
  if (["build", "simplify", "coderabbit", "pr", "deploy"].includes(n) || n.startsWith("fix-") || n.startsWith("build-")) return ["build"];
  if (/^review-\d+-b$/.test(n)) return ["review2", "risk", "review"]; // second reviewer on high-risk plans
  if (/^review-(\d|merge)/.test(n)) return ["review"];
  if (n === "risk") return ["risk", "review"];
  if (/^test-\d/.test(n) || n === "verify" || n === "verify-setup") return ["test"];
  if (n === "learn") return ["memory", "explore"];
  return null;
}

// Code steps worth a row of their own. The rest (picking a model, queueing for a slot, noting that the owner is away)
// is bookkeeping between the agents and questions.
const MAIN_CODE_STEPS = ["preflight", "checks-build", "check-merge-sha", "merge"];

// True for a step a person follows a run by: an agent, a question, a wait, or anything that has not simply completed,
// so a failed or stuck bookkeeping step still shows.
export const isMainStep = ({ name, kind, status }) => status !== "completed" || ["agent", "ask", "wait"].includes(kind) || MAIN_CODE_STEPS.includes(name);

// The effort value a harness role sets, or null when it sets none.
export const effortOf = (role) => (Array.isArray(role?.options) ? role.options : []).find((o) => EFFORT_OPTION.test(o?.id ?? ""))?.value ?? null;

// A step's length for people: "under 1 s", "42 s", "3 min 05 s", "1 h 12 min".
export function duration(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return "under 1 s";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

// Opens a run detail: load, draw, then poll while the run is live. Only the newest open may draw or poll, and
// none may once alive() is false (the person left the view), so a slow reply never revives an old detail.
// Everything with side effects is passed in, so the Runs view and the tests share this one sequence.
// draw(id, d) draws the detail and returns update(d) for later replies.
export function openLatest({ load, draw, fail, loading, isLive, alive, startPoll, stopPoll }) {
  let latest = null;
  return async (id) => {
    const mine = {};
    latest = mine; stopPoll(); loading();
    const current = () => latest === mine && alive();
    let d;
    try { d = await load(id); } catch (e) { if (current()) fail(e); return; }
    if (!current()) return;
    const update = draw(id, d);
    if (!isLive(d)) return;
    let busy = false;
    startPoll(async () => {
      if (busy) return;
      busy = true;
      // A failed refresh keeps what is drawn and tries again on the next tick.
      try { const next = await load(id); if (current()) { update(next); if (!isLive(next)) stopPoll(); } } catch {} finally { busy = false; }
    });
  };
}

// ---- model profiles ----
// One step of an "inherits" chain, as workflow/harness.ts loadChain() does it: two-level merge, roles per role.
export const mergeChain = (parent, own) => ({ ...merge(parent, own), roles: mergeRoles(parent?.roles, own?.roles) });

// ---- workflow map ----
// The steps of workflow/harness.ts in the order a run meets them, for the Workflow page.
// stage: the stages key that turns the step off (null: always runs). role: whose model it uses (null: no agent).
// kind: "agent", "ask" (a question for the owner) or "code". `match` is the call site in harness.ts; console/test.mjs
// checks that each one is there and in this order, so a reordered workflow fails the tests instead of drifting.
export const WORKFLOW_STEPS = [
  { id: "triage", label: "Triage: pick the preset", kind: "agent", stage: "triage", role: "triage", prompt: "triage", match: 'maybe("triage"' },
  { id: "preflight", label: "Preflight checks", kind: "code", stage: null, role: null, prompt: null, match: 'step("preflight"' },
  { id: "explore", label: "Explore", kind: "agent", stage: null, role: "explore", prompt: "explore", match: 'must("explore"' },
  { id: "clarify", label: "Clarifying questions", kind: "agent", stage: "clarify", role: "explore", prompt: "clarify", match: 'must("clarify"' },
  { id: "plan", label: "Plan", kind: "agent", stage: null, role: "plan", prompt: "plan", match: 'must("plan-v1"' },
  { id: "decide", label: "Owner decisions", kind: "ask", stage: "decisions", role: null, prompt: null, match: "askOne(`decide-v" },
  { id: "plancheck", label: "Plan check", kind: "agent", stage: "planCheck", role: "planReview", prompt: "plancheck", match: "yield* checkPlan(" },
  { id: "design", label: "Mockups (UI tasks)", kind: "agent", stage: "design", role: "design", prompt: "design", match: "must(`design-v" },
  { id: "approve", label: "Plan approval", kind: "ask", stage: "planApproval", role: null, prompt: null, match: "askOwner(`approve-v" },
  { id: "access-gate", label: "Access & keys gate", kind: "code", stage: "build", role: null, prompt: null, match: 'step("access-gate"' },
  { id: "build", label: "Build", kind: "agent", stage: "build", role: "build", prompt: "build", match: 'must("build"' },
  { id: "simplify", label: "Simplify", kind: "agent", stage: "simplify", role: "build", prompt: "simplify", match: 'maybe("simplify"' },
  { id: "checks", label: "Deterministic project checks", kind: "code", stage: null, role: null, prompt: null, match: 'runChecks("checks-build"' },
  { id: "review", label: "Cross-vendor review, fixed by the builder", kind: "agent", stage: null, role: "review", prompt: "review", match: "reviewer(`review-" },
  { id: "scope", label: "Out-of-scope fixes", kind: "agent", stage: null, role: "build", prompt: "fix", match: 'handleScope("scope"' },
  { id: "coderabbit", label: "CodeRabbit", kind: "agent", stage: "coderabbit", role: "build", prompt: "coderabbit", match: 'maybe("coderabbit"' },
  { id: "polish", label: "UI polish (UI tasks)", kind: "agent", stage: "polish", role: "polish", prompt: "polish", match: 'maybe("polish-1"' },
  { id: "test", label: "Test, fixed by the builder", kind: "agent", stage: null, role: "test", prompt: "test", match: "must(`test-" },
  { id: "risk", label: "Security & risk review", kind: "agent", stage: "pr", role: "risk", prompt: "risk", match: 'maybe("risk"' },
  { id: "pr", label: "Pull request", kind: "agent", stage: "pr", role: "build", prompt: "pr", match: 'must("pr"' },
  { id: "verify", label: "CodeRabbit Verify (PR, web)", kind: "agent", stage: "verify", role: "test", prompt: "verify", match: 'maybe("verify"' },
  { id: "mergecheck", label: "Second opinion on a doubtful merge (at night)", kind: "agent", stage: "merge", role: "review", prompt: "mergecheck", match: 'brief("mergecheck"' },
  { id: "merge", label: "Merge", kind: "code", stage: "merge", role: null, prompt: null, match: 'step("merge"' },
  { id: "deploy", label: "Deploy (web)", kind: "agent", stage: "deploy", role: "build", prompt: "deploy", match: 'maybe("deploy"' },
  { id: "learn", label: "Project memory", kind: "agent", stage: "memory", role: "memory", prompt: "learn", match: 'maybe("learn"' },
  { id: "reflect", label: "Self-reflection on long runs", kind: "agent", stage: "reflect", role: "reflect", prompt: "reflect", match: 'maybe("reflect"' },
];

// The model a role runs with in an effective profile: its own, or its fallback's (workflow's roleOf/modeOf).
export function roleIn(profile, r) {
  const own = profile?.roles?.[r], fb = ROLE_FALLBACK[r];
  return {
    role: own ?? (fb ? roleIn(profile, fb).role : undefined) ?? null,
    mode: profile?.runtimeModes?.[r] ?? (fb ? roleIn(profile, fb).mode : "auto"),
    from: own ? r : fb ? roleIn(profile, fb).from : r,
  };
}
