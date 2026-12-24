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
// Returns { line, table }: one line for the run's result and the per-step table.
export function runReport({ run, steps, turnsOf, now = new Date().toISOString() }) {
  const done = steps.filter((s) => s.startedAt);
  const waits = done.filter((s) => s.kind === "ask").map((s) => [Date.parse(s.startedAt), Date.parse(s.endedAt ?? now)]).sort((a, b) => a[0] - b[0]);
  // Questions open at the same time count once.
  let owner = 0;
  let until = 0;
  for (const [from, to] of waits) { owner += Math.max(0, to - Math.max(from, until)); until = Math.max(until, to); }
  const rows = done.filter((s) => s.kind === "agent").map((s) => {
    const end = s.endedAt ?? now;
    const { models, tokens } = s.threadId ? tokensOf(turnsOf(s.threadId), s, end) : { models: [], tokens: null };
    const used = tokens ? `${count(tokens.input)} (${count(tokens.cached)}) | ${count(tokens.output)}${tokens.partial ? ", part not reported" : ""}` : "not reported | not reported";
    return `| ${s.name} | ${models.join(", ")} | ${duration(ms(s.startedAt, end))} | ${used} |`;
  });
  const line = `${duration(ms(run.startedAt, now))} in all, ${duration(owner)} of it waiting for the owner`;
  const table = ["| Step | Model | Time | Input tokens (cached) | Output tokens |", "|---|---|---|---|---|", ...rows].join("\n");
  return { line, table };
}
