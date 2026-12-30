// node --test workflow/lib/findings.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { addFindings, dedupeFindings, seriousComments, seriousInReviews } from "./findings.mjs";

const A = { summary: "alpha beta gamma delta", why: "a" };
const B = { summary: "gamma delta epsilon zeta", why: "b" };
const C = { summary: "epsilon zeta theta iota", why: "c" };

test("a report that matches a later wording of a problem joins it, even when it is unlike the first one", () => {
  const groups = [];
  const { fresh: items } = addFindings(groups, [A, B, C]);
  assert.equal(items.length, 1);
  assert.equal(items[0].why, "a\nAlso reported as: gamma delta epsilon zeta\nAlso reported as: epsilon zeta theta iota");
  assert.equal(A.why, "a", "the caller's reports are left alone");
});

test("a problem handled in an earlier call is listed as a repeat; a new one and another file are fresh", () => {
  const groups = [];
  addFindings(groups, [A]);
  const { fresh, repeats } = addFindings(groups, [B, A, { summary: "nothing in common here", why: "" }]);
  assert.deepEqual(fresh.map((i) => i.summary), ["nothing in common here"]);
  assert.deepEqual(repeats.map((r) => [r.report.summary, r.of.summary]), [[B.summary, A.summary]], "the same words again are not listed");
  assert.equal(addFindings(groups, [{ ...A, file: "x.py:3" }]).fresh.length, 1);
});

const bot = { login: "coderabbitai[bot]" };
const icon = (s, word) => `<!-- coderabbit-ai-generated:v1 -->\n\n**<picture><img src="https://x/review-comment-icons-v1/${s}-16.svg" width="16"></picture> ${word}** · **Security**\n\nText`;
test("only CodeRabbit's own critical and major comments count", () => {
  const rows = [
    { id: 1, user: bot, path: "a.py", line: 3, html_url: "u1", body: icon("major", "Major") },
    { id: 2, user: bot, path: "a.py", line: 4, body: icon("amber", "Minor") + "\n🔴 Critical in quoted text" },
    { id: 3, user: { login: "someone" }, path: "a.py", line: 5, body: icon("critical", "Critical") },
    { id: 4, user: bot, in_reply_to_id: 1, path: "a.py", line: 3, body: icon("major", "Major") },
    { id: 5, user: bot, path: "b.py", line: null, original_line: 9, body: "_⚠️ Potential issue_ | _🔴 Critical_\n\nText" },
  ];
  assert.deepEqual(seriousComments(rows).map((c) => [c.id, c.severity, c.line]), [["1", "major", 3], ["5", "critical", 9]]);
});

test("serious findings that are only in a review's text count too", () => {
  const li = (title, severity) => `<li><div><strong>${title}</strong></div>\n<div><code>a.ts</code>, lines <code>6–9</code> · <strong>Security &amp; Privacy</strong> · <strong>${severity}</strong> · <strong>Quick win</strong></div>\n<div>Details of ${title}.</div></li>\n`;
  const body = `## Review comments\n<ol>\n${li("One", "Minor")}${li("Two", "Major")}${li("Three", "Trivial")}</ol>`;
  const found = seriousInReviews([{ id: 7, user: bot, body, html_url: "r1" }, { user: { login: "someone" }, body }]);
  assert.deepEqual(found.map((f) => [f.id, f.severity, f.file]), [["7: a.ts: Two", "major", "a.ts"]]);
  assert.match(found[0].body, /Details of Two/);
  assert.doesNotMatch(found[0].body, /Three/);
});

test("dedupeFindings merges dual-reviewer duplicates without mutating inputs", () => {
  const f1 = { severity: "major", file: "backend/app.py:12", line: null, summary: "missing validation for invalid quote budget", repro: "unproven (read only)" };
  const f2 = { severity: "blocking", file: "backend/app.py:14", line: 14, summary: "missing validation for invalid quote budget", repro: "pytest tests/test_quote.py" };
  const f3 = { severity: "major", file: "backend/app.py:40", line: 40, summary: "unbounded retry timeout leaks sockets", repro: "pytest tests/test_retry.py" };
  const f4 = { severity: "major", file: "backend/other.py:12", line: 12, summary: "missing validation for invalid quote budget", repro: "pytest tests/test_other.py" };
  const out = dedupeFindings([f1, f2, f3, f4]);
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], {
    severity: "blocking",
    file: "backend/app.py:12",
    line: 14,
    summary: "missing validation for invalid quote budget",
    repro: "pytest tests/test_quote.py",
  });
  assert.equal(out[1].summary, f3.summary);
  assert.equal(out[2].file, f4.file);
  assert.equal(f1.severity, "major");
  assert.equal(f1.line, null);
  assert.equal(f1.repro, "unproven (read only)");
});

test("dedupeFindings fills line and concrete repro when duplicate has equal or lower severity", () => {
  const f1 = { severity: "blocking", file: "src/x.ts", line: null, summary: "cache race drops saved entry", repro: "unproven (read only)" };
  const f2 = { severity: "major", file: "src/x.ts:88", line: 88, summary: "cache race drops saved entry cleanly", repro: "node --test x.test.mjs" };
  const [merged] = dedupeFindings([f1, f2]);
  assert.equal(merged.severity, "blocking");
  assert.equal(merged.line, 88);
  assert.equal(merged.repro, "node --test x.test.mjs");
  assert.match(merged.summary, /cache race drops saved entry cleanly/);
});

test("dedupeFindings keeps similar findings on distant lines separate", () => {
  const readLoop = { severity: "major", file: "io.py", line: 20, summary: "read retry loop never terminates" };
  const writeLoop = { severity: "major", file: "io.py", line: 80, summary: "write retry loop never terminates" };
  const out = dedupeFindings([readLoop, writeLoop]);
  assert.equal(out.length, 2);
  assert.equal(out[0].line, 20);
  assert.equal(out[1].line, 80);
});

test("dedupeFindings anchors line proximity to retained item without chaining", () => {
  const a = { severity: "major", file: "io.py", line: 10, summary: "retry loop never terminates cleanly" };
  const b = { severity: "major", file: "io.py", line: 18, summary: "retry loop never terminates quickly" };
  const c = { severity: "major", file: "io.py", line: 27, summary: "retry loop never terminates safely" };
  const out = dedupeFindings([a, b, c]);
  assert.equal(out.length, 2);
  assert.equal(out[0].line, 10);
  assert.equal(out[1].line, 27);
});

test("dedupeFindings preserves accumulated wording when severity increases on repeated summary", () => {
  const a = { severity: "major", file: "io.py", line: 20, summary: "read retry loop never terminates" };
  const b = { severity: "major", file: "io.py", line: 25, summary: "write retry loop never terminates" };
  const c = { severity: "blocking", file: "io.py", line: 20, summary: "read retry loop never terminates" };
  const [merged] = dedupeFindings([a, b, c]);
  assert.equal(merged.severity, "blocking");
  assert.match(merged.summary, /read retry loop never terminates/);
  assert.match(merged.summary, /write retry loop never terminates/);
});
