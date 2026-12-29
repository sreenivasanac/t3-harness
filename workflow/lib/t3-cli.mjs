// Calls to the t3 CLI for the harness and the limit watchdog.
// These run inside the T3 server process (workflow steps), and the t3 CLI asks that same server, so every call is
// asynchronous: a synchronous call would block the server's event loop while waiting for the server to answer.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { LIMIT_PATTERN } from "./model-limits.mjs";

const execFileAsync = promisify(execFile);
const T3_TIMEOUT_MS = 60_000;
const t3 = async (args) => (await execFileAsync("t3", args, { encoding: "utf8", timeout: T3_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 })).stdout;

// Is this thread stopped on a usage limit? Reads `t3 thread show --json` (its `error` holds the provider's message).
export async function threadLimit(threadId) {
  try {
    const shown = JSON.parse(await t3(["thread", "show", threadId, "--json", "--messages", "1"]));
    const error = shown.error ?? "";
    const t = shown.thread ?? {};
    return { limit: LIMIT_PATTERN.test(error), error, status: t.status ?? null, instanceId: t.providerInstanceId ?? null, model: t.model ?? null, createdBy: t.createdBy ?? null, title: t.title ?? "" };
  } catch (e) {
    return { limit: false, error: `could not read the thread: ${e.message}`, status: null, instanceId: null, model: null, createdBy: null, title: "" };
  }
}

// Move a thread to another model. T3 hands the conversation across on the thread's next turn; the worktree stays.
export async function configureThread(threadId, spec) {
  const args = ["thread", "configure", threadId, "--provider", spec.instanceId, "--model", spec.model];
  for (const o of spec.options ?? []) args.push("--option", `${o.id}=${o.value}`);
  await t3(args);
}

export async function sendToThread(threadId, text) {
  await t3(["thread", "send", threadId, text]);
}

// A notice for a thread that is watching (an orchestrator). A thread waiting on a question would take the message as
// its answer, so then nothing is sent. Returns "sent" or why not.
export async function notifyThread(threadId, text) {
  const shown = JSON.parse(await t3(["thread", "show", threadId, "--json", "--messages", "0"]));
  if ((shown.thread?.pendingRequestCount ?? 0) > 0) return "skipped: the thread is waiting on a question";
  await sendToThread(threadId, text);
  return "sent";
}


// A workflow run with its steps (`t3 workflow show --json`): { run, steps: [{ name, status, threadId, detail, ... }] }.
export async function workflowShow(runId) {
  return JSON.parse(await t3(["workflow", "show", runId, "--json"]));
}

// Open questions across workflow runs (`t3 workflow questions --json`). Throws on CLI error so callers can fail safe.
export async function workflowQuestions() {
  return JSON.parse(await t3(["workflow", "questions", "--json"]));
}

// Resume a paused run: its failed step runs again (an agent step continues in the same thread).
export async function resumeRun(runId) {
  await t3(["workflow", "resume", runId]);
}
