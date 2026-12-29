// Run: node --test console/test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { merge, diff, validateConfig, validateProfile, mergeChain, roleIn, WORKFLOW_STEPS, STAGES, ROLES, OPTIONAL_ROLES, ROLE_FALLBACK, PROMPTS, toAnswer, fromPlannotator, parseGateOutput, isInside, clip, MAX_REASON, duration, stepRole, isMainStep, effortOf, openLatest } from "./public/shared.mjs";
import { readFileSync } from "node:fs";

const read = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url)));
const full = read("../harness/harnesses/full.json");
const quick = read("../harness/harnesses/quick.json");
const bug = read("../harness/harnesses/bug.json");
const profiles = Object.fromEntries(["default", "quick", "neon"].map((n) => [n, read(`../harness/models/${n}.json`)]));
// Same as the server's loadChain: follow "inherits" up to the root.
const effectiveProfile = (n) => (profiles[n].inherits ? mergeChain(effectiveProfile(profiles[n].inherits), profiles[n]) : profiles[n]);

test("diff is the inverse of merge", () => {
  const edited = structuredClone(full);
  edited.models = "neon";
  edited.stages.design = false;
  edited.limits.testRounds = 1;
  const d = diff(full, edited);
  assert.deepEqual(Object.keys(d).sort(), ["limits", "models", "stages"]);
  assert.deepEqual(merge(full, d), edited);
  assert.deepEqual(diff(full, full), {});
});

test("the shipped harnesses are valid, a broken one is not", () => {
  assert.equal(validateConfig(full), null);
  assert.equal(validateConfig(mergeChain(full, quick)), null);
  assert.equal(validateConfig(mergeChain(full, bug)), null);
  const mode = structuredClone(full); mode.runtimeModes = { build: "yolo" };
  assert.match(validateConfig(mode), /permission mode/);
  const limit = structuredClone(full); limit.limits.reviewRounds = 21;
  assert.match(validateConfig(limit), /reviewRounds/);
  const name = structuredClone(full); name.models = "Not A Name";
  assert.match(validateConfig(name), /model profile/);
  const design = structuredClone(full); design.designIn = "figma";
  assert.match(validateConfig(design), /designIn/);
  for (const s of STAGES) assert.equal(typeof full.stages[s], "boolean", s);
});

test("new settings validate, and older harness files still pass", () => {
  const old = structuredClone(full); delete old.autopilot; delete old.limits.laterQuestions; delete old.models; delete old.designIn;
  assert.equal(validateConfig(old), null);
  const bad = structuredClone(full); bad.autopilot = "yes";
  assert.match(validateConfig(bad), /autopilot/);
  // A harness may still override one field of a role on top of its profile.
  const over = structuredClone(full); over.roles = { review: { model: "x" } };
  assert.equal(validateConfig(over), null);
  over.roles.nope = {};
  assert.match(validateConfig(over), /nope/);
  const guarded = structuredClone(full); guarded.checks = ["pnpm test"];
  assert.equal(validateConfig(guarded), null);
  const badChecks = structuredClone(full); badChecks.checks = [123];
  assert.match(validateConfig(badChecks), /checks/);
});

test("shipped model profiles are valid after inherits, a broken one is not", () => {
  for (const n of Object.keys(profiles)) assert.equal(validateProfile(effectiveProfile(n)), null, n);
  const q = effectiveProfile("quick");
  assert.equal(q.roles.memory.model, "gemini-4-neon");
  assert.deepEqual(q.roles.plan, profiles.default.roles.plan); // inherited whole
  const bad = structuredClone(profiles.default); bad.roles.test.model = "";
  assert.match(validateProfile(bad), /test/);
  const missing = structuredClone(profiles.default); delete missing.roles.build;
  assert.match(validateProfile(missing), /build/);
  const optional = structuredClone(profiles.default); for (const r of OPTIONAL_ROLES) delete optional.roles[r];
  assert.equal(validateProfile(optional), null);
  const mode = structuredClone(profiles.default); mode.runtimeModes.plan = "yolo";
  assert.match(validateProfile(mode), /permission mode/);
  const sameOk = structuredClone(profiles.neon);
  assert.equal(validateProfile(sameOk), null);
  sameOk.allowSameModelCheck = "yes";
  assert.match(validateProfile(sameOk), /allowSameModelCheck/);
  const cfgSameBad = structuredClone(full); cfgSameBad.allowSameModelCheck = "yes";
  assert.match(validateConfig(cfgSameBad), /allowSameModelCheck/);
  const cfgMergeOk = structuredClone(full); cfgMergeOk.merge = false;
  assert.equal(validateConfig(cfgMergeOk), null);
  const cfgMergeBad = structuredClone(full); cfgMergeBad.merge = "no";
  assert.match(validateConfig(cfgMergeBad), /merge/);
});

test("a profile saved as its diff from the parent merges back to what was edited", () => {
  const parent = effectiveProfile("default");
  const edited = structuredClone(effectiveProfile("neon"));
  edited.roles.test = { instanceId: "claudeAgent", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] };
  edited.roles.review.options = []; // dropping an option must survive the round trip
  edited.runtimeModes.test = "auto";
  const own = diff(parent, edited);
  assert.ok(!("triage" in own.roles) || own.roles.triage.model === "gemini-4-neon");
  assert.ok(!("design" in own.roles) || own.roles.design.model === "gemini-4-neon");
  assert.deepEqual(own.runtimeModes.test, "auto");
  assert.deepEqual(mergeChain(parent, own), edited);
  assert.deepEqual(diff(parent, parent), {});
});

test("an optional role falls back like the workflow's roleOf/modeOf", () => {
  const p = { roles: { review: { model: "r" } }, runtimeModes: { review: "full-access" } };
  assert.deepEqual(roleIn(p, "polish"), { role: { model: "r" }, mode: "full-access", from: "review" });
  assert.deepEqual(roleIn(p, "review"), { role: { model: "r" }, mode: "full-access", from: "review" });
  assert.deepEqual(roleIn({ roles: {} }, "build"), { role: null, mode: "auto", from: "build" });
});

test("the Workflow page's steps match workflow/harness.ts, in order", () => {
  const src = readFileSync(new URL("../workflow/harness.ts", import.meta.url), "utf8");
  let at = src.indexOf('step("setup"');
  assert.ok(at > 0);
  for (const s of WORKFLOW_STEPS) {
    const next = src.indexOf(s.match, at);
    assert.ok(next > at, `"${s.match}" (${s.id}) is missing or out of order in harness.ts`);
    at = next;
    if (s.stage) assert.ok(STAGES.includes(s.stage), s.id);
    if (s.role) assert.ok(ROLES.includes(s.role), s.id);
    if (s.prompt) assert.ok(PROMPTS.includes(s.prompt), s.id);
  }
  // Every stage and every prompt shows up on the page somewhere (common.md is prepended to all).
  for (const st of STAGES) assert.ok(WORKFLOW_STEPS.some((s) => s.stage === st), st);
  for (const p of PROMPTS.filter((p) => p !== "common")) assert.ok(WORKFLOW_STEPS.some((s) => s.prompt === p), p);
});

test("shared constants match the workflow's", () => {
  const src = readFileSync(new URL("../workflow/harness.ts", import.meta.url), "utf8");
  const list = (name) => JSON.parse(new RegExp(`const ${name} = (\\[[^\\]]*\\]);`).exec(src)[1]);
  assert.deepEqual(list("PROMPTS"), PROMPTS);
  for (const r of list("ROLES")) assert.ok(ROLES.includes(r) && !OPTIONAL_ROLES.includes(r), r);
  assert.deepEqual(JSON.parse(/const ROLE_FALLBACK = (\{[^}]*\});/.exec(src)[1].replace(/(\w+):/g, '"$1":')), ROLE_FALLBACK);
});

test("answers", () => {
  assert.deepEqual(toAnswer({ picked: ["A"] }), { choice: "A" });
  assert.deepEqual(toAnswer({ picked: [], other: " mine " }), { choice: "Other", reason: "mine" });
  assert.deepEqual(toAnswer({ picked: ["A", "B"], multi: true }), { choice: "Several", reason: "A; B" });
  assert.deepEqual(toAnswer({ picked: ["A", "B"], other: "C too", multi: true }), { choice: "Several", reason: "A; B; Also: C too" });
  assert.deepEqual(toAnswer({ picked: ["A"], other: "but small", multi: true }), { choice: "Several", reason: "A; Also: but small" });
  assert.deepEqual(toAnswer({ picked: ["Revise"], other: "fix x", needsText: ["Revise"] }), { choice: "Revise", reason: "fix x" });
  assert.ok(toAnswer({ picked: ["Revise"], needsText: ["Revise"] }).error);
  assert.ok(toAnswer({}).error);
});

test("plannotator results", () => {
  const out = 'Files (2): a, b\n\n  Plannotator session ready: http://localhost:1\n{"decision":"annotated","feedback":"# Plan Feedback\\nline 3"}\n';
  assert.deepEqual(fromPlannotator(parseGateOutput(out)), { choice: "Revise", reason: "# Plan Feedback\nline 3" });
  assert.deepEqual(fromPlannotator(parseGateOutput('{"decision":"approved"}')), { choice: "Approve" });
  assert.equal(fromPlannotator(parseGateOutput('{"decision":"dismissed"}')), null);
  assert.equal(fromPlannotator(parseGateOutput("crashed")), null);
  assert.ok(clip("x".repeat(MAX_REASON + 5), "/tmp/n.md").includes("/tmp/n.md"));
});

test("file access stays inside run folders", () => {
  const roots = ["/p/.t3/harness/runs"];
  assert.ok(isInside("/p/.t3/harness/runs/abc/plan-v1.md", roots));
  assert.ok(!isInside("/p/.t3/harness/runs-evil/x", roots));
  assert.ok(!isInside("/p/.env", roots));
});

test("step durations", () => {
  assert.equal(duration(0), "under 1 s");
  assert.equal(duration(999), "under 1 s");
  assert.equal(duration(59_999), "59 s");
  assert.equal(duration(60_000), "1 min 00 s");
  assert.equal(duration(185_000), "3 min 05 s");
  assert.equal(duration(3_599_000), "59 min 59 s");
  assert.equal(duration(3_600_000), "1 h 0 min");
  assert.equal(duration(4_320_000), "1 h 12 min");
  for (const bad of [-1, NaN, null, undefined, "5"]) assert.equal(duration(bad), "—");
});

test("step names map to the roles the workflow used", () => {
  const cases = {
    explore: ["explore"], clarify: ["explore"],
    "plan-v1": ["plan"], "plan-v2": ["plan"], "plan-v1-checked": ["plan"], "plan-v1-decided-2": ["plan"],
    "plancheck-v1": ["planReview", "review"], "plancheck-v2-b": ["planReview2", "risk", "review"], "design-v1": ["design"],
    triage: ["triage", "explore"],
    build: ["build"], "fix-review-1": ["build"], "fix-test-2": ["build"], "fix-scope": ["build"],
    simplify: ["build"], coderabbit: ["build"], pr: ["build"],
    "review-1": ["review"], risk: ["risk", "review"], "test-1": ["test"], "test-1-answered-1": ["test"],
    learn: ["memory", "explore"], "polish-1": ["polish", "review"], "polish-2": ["polish", "review"], "fix-polish": ["build"],
    verify: ["test"], "verify-setup": ["test"], deploy: ["build"], "build-answered-1": ["build"],
    "build~2": ["build"], "review-1~3": ["review"], "test-1!": ["test"], "plan-v1!": ["plan"],
  };
  for (const [name, roles] of Object.entries(cases)) assert.deepEqual(stepRole(name), roles, name);
  for (const name of ["setup", "setup-quick", "triage-pick", "preflight", "approve-v1", "merge", "something-new", ""]) assert.equal(stepRole(name), null, name);
});

test("effort comes from the role's options", () => {
  assert.equal(effortOf({ options: [{ id: "effort", value: "high" }] }), "high");
  assert.equal(effortOf({ options: [{ id: "fastMode", value: "on" }, { id: "reasoningEffort", value: "xhigh" }] }), "xhigh");
  assert.equal(effortOf({ options: [{ id: "reasoning", value: "high" }] }), "high");
  assert.equal(effortOf({ options: [{ id: "thought_level", value: "medium" }] }), "medium");
  assert.equal(effortOf({ options: [] }), null);
  assert.equal(effortOf({}), null);
  assert.equal(effortOf(null), null);
  assert.equal(effortOf({ options: "high" }), null); // a malformed record must not break the run detail
});

// The Runs view's open-and-poll sequence with hand-resolved replies: a stale reply must never draw or poll.
function harness() {
  const replies = [], s = { alive: true, polls: new Set(), drawn: [] };
  const open = openLatest({
    load: (id) => new Promise((ok) => replies.push({ id, ok })),
    draw: (id) => { s.drawn.push(id); return () => {}; },
    fail: () => {}, loading: () => {}, isLive: (d) => d.live, alive: () => s.alive,
    startPoll: (tick) => s.polls.add(tick), stopPoll: () => s.polls.clear(),
  });
  return { open, replies, s };
}
const settle = () => new Promise((r) => setImmediate(r));

test("a detail reply after leaving the view starts no poll", async () => {
  const { open, replies, s } = harness();
  const done = open("run-a");
  s.alive = false; // the person left Runs while the reply was pending
  replies[0].ok({ live: true }); await done;
  assert.equal(s.polls.size, 0);
  assert.deepEqual(s.drawn, []);
});

test("opening a run twice, replies in reverse order, leaves exactly one poll", async () => {
  const { open, replies, s } = harness();
  const first = open("run-a"), second = open("run-a");
  replies[1].ok({ live: true }); await second;
  replies[0].ok({ live: true }); await first;
  assert.equal(s.polls.size, 1);
  assert.equal(s.drawn.length, 1);
  // The poll stops once a refresh says the run has ended.
  const [tick] = s.polls;
  const t = tick(); replies[2].ok({ live: false }); await t; await settle();
  assert.equal(s.polls.size, 0);
});

test("the run detail shows agents, questions, waits and trouble, not completed bookkeeping", () => {
  const step = (name, kind, status = "completed") => isMainStep({ name, kind, status });
  for (const [name, kind] of [["build", "agent"], ["decide-v1-a-r1-1", "ask"], ["pr-checks", "wait"], ["preflight", "step"], ["merge", "step"]]) assert.ok(step(name, kind), name);
  for (const [name, kind] of [["pick-build", "step"], ["@pool:account:claudeAgent#4", "queue"], ["away-merge-anyway", "step"], ["onEnd", "step"]]) assert.ok(!step(name, kind), name);
  assert.ok(step("setup", "step", "failed"));
  assert.ok(step("@pool:account:claudeAgent", "queue", "running")); // waiting for a slot
});
