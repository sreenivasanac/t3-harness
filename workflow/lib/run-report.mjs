// What a run took: minutes and tokens per agent step, and how long it waited for the owner. No dollar figure: the
// owner's models run on subscriptions, which don't bill by token. Pure functions, used by the harness (harness.ts).

const ms = (a, b) => Math.max(0, Date.parse(b) - Date.parse(a));
export const duration = (millis) => {
  const minutes = Math.round(millis / 60_000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
};
const count = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

// Tokens of the turns that started during a step. Several steps can share one thread (build, its fixes, CodeRabbit),
// so turns are matched by time. Null when a provider reported none, which must not read as zero.
function tokensOf(turns, step, end) {
  const own = turns.filter((t) => t.startedAt && t.startedAt >= step.startedAt && t.startedAt <= end);
  const told = own.map((t) => t.turnTokenUsage).filter((u) => u && u.usageStatus !== "unavailable");
  const models = [...new Set(own.flatMap((t) => (t.turnTokenUsage?.models?.length ? t.turnTokenUsage.models : [t.model])).filter(Boolean))];
  if (!told.length) return { models, tokens: null };
  const sum = (k) => told.reduce((n, u) => n + (u[k] ?? 0), 0);
  return { models, tokens: { input: sum("inputTokens"), cached: sum("cachedInputTokens"), output: sum("outputTokens"), partial: told.length < own.length } };
}

// run and steps come from `t3 workflow show --json`; turnsOf(threadId) gives T3's provider turns for a thread.
// threadModelOf(threadId) provides a fallback model (string or { model }) when turns omit it (e.g. Cursor).
// Returns { line, table }: one line for the run's result and the per-step table.
export function runReport({ run, steps, turnsOf, threadModelOf = () => null, now = new Date().toISOString() }) {
  const done = steps.filter((s) => s.startedAt);
  const waits = done.filter((s) => s.kind === "ask").map((s) => [Date.parse(s.startedAt), Date.parse(s.endedAt ?? now)]).sort((a, b) => a[0] - b[0]);
  // Questions open at the same time count once.
  let owner = 0;
  let until = 0;
  for (const [from, to] of waits) { owner += Math.max(0, to - Math.max(from, until)); until = Math.max(until, to); }
  const rows = done.filter((s) => s.kind === "agent").map((s) => {
    const end = s.endedAt ?? now;
    let { models, tokens } = s.threadId ? tokensOf(turnsOf(s.threadId), s, end) : { models: [], tokens: null };
    if (!models.length && s.threadId) {
      const fb = threadModelOf(s.threadId);
      const name = typeof fb === "string" ? fb : fb?.model;
      if (name) models = [name];
    }
    const used = tokens ? `${count(tokens.input)} (${count(tokens.cached)}) | ${count(tokens.output)}${tokens.partial ? ", part not reported" : ""}` : "not reported | not reported";
    return `| ${s.name} | ${models.join(", ")} | ${duration(ms(s.startedAt, end))} | ${used} |`;
  });
  const totalMs = ms(run.startedAt, now);
  const activeMinutes = Math.max(0, Math.round((totalMs - owner) / 60_000));
  const line = `${duration(totalMs)} in all, ${duration(owner)} of it waiting for the owner`;
  const table = ["| Step | Model | Time | Input tokens (cached) | Output tokens |", "|---|---|---|---|---|", ...rows].join("\n");
  return { line, table, activeMinutes, agentSteps: rows.length };
}

// Same key families as ~/.agents/skills/retro/scripts/digest.py so secrets never reach reflect digests.
const SECRET_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)|sk-ant-[\w-]{20,}|\bsk-(?:proj-|svcacct-|admin-)?[\w-]{32,}|\bxai-[A-Za-z0-9]{40,}|\bgh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{50,}|\bAIza[\w-]{35}|\bAKIA[0-9A-Z]{16}|\bxox[abprs]-[\w-]{10,}|\bglpat-[\w-]{20,}|\b(?:sk|rk)_live_\w{20,}|\bops_[\w-]{40,}|(?:['"]?\b[A-Z0-9_]*(?:API_?KEY|SECRET|TOKEN|PASSWORD|AUTH_?CONFIG)[A-Z0-9_]*['"]?\s*[=:]\s*)(?:'(?!\[redacted|<x>\b|null\b|none\b|true\b|false\b|undefined\b)[^'\r\n]{4,}'|"(?!\[redacted|<x>\b|null\b|none\b|true\b|false\b|undefined\b)(?:\\.|[^"\\\r\n]){4,}"|\{[^\r\n]{2,}\}|(?!\[redacted|<x>\b|null\b|none\b|true\b|false\b|undefined\b)[^\s,'"}\]]{4,})/gi;
export const redactSecrets = (text) => String(text ?? "").replace(SECRET_RE, "[redacted key]");

const normalizeErr = (err) => {
  const firstLine = redactSecrets(String(err ?? "")).split(/\r?\n/).find((l) => l.trim()) ?? "";
  return firstLine
    .trim()
    .slice(0, 800)
    .replace(/"[^"]*"|`[^`]*`/g, "<x>")
    .replace(/\/[\w\-./~@+]+/g, "<path>")
    .replace(/\d+/g, "N")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
};

// Keeps early verbose sections from crowding out late CodeRabbit/Test/PR/Deploy summaries.
function trimResultsSections(text, maxSection = 1400, maxTotal = 14000) {
  const sections = redactSecrets(text).trim().split(/\n{2,}/).filter(Boolean);
  if (!sections.length) return "";
  const clipSection = (s, cap) => (s.length <= cap ? s : `${s.slice(0, Math.max(0, cap - 16)).trimEnd()}\n... [truncated]`);
  let clipped = sections.map((s) => clipSection(s, maxSection));
  let joined = clipped.join("\n\n");
  if (joined.length > maxTotal) {
    const dynCap = Math.max(80, Math.floor((maxTotal - (sections.length - 1) * 2) / sections.length));
    clipped = sections.map((s) => clipSection(s, Math.min(maxSection, dynCap)));
    joined = clipped.join("\n\n");
  }
  return joined.slice(0, maxTotal);
}

// Bounded, secret-redacted reflection dossier for long-run self-reflection (<= 24,000 chars).
export function buildReflectDigest({
  run, steps, turnsOf, threadModelOf = () => null, failedItemsOf = () => [], harness = "full", projectName = "",
  results = "", dismissedText = "", prUrl = null, merged = false, deployedUrl = null,
  now = new Date().toISOString(),
}) {
  const { line, table, activeMinutes, agentSteps } = runReport({ run, steps, turnsOf, threadModelOf, now });
  const retries = steps.filter((s) => s.name?.includes("~") || s.name?.endsWith("!") || s.status === "failed");
  const retryLines = retries.map((s) => `- \`${s.name}\` (${s.kind}): ${s.status}${s.detail ? ` — ${normalizeErr(s.detail)}` : ""}`).slice(0, 30);

  const failCounts = new Map();
  const seenThreads = new Set();
  for (const s of steps) {
    if (!s.threadId || seenThreads.has(s.threadId)) continue;
    seenThreads.add(s.threadId);
    for (const item of failedItemsOf(s.threadId) ?? []) {
      const key = `${item.tool || "command"}: ${normalizeErr(item.output)}`;
      failCounts.set(key, (failCounts.get(key) ?? 0) + 1);
    }
  }
  const topFails = [...failCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, n]) => `- x${n} ${k}`);

  const dismissed = redactSecrets(dismissedText).trim().slice(0, 4000);
  const headParts = [
    `# Reflection digest — ${projectName || "project"} (${run.runId ?? run.id ?? "run"})`,
    `- Preset: ${harness}\n- PR: ${prUrl ?? "none"} (merged: ${merged})\n- Deploy: ${deployedUrl ?? "none"}\n- Time: ${line} (${activeMinutes}m active, ${agentSteps} agent steps)`,
    `## Time and tokens\n\n${table}`,
    retryLines.length ? `## Retries, fallbacks, and failures\n\n${retryLines.join("\n")}` : "## Retries, fallbacks, and failures\n\nNone.",
    topFails.length ? `## Top failed tool/command outputs\n\n${topFails.join("\n")}` : "## Top failed tool/command outputs\n\nNone.",
  ];
  const dismissedSection = dismissed ? `## Previously dismissed proposals (do not re-propose)\n\n${dismissed}` : "";
  const resultsHeader = "## Run results summary\n\n";
  const overhead = headParts.join("\n\n").length + 2 + resultsHeader.length + (dismissedSection ? 2 + dismissedSection.length : 0);
  const resultsBudget = Math.max(2000, Math.min(14000, 24000 - overhead));
  const parts = [
    ...headParts,
    `${resultsHeader}${trimResultsSections(results, 1400, resultsBudget)}`,
    dismissedSection,
  ].filter(Boolean);
  return redactSecrets(parts.join("\n\n")).slice(0, 24000);
}
