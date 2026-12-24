// node --test workflow/lib/run-report.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { runReport } from "./run-report.mjs";

const at = (m) => new Date(Date.parse("2026-12-23T10:00:00Z") + m * 60_000).toISOString();
const turn = (m, input, output, usageStatus = "complete") => ({ startedAt: at(m), model: "opus", turnTokenUsage: { usageStatus, models: ["opus"], inputTokens: input, cachedInputTokens: 0, outputTokens: output } });

test("time and tokens per step, with turns of a shared thread matched by time", () => {
  const steps = [
    { name: "build", kind: "agent", threadId: "t", startedAt: at(0), endedAt: at(60) },
    { name: "clarify-1", kind: "ask", startedAt: at(60), endedAt: at(70) },
    { name: "clarify-2", kind: "ask", startedAt: at(65), endedAt: at(80) },
    { name: "fix", kind: "agent", threadId: "t", startedAt: at(80), endedAt: at(85) },
    { name: "test", kind: "agent", threadId: "u", startedAt: at(85), endedAt: at(90) },
  ];
  const turnsOf = (id) => (id === "t" ? [turn(1, 1_500_000, 2000), turn(81, 5000, 10)] : [turn(86, 0, 0, "unavailable")]);
  const { line, table } = runReport({ run: { startedAt: at(0) }, steps, turnsOf, now: at(90) });
  assert.equal(line, "1h 30m in all, 20m of it waiting for the owner");
  assert.match(table, /\| build \| opus \| 1h 0m \| 1\.5M \(0\) \| 2k \|/);
  assert.match(table, /\| fix \| opus \| 5m \| 5k \(0\) \| 10 \|/);
  assert.match(table, /\| test \| opus \| 5m \| not reported \| not reported \|/);
});
