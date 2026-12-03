// Run: node --test console/test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { merge, diff, validateConfig, toAnswer, fromPlannotator, parseGateOutput, isInside, clip, MAX_REASON, duration, stepRole, effortOf, openLatest } from "./public/shared.mjs";
import { readFileSync } from "node:fs";

const full = JSON.parse(readFileSync(new URL("../harness/harnesses/full.json", import.meta.url)));

test("diff is the inverse of merge", () => {
  const edited = structuredClone(full);
  edited.roles.review = { instanceId: "grok", model: "grok-4.7", options: [] };
  edited.stages.design = false;
  edited.limits.testRounds = 1;
  const d = diff(full, edited);
  assert.deepEqual(Object.keys(d).sort(), ["limits", "roles", "stages"]);
  assert.deepEqual(Object.keys(d.roles), ["review"]);
  assert.deepEqual(merge(full, d), edited);
  assert.deepEqual(diff(full, full), {});
});

test("the shipped harness is valid, a broken one is not", () => {
  assert.equal(validateConfig(full), null);
  const bad = structuredClone(full); bad.roles.test.model = "";
  assert.match(validateConfig(bad), /test/);
  const mode = structuredClone(full); mode.runtimeModes.build = "yolo";
  assert.match(validateConfig(mode), /permission mode/);
  const limit = structuredClone(full); limit.limits.reviewRounds = 0;
  assert.match(validateConfig(limit), /reviewRounds/);
});

test("new settings validate, and older harness files still pass", () => {
  assert.equal(full.stages.planCheck, true);
  assert.equal(full.stages.memory, true);
  assert.equal(full.limits.testQuestions, 2);
  const old = structuredClone(full); delete old.roles.planReview; delete old.autopilot;
  old.limits.testQuestions = 2;
  assert.equal(validateConfig(old), null);
  const bad = structuredClone(full); bad.autopilot = "yes";
  assert.match(validateConfig(bad), /autopilot/);
  const half = structuredClone(full); half.roles.planReview = { instanceId: "codex" };
  assert.match(validateConfig(half), /planReview/);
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
    "plancheck-v1": ["planReview", "review"], "design-v1": ["design"],
    build: ["build"], "fix-review-1": ["build"], "fix-test-2": ["build"], "fix-scope": ["build"],
    simplify: ["build"], coderabbit: ["build"], pr: ["build"],
    "review-1": ["review"], risk: ["review"], "test-1": ["test"], "test-1-answered-1": ["test"],
    learn: ["memory", "explore"],
  };
  for (const [name, roles] of Object.entries(cases)) assert.deepEqual(stepRole(name), roles, name);
  for (const name of ["setup", "approve-v1", "open-pr", "something-new", ""]) assert.equal(stepRole(name), null, name);
});

test("effort comes from the role's options", () => {
  assert.equal(effortOf({ options: [{ id: "effort", value: "high" }] }), "high");
  assert.equal(effortOf({ options: [{ id: "fastMode", value: "on" }, { id: "reasoningEffort", value: "xhigh" }] }), "xhigh");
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
