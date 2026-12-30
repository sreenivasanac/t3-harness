// node --test workflow/lib/run-report.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { runReport, redactSecrets, buildReflectDigest } from "./run-report.mjs";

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
  const { line, table, activeMinutes, agentSteps } = runReport({ run: { startedAt: at(0) }, steps, turnsOf, now: at(90) });
  assert.equal(line, "1h 30m in all, 20m of it waiting for the owner");
  assert.equal(activeMinutes, 70);
  assert.equal(agentSteps, 3);
  assert.match(table, /\| build \| opus \| 1h 0m \| 1\.5M \(0\) \| 2k \|/);
  assert.match(table, /\| fix \| opus \| 5m \| 5k \(0\) \| 10 \|/);
  assert.match(table, /\| test \| opus \| 5m \| not reported \| not reported \|/);
});

test("redactSecrets and buildReflectDigest redact keys, deduplicate failures, and stay bounded", () => {
  const key = "sk-proj-" + "Ab3".repeat(15);
  const shortPw = "SmallSecret!";
  const jsonSecret = "my-json-secret-value-987654";
  const authCfg = "eyJhdXRocyI6e319";
  const dockerAuthCred = "dXNlcjpwYXNz";
  const dockerAuthJson = `{"auths":{"registry.example":{"auth":"${dockerAuthCred}"}}}`;
  assert.equal(redactSecrets(`token ${key}`).includes("Ab3"), false);
  assert.equal(redactSecrets(`PASSWORD=${shortPw}`).includes(shortPw), false);
  assert.equal(redactSecrets(`{"API_KEY":"${jsonSecret}"}`).includes(jsonSecret), false);
  assert.equal(redactSecrets(`DOCKER_AUTH_CONFIG=${authCfg}`).includes(authCfg), false);
  assert.equal(redactSecrets(`DOCKER_AUTH_CONFIG='${dockerAuthJson}'`).includes(dockerAuthCred), false);
  assert.equal(redactSecrets(`DOCKER_AUTH_CONFIG=${dockerAuthJson}`).includes(dockerAuthCred), false);
  assert.equal(redactSecrets("PASSWORD=none"), "PASSWORD=none");
  assert.equal(redactSecrets("DOCKER_AUTH_CONFIG=none"), "DOCKER_AUTH_CONFIG=none");
  const steps = [
    { name: "build", kind: "agent", status: "done", threadId: "t1", startedAt: at(0), endedAt: at(30) },
    { name: "review-1~2", kind: "agent", status: "done", threadId: "t2", startedAt: at(30), endedAt: at(40) },
  ];
  const digest = buildReflectDigest({
    run: { runId: "r1", startedAt: at(0) },
    steps,
    turnsOf: () => [],
    failedItemsOf: (id) => (id === "t1" ? [
      { tool: "bash", output: `Error at /tmp/a/123 using ${key}` },
      { tool: "bash", output: `Failed with PASSWORD=${shortPw}` },
      { tool: "bash", output: `Response {"API_KEY":"${jsonSecret}"}` },
      { tool: "bash", output: `DOCKER_AUTH_CONFIG=${authCfg}` },
      { tool: "bash", output: `DOCKER_AUTH_CONFIG='${dockerAuthJson}'` },
      { tool: "bash", output: `DOCKER_AUTH_CONFIG=${dockerAuthJson}` },
      { tool: "bash", output: "Error at /tmp/b/456 using other" },
    ] : []),
    harness: "full",
    projectName: "demo",
    results: `Key was ${key} PASSWORD=${shortPw} {"API_KEY":"${jsonSecret}"} DOCKER_AUTH_CONFIG='${dockerAuthJson}' DOCKER_AUTH_CONFIG=${dockerAuthJson} ${"x".repeat(10000)}`,
    dismissedText: "- old declined idea",
    prUrl: "https://github.com/o/r/pull/1",
    merged: true,
    now: at(40),
  });
  assert.equal(digest.includes("Ab3"), false);
  assert.equal(digest.includes(shortPw), false);
  assert.equal(digest.includes(jsonSecret), false);
  assert.equal(digest.includes(authCfg), false);
  assert.equal(digest.includes(dockerAuthCred), false);
  assert.match(digest, /\[redacted key\]/);
  assert.match(digest, /review-1~2/);
  assert.match(digest, /old declined idea/);
  assert.ok(digest.length <= 24000);
});

test("runReport and buildReflectDigest fall back to threadModelOf when turns omit model", () => {
  const steps = [
    { name: "review-1", kind: "agent", threadId: "t-cursor", startedAt: at(0), endedAt: at(5) },
    { name: "review-2", kind: "agent", threadId: "t-empty", startedAt: at(5), endedAt: at(10) },
    { name: "build", kind: "agent", threadId: "t-opus", startedAt: at(10), endedAt: at(20) },
  ];
  const turnsOf = (id) => {
    if (id === "t-cursor") return [{ startedAt: at(1), model: null, turnTokenUsage: { usageStatus: "unavailable" } }];
    if (id === "t-empty") return [];
    return [turn(11, 1000, 200)];
  };
  const threadModelOf = (id) => {
    if (id === "t-cursor") return { instanceId: "cursor", model: "gpt-6.3-astra" };
    if (id === "t-empty") return "gemini-4-neon";
    return { instanceId: "claudeAgent", model: "should-not-override" };
  };
  const { table } = runReport({ run: { startedAt: at(0) }, steps, turnsOf, threadModelOf, now: at(20) });
  assert.match(table, /\| review-1 \| gpt-6\.3-astra \| 5m \|/);
  assert.match(table, /\| review-2 \| gemini-4-neon \| 5m \|/);
  assert.match(table, /\| build \| opus \| 10m \|/);

  const digest = buildReflectDigest({ run: { runId: "r2", startedAt: at(0) }, steps, turnsOf, threadModelOf, now: at(20) });
  assert.match(digest, /\| review-1 \| gpt-6\.3-astra \| 5m \|/);
  assert.match(digest, /\| review-2 \| gemini-4-neon \| 5m \|/);
});

test("buildReflectDigest collapses long uv guard errors and preserves late results sections", () => {
  const steps = [{ name: "build", kind: "agent", threadId: "t1", startedAt: at(0), endedAt: at(10) }];
  const longErrors = Array.from({ length: 6 }, (_, i) => ({
    tool: "bash",
    output: `uv guard blocked command in /Users/example/.t3/worktrees/project-name-with-a-very-long-segment-${i}/backend/sub/dir/nested/deep/path/file_${i}.py running \`${"pytest tests/unit/test_module_" + i + ".py "}${"--flag=value ".repeat(20)}\``,
  }));
  const longEarlyResults = [
    `Build: ${"a".repeat(10500)}`,
    "CodeRabbit: 0 blockers left",
    "Test: PASSED; report test-1/report.md",
    "PR: https://github.com/o/r/pull/9 (merged: false)",
    "Deploy: live https://demo.example.com",
  ].join("\n\n");
  const digest = buildReflectDigest({
    run: { runId: "r3", startedAt: at(0) },
    steps,
    turnsOf: () => [],
    failedItemsOf: () => longErrors,
    results: longEarlyResults,
    dismissedText: "- keep dismissed note",
    now: at(10),
  });
  assert.match(digest, /- x6 bash: uv guard blocked command in <path> running <x>/);
  assert.match(digest, /CodeRabbit: 0 blockers left/);
  assert.match(digest, /Test: PASSED; report test-1\/report\.md/);
  assert.match(digest, /PR: https:\/\/github\.com\/o\/r\/pull\/9/);
  assert.match(digest, /Deploy: live https:\/\/demo\.example\.com/);
  assert.match(digest, /keep dismissed note/);
  assert.ok(digest.length <= 24000);

  const manySections = [
    ...Array.from({ length: 12 }, (_, i) => `Section ${i}: ${"b".repeat(1380)}`),
    "PR: https://github.com/o/r/pull/10 (merged: false)",
    "Deploy: none",
  ].join("\n\n");
  const digest2 = buildReflectDigest({
    run: { runId: "r4", startedAt: at(0) },
    steps,
    turnsOf: () => [],
    results: manySections,
    dismissedText: "- preserve dismissed too",
    now: at(10),
  });
  assert.match(digest2, /PR: https:\/\/github\.com\/o\/r\/pull\/10/);
  assert.match(digest2, /Deploy: none/);
  assert.match(digest2, /preserve dismissed too/);
  assert.ok(digest2.length <= 24000);
});
