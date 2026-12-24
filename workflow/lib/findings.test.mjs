// node --test workflow/lib/findings.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { addFindings, seriousComments } from "./findings.mjs";

const A = { summary: "alpha beta gamma delta", why: "a" };
const B = { summary: "gamma delta epsilon zeta", why: "b" };
const C = { summary: "epsilon zeta theta iota", why: "c" };

test("a report that matches a later wording of a problem joins it, even when it is unlike the first one", () => {
  const groups = [];
  const items = addFindings(groups, [A, B, C]);
  assert.equal(items.length, 1);
  assert.equal(items[0].why, "a\nAlso reported as: gamma delta epsilon zeta\nAlso reported as: epsilon zeta theta iota");
  assert.equal(A.why, "a", "the caller's reports are left alone");
});

test("a problem handled in an earlier call is not returned again; a new one and another file are", () => {
  const groups = [];
  addFindings(groups, [A]);
  assert.deepEqual(addFindings(groups, [B, { summary: "nothing in common here", why: "" }]).map((i) => i.summary), ["nothing in common here"]);
  assert.equal(addFindings(groups, [{ ...A, file: "x.py:3" }]).length, 1);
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
  assert.deepEqual(seriousComments(rows).map((c) => [c.id, c.severity, c.line]), [[1, "major", 3], [5, "critical", 9]]);
});
