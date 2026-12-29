// Limit watchdog: keeps threads you started yourself (an orchestrator, a long chat) going when their model hits its
// 5-hour or weekly limit, and moves them back once the limit resets. Harness step threads are left to the harness,
// which routes around limits itself (harness.ts, `routed`).
//
// Every 5 minutes, one step:
//   1. finds threads whose latest turn stopped on a usage limit (T3's own records, read-only), records the limit for
//      every workflow (store `limits/<instance>/<bucket>`), moves the thread to the first stand-in in
//      ~/.t3/harness/fallbacks.json whose account has quota (`t3 thread configure`; T3 hands the conversation
//      across and the worktree stays), and tells it to carry on;
//   2. moves each such thread back to its own model once that limit has reset and the thread is idle;
//   3. repairs harness runs that paused with a thread to notify (`notifyThread`): when the failed step's model is
//      out of quota, it moves that step's thread to a model with quota and resumes the run; any other pause is
//      reported to the notify thread once, so an orchestrator never waits on a run that has stopped.
// A tick with nothing to do ends as skipped, so it stays out of run lists.
//
// Leave a thread alone: `t3 workflow store set watchdog/skip/<thread id> true`.
// See what it moved: `t3 workflow store list watchdog/swapped/`.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { pickModel, readFallbacks, threadModel, hitDetails, outUntil, knownOut, label } from "./lib/model-limits.mjs";
import { threadLimit, configureThread, sendToThread, notifyThread, workflowShow, workflowQuestions, resumeRun } from "./lib/t3-cli.mjs";
import { reconcileRunCaffeinate, shouldDropOutboxEntry } from "./lib/guards.mjs";

const { workflow, step, skip, stop, store, runs, every, Tick } = T3;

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
// Written by the harness for runs started with notifyThread: harness/notify/<run id> = thread id.
const NOTIFY_PREFIX = "harness/notify/";
// The pause (its detail) already reported per run, so each pause is reported once.
const PAUSE_PREFIX = "watchdog/paused/";
// Runs moved to a model with quota whose resume hasn't gone through yet: resumed on a later tick.
const RESUME_PREFIX = "watchdog/resume/";
// Notices waiting to be delivered: watchdog/outbox/<run id> = { thread, text }.
const OUTBOX_PREFIX = "watchdog/outbox/";
// Which harness role a step's thread plays, from the step's name, for picking a stand-in.
const CHECK_STEP = /^(review|polish|test|risk|plancheck|plan-check|planreview)/i;
const roleOfStep = (name) => (CHECK_STEP.test(name) ? (/^plan/i.test(name) ? "planReview" : "review") : /^(build|fix)/i.test(name) ? "build" : /^plan/i.test(name) ? "plan" : "thread");

const ModelSpec = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String, value: Schema.Union([Schema.String, Schema.Number, Schema.Boolean]) }))),
});
const LimitMark = Schema.Struct({ resetAt: Schema.String, seenAt: Schema.String });
const Outbox = Schema.Struct({
  thread: Schema.String,
  text: Schema.String,
  runId: Schema.optional(Schema.String),
  wait: Schema.optional(Schema.String),
  waitPrefix: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literals(["ask", "pause", "resume", "ended"])),
  queuedAt: Schema.optional(Schema.String),
});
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
  { version: 3, payload: Tick, triggers: [every("5 minutes")] },
  Effect.fn(function* () {
    // step.try: a scan that fails ends this tick (stopped, with the reason) instead of pausing it to be replayed later.
    const scan = yield* step.try(
      "scan",
      { returns: Schema.Array(Schema.String) },
      Effect.gen(function* () {
        const done = [];
        const now = Date.now();
        const marks = (yield* store.entries(LIMITS_PREFIX, LimitMark)).map((r) => ({ key: r.key.slice(LIMITS_PREFIX.length), resetAt: r.value.resetAt, seenAt: r.value.seenAt }));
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
            marks.push({ key: `${current.instanceId}/${hit.bucket}`, resetAt: hit.resetAt, seenAt: new Date(now).toISOString() });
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

        // 3. Harness runs paused while an orchestrator follows them.
        const openQuestions = yield* Effect.promise(() => workflowQuestions().catch(() => null));
        const runningHarness = yield* runs({ workflow: "harness", status: "running" });
        const waitingHarness = yield* runs({ workflow: "harness", status: "waiting" });
        const pausedHarness = yield* runs({ workflow: "harness", status: "paused" });
        const followed = new Map((yield* store.entries(NOTIFY_PREFIX, Schema.String)).map((r) => [r.key.slice(NOTIFY_PREFIX.length), r.value]));
        if (followed.size > 0) {
          const reported = new Map((yield* store.entries(PAUSE_PREFIX, Schema.String)).map((r) => [r.key.slice(PAUSE_PREFIX.length), r.value]));
          const resuming = new Map((yield* store.entries(RESUME_PREFIX, Schema.String)).map((r) => [r.key.slice(RESUME_PREFIX.length), r.value]));
          for (const run of pausedHarness) {
            const notify = followed.get(run.id);
            if (!notify) continue;
            const shown = yield* Effect.promise(() => workflowShow(run.id).catch(() => null));
            if (!shown) continue;
            const failed = [...shown.steps].reverse().find((s) => s.status === "failed" && s.threadId);
            if (failed && !skips.has(failed.threadId)) {
              const t = yield* Effect.promise(() => threadLimit(failed.threadId));
              const cur = threadModel(T3_HOME, failed.threadId) ?? (t.instanceId && t.model ? { instanceId: t.instanceId, model: t.model } : null);
              // After a move, the thread's last error still names the model it left, so only the quota of the model it
              // was moved to counts.
              const lastErrorCounts = t.limit && !resuming.has(run.id);
              const out = cur && (lastErrorCounts || knownOut({ t3Home: T3_HOME, instanceId: cur.instanceId, model: cur.model, marks, now }));
              let move = null;
              if (cur && out && t.status !== "running") {
                // A checker never takes the model that finished the build; the other builders only as a last resort.
                const role = roleOfStep(failed.name);
                const builds = role === "review" ? shown.steps.filter((s) => /^(build|fix)/i.test(s.name) && s.threadId) : [];
                const lastDone = [...builds].reverse().find((s) => s.status === "completed");
                const modelOf = (s) => threadModel(T3_HOME, s.threadId)?.model;
                const exclude = lastDone && modelOf(lastDone) ? [modelOf(lastDone)] : [];
                const avoid = builds.map(modelOf).filter(Boolean);
                const p = pickModel({ primary: cur, role, fallbacks, exclude, avoid, skip: [cur], t3Home: T3_HOME, marks, now });
                if (p) {
                  move = `${failed.name}: ${label(cur)} -> ${label(p.model)}`;
                  // Recorded first: if the resume below fails, a later tick resumes the run on the model moved to.
                  yield* store.entry(`${RESUME_PREFIX}${run.id}`, Schema.String).set(move);
                  yield* Effect.promise(() => configureThread(failed.threadId, p.model));
                }
              }
              const pending = move ?? (!out ? resuming.get(run.id) : undefined);
              if (pending) {
                const resumed = yield* Effect.promise(() => resumeRun(run.id).then(() => true, () => false));
                if (resumed) {
                  yield* store.entry(`${RESUME_PREFIX}${run.id}`, Schema.String).delete;
                  yield* store.entry(`${PAUSE_PREFIX}${run.id}`, Schema.String).delete;
                  yield* store.entry(`${OUTBOX_PREFIX}${run.id}`, Outbox).set({ thread: notify, text: `Harness run ${run.id} had paused because a model ran out of quota. The watchdog moved ${pending} and resumed the run.`, runId: run.id, kind: "resume", queuedAt: new Date(now).toISOString() });
                  done.push(`harness ${run.id}: resumed after moving ${pending}`);
                }
                continue;
              }
            }
            if (reported.get(run.id) !== run.detail) {
              yield* store.entry(`${PAUSE_PREFIX}${run.id}`, Schema.String).set(run.detail ?? "");
              yield* store.entry(`${OUTBOX_PREFIX}${run.id}`, Outbox).set({ thread: notify, text: `Harness run ${run.id} paused: ${run.detail ?? "no detail"}. If a usage limit caused it, the watchdog resumes it once a model it may use has quota; otherwise it needs a look: t3 workflow show ${run.id}, then t3 workflow resume ${run.id}.`, runId: run.id, kind: "pause", queuedAt: new Date(now).toISOString() });
              done.push(`harness ${run.id}: paused, telling ${notify}`);
            }
          }
        }

        // 3b. Reconcile macOS sleep prevention (keep caffeinate -ims only for running/non-question waiting runs).
        const questionRunIds = openQuestions ? new Set(openQuestions.map((q) => q.runId)) : null;
        const awakeRunIds = new Set([
          ...runningHarness.map((r) => r.id),
          ...waitingHarness.filter((r) => !questionRunIds?.has(r.id)).map((r) => r.id),
        ]);
        reconcileRunCaffeinate(HARNESS_HOME, awakeRunIds);

        // 4. Deliver notices; drop stale ask/pause alerts so orchestrators never wake on resolved prompts.
        const pausedRunIds = new Set(pausedHarness.map((r) => r.id));
        for (const { key, value } of yield* store.entries(OUTBOX_PREFIX, Outbox)) {
          const check = shouldDropOutboxEntry(value, { openQuestions, pausedRunIds, now });
          if (check.drop) {
            yield* store.entry(key, Outbox).delete;
            done.push(`dropped stale outbox ${key}: ${check.reason}`);
            continue;
          }
          if (check.defer) continue;
          const sent = yield* Effect.promise(() => notifyThread(value.thread, value.text).catch(() => "failed"));
          if (sent === "sent") yield* store.entry(key, Outbox).delete;
        }
        return done;
      }),
    );
    if (scan.outcome === "failed") return yield* stop(`scan failed: ${scan.reason}`);
    if (scan.value.length === 0) return yield* skip("nothing to do");
    return scan.value;
  }),
);
