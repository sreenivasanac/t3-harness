// Which provider accounts are out of quota, and which model stands in for one that is.
// Shared by the harness (harness.ts) and the limit watchdog (limit-watchdog.ts). Calls to the t3 CLI live in t3-cli.mjs. T3 Code loads an imported helper
// once, so install.sh stamps the imports with a hash of the helpers; a changed one then loads without a restart.
//
// Two sources say an account is out:
//   - T3's own usage readings, ~/.t3/caches/<instance>.json -> usageLimits.windows[] (usedPercent, resetsAt):
//     5-hour and weekly windows per account; Claude also has a Fable-only weekly window, and Antigravity keeps
//     separate windows for its Gemini models ("gemini-*") and for the other vendors' models it serves ("3p-*").
//   - limits the harness or the watchdog saw hit, kept in the workflow store as `limits/<instance>/<bucket>`.
//     A newer reading that shows quota wins over such a mark (`disproved`): limits get reset early.
// The stand-in order is ~/.t3/harness/fallbacks.json (the repo's harness/fallbacks.json is the default).
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

// A thread's error text that means a usage or rate limit rather than a crash.
export const LIMIT_PATTERN = /usage limit|rate limit|quota|RESOURCE_EXHAUSTED|limit reached|hit your limit|usage_limit/i;
// Model families that some providers meter in a window of their own (Claude's weekly Fable window).
const FAMILIES = ["fable", "opus", "sonnet", "haiku"];
// When a limit was hit but no window says when it resets.
const DEFAULT_WAIT_MINUTES = 60;
// A window at or above this share counts as the one that was hit when reading its reset time.
const NEAR_FULL = 95;
// A reading must be this much newer than a limit mark to overrule it, so an account that refuses work before its
// reading catches up isn't tried again at once.
const MARK_GRACE_MINUTES = 60;

// The company behind a model, whichever account serves it.
const vendorOf = (model) => (model.startsWith("claude") ? "anthropic" : model.startsWith("gemini") ? "google" : model.startsWith("gpt") ? "openai" : model.split("-")[0]);

// The latest of several times, compared as instants (offsets differ), as UTC ISO text.
const latest = (times) => new Date(Math.max(...times.map((t) => Date.parse(t)))).toISOString();

const isAntigravity = (instanceId) => instanceId.startsWith("antigravity");

// The quota buckets a model draws from on an account. "all" is the account-wide window.
export function bucketsFor(instanceId, model) {
  if (isAntigravity(instanceId)) return [model.startsWith("gemini") ? "gemini" : "3p"];
  const family = FAMILIES.find((f) => model.includes(f));
  return family ? ["all", family] : ["all"];
}

// The bucket a usage window measures, from its id ("gemini-5h", "3p-weekly", "five_hour", "seven_day_fable").
function windowBucket(instanceId, windowId) {
  if (isAntigravity(instanceId)) return windowId.split("-")[0];
  return FAMILIES.find((f) => windowId.includes(f)) ?? "all";
}

// T3's latest reading for an account: { windows: [{ bucket, usedPercent, resetsAt }], checkedAt (ms, or null) }.
// Both come from one read of the file, so a refresh in between can't pair old windows with a new time.
function readReading(t3Home, instanceId) {
  const file = join(t3Home, "caches", `${instanceId}.json`);
  if (!existsSync(file)) return { windows: [], checkedAt: null };
  try {
    const limits = JSON.parse(readFileSync(file, "utf8")).usageLimits ?? {};
    const windows = (limits.windows ?? []).map((w) => ({ bucket: windowBucket(instanceId, w.id), usedPercent: w.usedPercent ?? 0, resetsAt: w.resetsAt ?? null }));
    return { windows, checkedAt: Date.parse(limits.checkedAt ?? "") || null };
  } catch {
    return { windows: [], checkedAt: null };
  }
}

// The usage windows of that reading. Empty when T3 has none.
export const readUsage = (t3Home, instanceId) => readReading(t3Home, instanceId).windows;

// True when T3's reading is well after the mark and shows that bucket with quota (a limit reset early by the
// provider or the owner). Without a window for the bucket, or a time on the mark, the mark stands.
function disproved(mark, bucket, windows, checkedAt) {
  const seenAt = Date.parse(mark.seenAt ?? "");
  if (!checkedAt || !seenAt || checkedAt - seenAt < MARK_GRACE_MINUTES * 60_000) return false;
  const own = windows.filter((w) => w.bucket === bucket);
  return own.length > 0 && own.every((w) => w.usedPercent < NEAR_FULL);
}

// When the account stops being out for this model, as an ISO time, or null when it has quota.
// marks: [{ key: "<instance>/<bucket>", resetAt, seenAt }] from the workflow store.
export function outUntil({ t3Home, instanceId, model, marks = [], now = Date.now() }) {
  const buckets = bucketsFor(instanceId, model);
  const ends = [];
  const { windows, checkedAt } = readReading(t3Home, instanceId);
  for (const m of marks) {
    const [inst, bucket] = m.key.split("/");
    if (inst !== instanceId || !buckets.includes(bucket) || Date.parse(m.resetAt) <= now) continue;
    if (!disproved(m, bucket, windows, checkedAt)) ends.push(m.resetAt);
  }
  for (const w of windows) {
    if (buckets.includes(w.bucket) && w.usedPercent >= 100 && w.resetsAt && Date.parse(w.resetsAt) > now) ends.push(w.resetsAt);
  }
  return ends.length ? latest(ends) : null;
}

// When a model's account is out, or so close to out (a window at NEAR_FULL or more) that a long turn would die
// part-way: the reset time as ISO text, else null. Used after a failed turn whose error didn't name a limit (a
// provider that stalls until the step's timeout instead of reporting its quota).
export function knownOut({ t3Home, instanceId, model, marks = [], now = Date.now() }) {
  const out = outUntil({ t3Home, instanceId, model, marks, now });
  if (out) return out;
  const buckets = bucketsFor(instanceId, model);
  const near = readUsage(t3Home, instanceId).filter((w) => buckets.includes(w.bucket) && w.usedPercent >= NEAR_FULL && w.resetsAt && Date.parse(w.resetsAt) > now);
  return near.length ? latest(near.map((w) => w.resetsAt)) : null;
}

// After a hit: the bucket that ran out and when it resets, from the fullest matching window, else a default wait.
export function hitDetails({ t3Home, instanceId, model, now = Date.now() }) {
  const buckets = bucketsFor(instanceId, model);
  const full = readUsage(t3Home, instanceId)
    .filter((w) => buckets.includes(w.bucket) && w.usedPercent >= NEAR_FULL && w.resetsAt && Date.parse(w.resetsAt) > now)
    .sort((a, b) => b.usedPercent - a.usedPercent || Date.parse(b.resetsAt) - Date.parse(a.resetsAt))[0];
  if (full) return { bucket: full.bucket, resetAt: full.resetsAt };
  return { bucket: buckets.at(-1), resetAt: new Date(now + DEFAULT_WAIT_MINUTES * 60_000).toISOString() };
}

// The option id each provider uses for reasoning effort.
export function effortOptionId(instanceId, model = "") {
  if (instanceId.startsWith("claudeAgent")) return "effort";
  if (instanceId.startsWith("codex")) return "reasoningEffort";
  if (isAntigravity(instanceId)) return "thought_level";
  if (instanceId === "cursor") return String(model).startsWith("gpt-") ? "reasoning" : "reasoning_effort";
  return null;
}

// The effort a model spec asks for (low, medium, high, ...), whatever the provider calls the option.
export function effortOf(spec) {
  const id = spec?.instanceId ? effortOptionId(spec.instanceId, spec.model) : null;
  return spec?.options?.find((o) => o.id === id)?.value ?? null;
}

// A stand-in spec with the effort carried over from the model it replaces, unless the spec names its own.
export function withEffort(spec, effort) {
  if (spec.options?.length || !effort) return { instanceId: spec.instanceId, model: spec.model, ...(spec.options ? { options: spec.options } : {}) };
  const id = effortOptionId(spec.instanceId, spec.model);
  return { instanceId: spec.instanceId, model: spec.model, ...(id ? { options: [{ id, value: effort }] } : {}) };
}

const same = (a, b) => a.instanceId === b.instanceId && a.model === b.model;

export function readFallbacks(harnessHome, repoDefault) {
  for (const file of [join(harnessHome, "fallbacks.json"), repoDefault].filter(Boolean)) {
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  }
  return { byModel: {}, checkers: [], checkerRoles: [] };
}

// Every model the role may run on, in order: its own model, the stand-ins for that model, for a checker role
// (review, test, ...) the checker list, and last the wide pool (`anyModel`), so a step only waits when every
// approved account is out. Duplicates are dropped.
export function candidatesFor(primary, role, fallbacks) {
  const list = [primary, ...(fallbacks.byModel?.[primary.model] ?? [])];
  if ((fallbacks.checkerRoles ?? []).includes(role)) list.push(...(fallbacks.checkers ?? []));
  list.push(...(fallbacks.anyModel ?? []));
  const effort = effortOf(primary);
  const out = [];
  for (const spec of list) {
    const s = spec === primary ? primary : withEffort(spec, effort);
    if (!out.some((o) => same(o, s))) out.push(s);
  }
  return out;
}

// The model to run a step on. `exclude` is never used (the model whose work a checker checks); `avoid` is used only
// when nothing else has quota (other models that helped build or plan it). A model whose account is out is
// skipped, and one that is nearly out (NEAR_FULL) comes after the healthy ones. A stand-in from the vendor whose
// work is checked comes after one from another vendor; the primary is the owner's choice, so it is never moved back
// for that. Returns { model, from, why }, where `from` is the primary when a stand-in was chosen, or null when nothing allowed has quota.
export function pickModel({ primary, role, fallbacks, exclude = [], avoid = [], skip = [], t3Home, marks = [], now = Date.now() }) {
  const reasons = [];
  const usable = [];
  const checkedVendors = [...exclude, ...avoid].map(vendorOf);
  for (const spec of candidatesFor(primary, role, fallbacks)) {
    if (exclude.includes(spec.model)) { reasons.push(`${spec.model} built or planned this`); continue; }
    if (skip.some((s) => same(s, spec))) continue;
    const until = outUntil({ t3Home, instanceId: spec.instanceId, model: spec.model, marks, now });
    if (until) { reasons.push(`${spec.model} on ${spec.instanceId} is out of quota until ${until}`); continue; }
    const helped = avoid.includes(spec.model);
    const near = !!knownOut({ t3Home, instanceId: spec.instanceId, model: spec.model, marks, now });
    const sameVendor = !same(spec, primary) && checkedVendors.includes(vendorOf(spec.model));
    usable.push({ spec, helped, near, tier: (helped ? 4 : 0) + (near ? 2 : 0) + (sameVendor ? 1 : 0) });
  }
  const best = usable.sort((a, b) => a.tier - b.tier)[0];
  if (!best) return null;
  if (best.helped) reasons.push(`${best.spec.model} helped build, plan or review this, but nothing else has quota`);
  else if (best.near) reasons.push(`${best.spec.model} on ${best.spec.instanceId} is nearly out of quota, but nothing better has any`);
  return { model: best.spec, from: same(best.spec, primary) ? null : primary, why: reasons.join("; ") };
}

// A thread's model with its options (effort), from T3's database read-only; null when it can't be read.
export function threadModel(t3Home, threadId) {
  try {
    const safe = String(threadId).replace(/'/g, "''");
    const raw = execFileSync("sqlite3", ["-readonly", "-json", join(t3Home, "userdata", "statev2.sqlite"), `select payload_json from orchestration_v2_projection_threads where thread_id = '${safe}'`], { encoding: "utf8", timeout: 30_000 });
    const sel = raw.trim() ? JSON.parse(JSON.parse(raw)[0].payload_json).modelSelection : null;
    if (!sel?.instanceId || !sel?.model) return null;
    return { instanceId: sel.instanceId, model: sel.model, ...(Array.isArray(sel.options) && sel.options.length ? { options: sel.options.map((o) => ({ id: o.id, value: o.value })) } : {}) };
  } catch {
    return null;
  }
}

// The earliest time one of the role's allowed models gets quota back, or null when every one is excluded.
export function earliestReset({ primary, role, fallbacks, exclude = [], t3Home, marks = [], now = Date.now() }) {
  const times = candidatesFor(primary, role, fallbacks)
    .filter((c) => !exclude.includes(c.model))
    .map((c) => outUntil({ t3Home, instanceId: c.instanceId, model: c.model, marks, now }) ?? new Date(now).toISOString());
  return times.length ? new Date(Math.min(...times.map((t) => Date.parse(t)))).toISOString() : null;
}

export const label = (spec) => `${spec.model} (${spec.instanceId})`;
