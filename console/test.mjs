// Run: node --test console/test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { merge, diff, validateConfig, toAnswer, fromPlannotator, parseGateOutput, isInside, clip, MAX_REASON } from "./public/shared.mjs";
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
