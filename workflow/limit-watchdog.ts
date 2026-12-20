// Limit watchdog: keeps threads you started yourself (an orchestrator, a long chat) going when their model hits its
// 5-hour or weekly limit, and moves them back once the limit resets. Harness step threads are left to the harness,
// which routes around limits itself (harness.ts, `routed`).
//
// Every 5 minutes, one step:
//   1. finds threads whose latest turn stopped on a usage limit (T3's own records, read-only), records the limit for
//      every workflow (store `limits/<instance>/<bucket>`), moves the thread to the first stand-in in
//      ~/.t3/harness/fallbacks.json whose account has quota (`t3 thread configure`; T3 hands the conversation
//      across and the worktree stays), and tells it to carry on;
//   2. moves each such thread back to its own model once that limit has reset and the thread is idle.
// A tick with nothing to do ends as skipped, so it stays out of run lists.
//
// Leave a thread alone: `t3 workflow store set watchdog/skip/<thread id> true`.
// See what it moved: `t3 workflow store list watchdog/swapped/`.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { pickModel, readFallbacks, threadModel, hitDetails, outUntil, label } from "./lib/model-limits.mjs";
import { threadLimit, configureThread, sendToThread } from "./lib/t3-cli.mjs";

const { workflow, step, skip, stop, store, every, Tick } = T3;

const T3_HOME = globalThis.process?.env?.T3CODE_HOME ?? join(homedir(), ".t3");
const HARNESS_HOME = join(T3_HOME, "harness");
const T3_STATE_DB = join(T3_HOME, "userdata", "statev2.sqlite");
// Only limits hit this recently count as a thread being stopped on one: a week and a day, so a thread waiting on a
// weekly limit is still found when that limit resets.
const LOOK_BACK_HOURS = 8 * 24;
const LIMITS_PREFIX = "limits/";
const SWAPPED_PREFIX = "watchdog/swapped/";
const SKIP_PREFIX = "watchdog/skip/";
// The time of the last limit error handled per thread, so an old error never renews a limit or reports twice.
const SEEN_PREFIX = "watchdog/seen/";

const ModelSpec = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String, value: Schema.Union([Schema.String, Schema.Number, Schema.Boolean]) }))),
});
const LimitMark = Schema.Struct({ resetAt: Schema.String, seenAt: Schema.String });
const Swap = Schema.Struct({ original: ModelSpec, standIn: ModelSpec, resetAt: Schema.String, at: Schema.String });

// Threads with a usage-limit error in the last LOOK_BACK_HOURS, newest first: [{ id, at }] with the latest error's time.
function limitedThreads() {
  const since = new Date(Date.now() - LOOK_BACK_HOURS * 3_600_000).toISOString();
  const sql = `select thread_id, max(updated_at) as at from orchestration_v2_projection_turn_items
    where type = 'error' and json_extract(payload_json, '$.failure.class') = 'usage_limit' and updated_at > '${since}'
    group by thread_id order by at desc`;
  const raw = execFileSync("sqlite3", ["-readonly", "-json", T3_STATE_DB, sql], { encoding: "utf8", timeout: 30_000 });
  return raw.trim() ? JSON.parse(raw).map((r) => ({ id: r.thread_id, at: r.at })) : [];
}

const sameSpec = (a, b) => a.instanceId === b.instanceId && a.model === b.model;

workflow(
  "limit-watchdog",
  { version: 1, payload: Tick, triggers: [every("5 minutes")] },
  Effect.fn(function* () {
    // step.try: a scan that fails ends this tick (stopped, with the reason) instead of pausing it to be replayed later.
    const scan = yield* step.try(
      "scan",
      { returns: Schema.Array(Schema.String) },
      Effect.gen(function* () {
        const done = [];
        const now = Date.now();
        const marks = (yield* store.entries(LIMITS_PREFIX, LimitMark)).map((r) => ({ key: r.key.slice(LIMITS_PREFIX.length), resetAt: r.value.resetAt }));
        const swaps = new Map((yield* store.entries(SWAPPED_PREFIX, Swap)).map((r) => [r.key.slice(SWAPPED_PREFIX.length), r.value]));
        const skips = new Set((yield* store.entries(SKIP_PREFIX, Schema.Boolean)).filter((r) => r.value).map((r) => r.key.slice(SKIP_PREFIX.length)));
        const seen = new Map((yield* store.entries(SEEN_PREFIX, Schema.String)).map((r) => [r.key.slice(SEEN_PREFIX.length), r.value]));
        const fallbacks = readFallbacks(HARNESS_HOME);

        // 1. Threads stopped on a limit: move them to a stand-in and tell them to carry on.
        for (const { id, at } of limitedThreads()) {
          if (skips.has(id)) continue;
          const t = yield* Effect.promise(() => threadLimit(id));
          if (!t.limit || t.status === "running" || t.createdBy !== "user" || !t.instanceId || !t.model) continue;
          // The thread's model with its effort; T3 leaves options out when they are the provider's defaults.
          const current = threadModel(T3_HOME, id) ?? { instanceId: t.instanceId, model: t.model };
          // Moved by someone between the two reads: the error and the model may not match, so look again next tick.
          if (current.instanceId !== t.instanceId || current.model !== t.model) continue;
          // A thread already on a stand-in keeps its first model as the one to go back to.
          const original = swaps.get(id)?.original ?? current;
          const fresh = seen.get(id) !== at;
          let resetAt = swaps.get(id)?.resetAt ?? null;
          if (fresh) {
            // Only a new error records a limit; an old one would keep renewing it after the quota came back.
            const hit = hitDetails({ t3Home: T3_HOME, instanceId: current.instanceId, model: current.model, now });
            yield* store.entry(`${LIMITS_PREFIX}${current.instanceId}/${hit.bucket}`, LimitMark).set({ resetAt: hit.resetAt, seenAt: new Date(now).toISOString() });
            marks.push({ key: `${current.instanceId}/${hit.bucket}`, resetAt: hit.resetAt });
            yield* store.entry(`${SEEN_PREFIX}${id}`, Schema.String).set(at);
            resetAt = hit.resetAt;
          }
          const p = pickModel({ primary: original, role: "thread", fallbacks, skip: [current], t3Home: T3_HOME, marks, now });
          if (!p || p.model.instanceId === current.instanceId && p.model.model === current.model) {
            // No stand-in has quota. Once the thread's own limit has passed, tell it to carry on where it is.
            if (!outUntil({ t3Home: T3_HOME, instanceId: current.instanceId, model: current.model, marks, now })) {
              yield* Effect.promise(() => sendToThread(id, `The usage limit on ${label(current)} has reset. Continue the task from where you stopped; don't redo finished work.`));
              done.push(`${t.title}: limit reset, told it to carry on on ${label(current)}`);
            } else if (fresh) {
              done.push(`${t.title}: ${label(current)} hit its limit and no stand-in has quota; it waits`);
            }
            continue;
          }
          // Recorded before the thread changes, so a failed send can't lose the model to go back to.
          const record = { original, standIn: p.model, resetAt: resetAt ?? new Date(now).toISOString(), at: new Date(now).toISOString() };
          yield* store.entry(`${SWAPPED_PREFIX}${id}`, Swap).set(record);
          swaps.set(id, record);
          yield* Effect.promise(() => configureThread(id, p.model));
          yield* Effect.promise(() => sendToThread(id, `${label(current)} hit its usage limit, so this thread now runs on ${label(p.model)}. Continue the task from where you stopped; don't redo finished work. The thread moves back to ${label(original)} once its limit resets.`));
          done.push(`${t.title}: ${label(current)} -> ${label(p.model)}`);
        }

        // 2. Threads on a stand-in whose own model has quota again: move them back once idle.
        for (const [id, s] of swaps) {
          if (skips.has(id)) continue;
          if (outUntil({ t3Home: T3_HOME, instanceId: s.original.instanceId, model: s.original.model, marks, now })) continue;
          const t = yield* Effect.promise(() => threadLimit(id));
          // Couldn't read the thread (CLI timeout, server busy): keep the record and try on a later tick.
          if (!t.instanceId || !t.model) continue;
          if (t.status === "running") continue;
          // Someone moved it by hand since: their choice stands.
          if (t.instanceId === s.standIn.instanceId && t.model === s.standIn.model) {
            yield* Effect.promise(() => configureThread(id, s.original));
            done.push(`${t.title}: back to ${label(s.original)}`);
          }
          yield* store.entry(`${SWAPPED_PREFIX}${id}`, Swap).delete;
        }
        return done;
      }),
    );
    if (scan.outcome === "failed") return yield* stop(`scan failed: ${scan.reason}`);
    if (scan.value.length === 0) return yield* skip("nothing to do");
    return scan.value;
  }),
);
