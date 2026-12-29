// node --test workflow/lib/model-limits.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { pickModel, knownOut, outUntil, hitDetails, bucketsFor, candidatesFor, earliestReset, effortOptionId, withEffort, LIMIT_PATTERN } from "./model-limits.mjs";

const fallbacks = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../harness/fallbacks.json"), "utf8"));
const NOW = Date.parse("2026-12-20T12:00:00Z");
const LATER = "2026-12-20T14:00:00.000Z";

// A T3 home whose caches hold the given usage windows per account.
function home(usage) {
  const dir = mkdtempSync(join(tmpdir(), "limits-"));
  mkdirSync(join(dir, "caches"));
  for (const [inst, windows] of Object.entries(usage)) {
    writeFileSync(join(dir, "caches", `${inst}.json`), JSON.stringify({ usageLimits: { checkedAt: new Date(NOW).toISOString(), windows } }));
  }
  return dir;
}
const opus = { instanceId: "claudeAgent", model: "claude-opus-5-6", options: [{ id: "effort", value: "medium" }] };
const fable = { instanceId: "claudeAgent", model: "claude-fable-5-2", options: [{ id: "effort", value: "medium" }] };
const neon = { instanceId: "antigravity", model: "gemini-4-neon", options: [{ id: "thought_level", value: "high" }] };
const sol = { instanceId: "codex", model: "gpt-6.2-sol", options: [{ id: "reasoningEffort", value: "high" }] };

test("a model with quota keeps its step", () => {
  const t3Home = home({ claudeAgent: [{ id: "five_hour", usedPercent: 40, resetsAt: LATER }] });
  const p = pickModel({ primary: opus, role: "build", fallbacks, t3Home, now: NOW });
  assert.deepEqual(p.model, opus);
  assert.equal(p.from, null);
});

test("Claude out on the subscription: Opus through Antigravity, same effort", () => {
  const t3Home = home({ claudeAgent: [{ id: "five_hour", usedPercent: 100, resetsAt: LATER }] });
  const p = pickModel({ primary: opus, role: "build", fallbacks, t3Home, now: NOW });
  assert.deepEqual(p.model, { instanceId: "antigravity", model: "claude-opus-5-5", options: [{ id: "thought_level", value: "medium" }] });
  assert.deepEqual(p.from, opus);
});

test("Claude and Antigravity's Claude both out: Astra 6.3, then Neon", () => {
  const t3Home = home({
    claudeAgent: [{ id: "seven_day", usedPercent: 100, resetsAt: LATER }],
    antigravity: [{ id: "3p-5h", usedPercent: 100, resetsAt: LATER }, { id: "gemini-5h", usedPercent: 10, resetsAt: LATER }],
  });
  assert.equal(pickModel({ primary: fable, role: "design", fallbacks, t3Home, now: NOW }).model.model, "gpt-6.3-astra");
  const marks = [{ key: "codex/all", resetAt: LATER }, { key: "cursor/all", resetAt: LATER }];
  assert.equal(pickModel({ primary: fable, role: "design", fallbacks, t3Home, marks, now: NOW }).model.model, "gemini-4-neon");
});

test("Fable's own weekly window only stops Fable", () => {
  const t3Home = home({ claudeAgent: [{ id: "seven_day_fable", usedPercent: 100, resetsAt: LATER }, { id: "five_hour", usedPercent: 20, resetsAt: LATER }] });
  assert.ok(outUntil({ t3Home, instanceId: "claudeAgent", model: "claude-fable-5-2", now: NOW }));
  assert.equal(outUntil({ t3Home, instanceId: "claudeAgent", model: "claude-opus-5-5", now: NOW }), null);
});

test("Neon out: Fable, then Astra 6.3", () => {
  const t3Home = home({ antigravity: [{ id: "gemini-weekly", usedPercent: 100, resetsAt: LATER }] });
  assert.equal(pickModel({ primary: neon, role: "plan", fallbacks, t3Home, now: NOW }).model.model, "claude-fable-5-2");
  const marks = [{ key: "claudeAgent/fable", resetAt: LATER }];
  const grok = pickModel({ primary: neon, role: "plan", fallbacks, t3Home, marks, now: NOW });
  assert.equal(grok.model.instanceId, "cursor");
  assert.equal(grok.model.model, "gpt-6.3-astra");
  const codex = pickModel({ primary: neon, role: "plan", fallbacks, t3Home, marks: [...marks, { key: "cursor/all", resetAt: LATER }], now: NOW });
  assert.equal(codex.model.instanceId, "codex");
  assert.equal(codex.model.model, "gpt-6.3-astra");
});

test("Antigravity's Gemini windows don't stop its Claude models", () => {
  const t3Home = home({ antigravity: [{ id: "gemini-5h", usedPercent: 100, resetsAt: LATER }] });
  assert.equal(outUntil({ t3Home, instanceId: "antigravity", model: "claude-opus-5-5", now: NOW }), null);
});

test("a reviewer never runs on the model that built", () => {
  const t3Home = home({});
  const p = pickModel({ primary: neon, role: "review", fallbacks, exclude: ["gemini-4-neon"], t3Home, now: NOW });
  assert.equal(p.model.model, "claude-fable-5-2"); // Neon's own stand-in comes before the general checker list
  const q = pickModel({ primary: neon, role: "review", fallbacks, exclude: ["gemini-4-neon", "claude-fable-5-2"], t3Home, now: NOW });
  assert.equal(q.model.model, "gpt-6.3-astra");
});

test("a tester out of Codex picks a checker that did not build", () => {
  const t3Home = home({ codex: [{ id: "primary", usedPercent: 100, resetsAt: LATER }] });
  const p = pickModel({ primary: sol, role: "test", fallbacks, exclude: ["claude-opus-5-6"], t3Home, now: NOW });
  assert.equal(p.model.model, "gemini-4-neon");
});

test("a full window whose reset has passed counts as quota", () => {
  const t3Home = home({ codex: [{ id: "primary", usedPercent: 100, resetsAt: "2026-12-20T11:00:00.000Z" }] });
  assert.equal(outUntil({ t3Home, instanceId: "codex", model: "gpt-6.2-sol", now: NOW }), null);
});

test("nothing with quota gives null", () => {
  const t3Home = home({ antigravity: [{ id: "gemini-5h", usedPercent: 100, resetsAt: LATER }, { id: "3p-5h", usedPercent: 100, resetsAt: LATER }], claudeAgent: [{ id: "five_hour", usedPercent: 100, resetsAt: LATER }], codex: [{ id: "primary", usedPercent: 100, resetsAt: LATER }] });
  assert.equal(pickModel({ primary: neon, role: "plan", fallbacks, t3Home, marks: [{ key: "cursor/all", resetAt: LATER }], now: NOW }), null);
});

test("hit details take the full window's reset, else wait an hour", () => {
  const t3Home = home({ codex: [{ id: "primary", usedPercent: 100, resetsAt: LATER }, { id: "secondary", usedPercent: 47, resetsAt: "2026-12-26T00:00:00.000Z" }] });
  assert.deepEqual(hitDetails({ t3Home, instanceId: "codex", model: "gpt-6.2-sol", now: NOW }), { bucket: "all", resetAt: LATER });
  const none = hitDetails({ t3Home: home({}), instanceId: "antigravity", model: "gemini-4-neon", now: NOW });
  assert.deepEqual(none, { bucket: "gemini", resetAt: "2026-12-20T13:00:00.000Z" });
});

test("limit messages from each provider are recognised; a crash is not", () => {
  for (const m of ["You’ve hit your usage limit. Upgrade to Pro", "Claude API rate limit reached. Try again later.", "You have reached your Antigravity quota for this period.", "Your ChatGPT usage limit was reached."]) assert.ok(LIMIT_PATTERN.test(m), m);
  assert.ok(!LIMIT_PATTERN.test("Claude API unknown."));
  assert.deepEqual(bucketsFor("claudeAgent", "claude-fable-5-2"), ["all", "fable"]);
});

test("earliest reset: the first allowed model back, or null when every model is excluded", () => {
  const t3Home = home({ antigravity: [{ id: "gemini-5h", usedPercent: 100, resetsAt: LATER }, { id: "3p-5h", usedPercent: 100, resetsAt: LATER }], claudeAgent: [{ id: "five_hour", usedPercent: 100, resetsAt: "2026-12-20T13:00:00.000Z" }], codex: [{ id: "primary", usedPercent: 100, resetsAt: LATER }] });
  assert.equal(earliestReset({ primary: neon, role: "plan", fallbacks, t3Home, marks: [{ key: "cursor/all", resetAt: LATER }], now: NOW }), "2026-12-20T13:00:00.000Z");
  const all = candidatesFor(neon, "review", fallbacks).map((c) => c.model);
  assert.equal(earliestReset({ primary: neon, role: "review", fallbacks, exclude: all, t3Home, marks: [{ key: "cursor/all", resetAt: LATER }], now: NOW }), null);
});

test("workflow code never calls the t3 CLI synchronously (it runs inside the T3 server and would block it)", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  for (const f of ["harness.ts", "limit-watchdog.ts", "lib/model-limits.mjs", "lib/t3-cli.mjs"]) {
    const src = readFileSync(join(root, f), "utf8");
    assert.ok(!/(execFileSync|spawnSync|execSync)\(\s*["']t3["']/.test(src), `${f} calls t3 synchronously`);
  }
});

// 2026-12-20 Workona Phase 4: Fable's weekly window, Antigravity's Gemini week, Antigravity's Claude and Codex were
// all out, and the orchestrator and a reviewer waited. Opus on the Claude subscription still had quota.
const DEC20 = {
  claudeAgent: [{ id: "five_hour", usedPercent: 3, resetsAt: LATER }, { id: "seven_day", usedPercent: 55, resetsAt: "2026-12-26T17:00:00.000Z" }, { id: "seven_day_fable", usedPercent: 100, resetsAt: "2026-12-26T17:00:00.000Z" }],
  antigravity: [{ id: "gemini-weekly", usedPercent: 100, resetsAt: "2026-12-26T23:24:25.000Z" }, { id: "3p-5h", usedPercent: 100, resetsAt: LATER }],
  codex: [{ id: "primary", usedPercent: 100, resetsAt: LATER }],
};

test("an orchestrator out of Neon, Fable and Astra goes on to the wide pool (Opus on the subscription)", () => {
  const orchestrator = { instanceId: "antigravity", model: "gemini-pro-orchestrator-neon" };
  const p = pickModel({ primary: orchestrator, role: "thread", fallbacks, t3Home: home(DEC20), marks: [{ key: "cursor/all", resetAt: LATER }], now: NOW });
  assert.equal(p.model.instanceId, "claudeAgent");
  assert.equal(p.model.model, "claude-opus-5-6");
});

test("a reviewer never uses the model that finished the build, and uses other builders only as a last resort", () => {
  const marks = [{ key: "cursor/all", resetAt: LATER }];
  const both = pickModel({ primary: neon, role: "review", fallbacks, exclude: ["gpt-6.3-astra"], avoid: ["claude-fable-5-2", "claude-opus-5-6"], t3Home: home(DEC20), marks, now: NOW });
  assert.equal(both.model.model, "claude-sonnet-5-5", "a model that did not build comes before one that helped");
  const onlyBuilders = home({ ...DEC20, claudeAgent: [{ id: "seven_day_fable", usedPercent: 100, resetsAt: LATER }] });
  const last = pickModel({ primary: neon, role: "review", fallbacks, exclude: ["gpt-6.3-astra", "claude-sonnet-5-5"], avoid: ["claude-opus-5-6"], t3Home: onlyBuilders, marks, now: NOW });
  assert.equal(last.model.model, "claude-opus-5-6");
  assert.match(last.why, /helped build/);
});

test("a nearly-out model comes after healthy ones, and counts as out after a failed turn", () => {
  const t3Home = home({ claudeAgent: [{ id: "five_hour", usedPercent: 97, resetsAt: LATER }] });
  const p = pickModel({ primary: opus, role: "build", fallbacks, t3Home, now: NOW });
  assert.equal(p.model.instanceId, "antigravity");
  assert.equal(knownOut({ t3Home, instanceId: "claudeAgent", model: "claude-opus-5-5", now: NOW }), LATER);
  assert.equal(knownOut({ t3Home: home({}), instanceId: "claudeAgent", model: "claude-opus-5-5", now: NOW }), null);
});

// 2026-12-23: a Codex mark with days left on it and a Fable mark from before the owner's reset both outlived the limit.
test("a mark gives way to a T3 reading an hour newer that shows quota; otherwise it stands", () => {
  const hoursAgo = (h) => new Date(NOW - h * 3_600_000).toISOString();
  const out = (usedPercent, seenAt, id = "primary") => outUntil({ t3Home: home({ codex: [{ id, usedPercent, resetsAt: LATER }] }), instanceId: "codex", model: "gpt-6.3-astra", marks: [{ key: "codex/all", resetAt: LATER, seenAt }], now: NOW });
  assert.equal(out(0, hoursAgo(2)), null);
  assert.equal(out(0, hoursAgo(0.5)), LATER, "the reading is not newer by enough");
  assert.equal(out(96, hoursAgo(2)), LATER, "the reading agrees that it is nearly out");
  assert.equal(out(0, undefined), LATER, "a mark from an older workflow has no time");
  const noWindow = outUntil({ t3Home: home({ claudeAgent: [{ id: "five_hour", usedPercent: 1, resetsAt: LATER }] }), instanceId: "claudeAgent", model: "claude-fable-5-2", marks: [{ key: "claudeAgent/fable", resetAt: LATER, seenAt: hoursAgo(2) }], now: NOW });
  assert.equal(noWindow, LATER, "no window measures that limit");
});

test("a checker's stand-in comes from another vendor than the work it checks; the profile's own model stays", () => {
  const t3Home = home({ antigravity: [{ id: "gemini-5h", usedPercent: 100, resetsAt: LATER }] });
  const p = pickModel({ primary: neon, role: "review", fallbacks, exclude: ["claude-opus-5-6"], t3Home, now: NOW });
  assert.equal(p.model.model, "gpt-6.3-astra");
  assert.deepEqual(pickModel({ primary: fable, role: "review2", fallbacks, exclude: ["claude-opus-5-6"], t3Home, now: NOW }).model, fable);
});

test("cursor (Grok Build) maps effort option id by model family", () => {
  assert.equal(effortOptionId("cursor", "gpt-6.3-astra"), "reasoning");
  assert.equal(effortOptionId("cursor", "claude-opus-5-6"), "reasoning_effort");
  assert.deepEqual(withEffort({ instanceId: "cursor", model: "gpt-6.3-astra" }, "high"), {
    instanceId: "cursor", model: "gpt-6.3-astra", options: [{ id: "reasoning", value: "high" }],
  });
  assert.deepEqual(withEffort({ instanceId: "cursor", model: "claude-opus-5-6" }, "medium"), {
    instanceId: "cursor", model: "claude-opus-5-6", options: [{ id: "reasoning_effort", value: "medium" }],
  });
});
