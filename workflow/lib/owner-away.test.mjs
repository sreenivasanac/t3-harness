// node --test workflow/lib/owner-away.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_QUIET_HOURS as H, readQuietHours, quietAt, decision, decisionsList } from "./owner-away.mjs";

const at = (iso) => quietAt(H, new Date(iso));

test("night is 10 PM to 8 AM in California, in winter and summer time", () => {
  assert.equal(at("2026-12-25T05:59:00Z").quiet, false); // 21:59 PST
  assert.equal(at("2026-12-25T06:00:00Z").quiet, true); // 22:00 PST
  assert.equal(at("2026-12-25T08:00:00Z").quiet, true); // midnight
  assert.equal(at("2026-12-25T15:59:00Z").quiet, true); // 07:59 PST
  assert.equal(at("2026-12-25T16:00:00Z").quiet, false); // 08:00 PST
  assert.equal(at("2026-07-01T05:00:00Z").quiet, true); // 22:00 PDT
  assert.equal(at("2026-07-01T15:00:00Z").quiet, false); // 08:00 PDT
});

test("a daytime question stays open until the night, and at least half an hour", () => {
  assert.equal(at("2026-12-25T16:00:00Z").openMinutes, 14 * 60);
  assert.equal(at("2026-12-25T05:55:00Z").openMinutes, 30);
});

test("hours within one day work, and quiet hours can be off", () => {
  const day = { ...H, from: "13:00", to: "14:00" };
  assert.equal(quietAt(day, new Date("2026-12-25T21:30:00Z")).quiet, true);
  assert.equal(quietAt(day, new Date("2026-12-25T22:00:00Z")).quiet, false);
  for (const h of [{ ...H, off: true }, { ...H, from: "08:00" }]) {
    const q = quietAt(h, new Date("2026-12-25T08:00:00Z"));
    assert.deepEqual([q.quiet, q.openMinutes], [false, null]);
  }
});

test("the file overrides single fields; a broken one gives the defaults", () => {
  const dir = mkdtempSync(join(tmpdir(), "quiet-"));
  const write = (s) => writeFileSync(join(dir, "quiet-hours.json"), s);
  try {
    assert.deepEqual(readQuietHours(dir), H);
    write('{"to":"07:30"}');
    assert.deepEqual(readQuietHours(dir), { ...H, to: "07:30" });
    for (const bad of ["{", '{"from":"10 PM"}', '{"timeZone":"Mars/Base"}', '{"off":"false"}']) { write(bad); assert.deepEqual(readQuietHours(dir), H); }
    for (const off of ['{"off":true}', '{"off":"true"}', '{"off":true,"from":"10 PM"}']) { write(off); assert.equal(readQuietHours(dir).off, true, off); }
  } finally { rmSync(dir, { recursive: true }); }
});

test("the list shows what was taken and every option that was not", () => {
  const options = [{ label: "A", description: "Recommended. fast" }, { label: "B", description: "slow,\nbut safe" }];
  const d = decision({ question: "Which?", why: "cost", step: "clarify-1", by: "night hours", time: "23:10", picked: "A", options });
  assert.deepEqual([d.picked, d.others], ["A: fast", ["B: slow, but safe"]]);
  const text = decisionsList([d]);
  for (const part of ["Decided for you: 1", "**Which?** (clarify-1, night hours, 23:10)", "Taken: A: fast", "- B: slow, but safe"]) assert.ok(text.includes(part), part);
  const noted = decisionsList([decision({ question: "Merge?", step: "s", by: "b", picked: "A", note: "one\ntwo", options })], ["Pull request: merged"]);
  for (const part of ["- Pull request: merged\n", "How it was decided:\n     - one\n     - two\n"]) assert.ok(noted.includes(part), part);
  assert.match(decisionsList([decision({ question: "Q", step: "s", by: "b", picked: "own judgement", options: [] })]), /none were given/);
});

test("decisions are ranked high -> medium -> low risk, preserving order within each tier", () => {
  const opts = [{ label: "A", description: "a" }];
  const items = [
    decision({ question: "Clarify 1", step: "clarify-1", by: "night", picked: "A", options: opts }),
    decision({ question: "Approve plan", step: "approve-v1", by: "night", picked: "A", options: opts }),
    decision({ question: "Merge PR", step: "merge-anyway", by: "night", picked: "A", options: opts }),
    decision({ question: "Triage", step: "triage-pick", by: "night", picked: "A", options: opts }),
    decision({ question: "Deploy first", step: "deploy-first", by: "night", picked: "A", options: opts }),
    decision({ question: "Decide 1", step: "decide-v1", by: "night", picked: "A", options: opts }),
  ];
  const text = decisionsList(items);
  const pos = (label) => {
    const idx = text.indexOf(label);
    assert.ok(idx >= 0, `missing label: ${label}`);
    return idx;
  };
  assert.ok(pos("[HIGH RISK] Merge PR") < pos("[HIGH RISK] Deploy first"));
  assert.ok(pos("[HIGH RISK] Deploy first") < pos("Approve plan"));
  assert.ok(pos("Approve plan") < pos("Decide 1"));
  assert.ok(pos("Decide 1") < pos("Clarify 1"));
  assert.ok(pos("Clarify 1") < pos("Triage"));
  // Inherited property names must not be accepted as valid risk overrides.
  const ctor = decision({ question: "Bad risk", step: "merge-anyway", by: "night", picked: "A", options: opts, risk: "constructor" });
  assert.equal(ctor.risk, "high");
});
