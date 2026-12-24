// Findings from different agents: telling that two reports describe one problem, and which of CodeRabbit's
// pull request comments are serious. Pure functions, used by the harness (harness.ts).

// Two reports of one problem, usually one from the reviewer and one from the tester: the same file
// (ignoring a line number) and mostly the same words.
// ponytail: word-overlap heuristic; have a model merge the list if this starts misjudging.
const words = (s) => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
export function sameFinding(a, b) {
  const file = (x) => (x.file ?? "").replace(/:\d+.*$/, "");
  if (file(a) !== file(b)) return false;
  if (a.summary.trim().toLowerCase() === b.summary.trim().toLowerCase()) return true; // also covers text with no Latin words
  const wa = words(a.summary);
  const wb = words(b.summary);
  const shared = [...wa].filter((w) => wb.has(w)).length;
  return shared / Math.max(1, Math.min(wa.size, wb.size)) >= 0.5;
}

// Adds reports to `groups` ([{ item, reports }], kept by the caller for the whole run) and returns the items that
// are new. A report is compared with every wording already in a group, not only its first, so a third agent's
// phrasing still matches. One that matches a new item is noted in that item's `why`; one that matches an item
// from an earlier call is dropped, because that item was already handled.
export function addFindings(groups, list) {
  const fresh = [];
  for (const s of list) {
    const group = groups.find((g) => g.reports.some((r) => sameFinding(r, s)));
    if (!group) {
      const item = { ...s };
      groups.push({ item, reports: [s] });
      fresh.push(item);
      continue;
    }
    const known = group.reports.some((r) => r.summary === s.summary);
    group.reports.push(s);
    if (!known && fresh.includes(group.item)) group.item.why = `${group.item.why}\nAlso reported as: ${s.summary}`;
  }
  return fresh;
}

const CODERABBIT = "coderabbitai[bot]";
// The severity is an icon named after it plus the word in bold (2026-12), or an emoji and the word (older comments).
const SEVERITY = /\/(critical|major)-\d+\.svg|(?:🔴|🟠)\s*(critical|major)/i;

// CodeRabbit's critical and major review comments, from the rows of GitHub's pulls/<n>/comments. Other people's
// comments are left out on purpose: their text would go into an agent's brief. Replies are left out too.
export function seriousComments(rows) {
  return rows.flatMap((c) => {
    if (c.user?.login !== CODERABBIT || c.in_reply_to_id) return [];
    // Only the comment's first lines: a severity word further down belongs to quoted code or text.
    const head = String(c.body ?? "").replace(/<!--[\s\S]*?-->/g, "").trim().split("\n")[0];
    const m = SEVERITY.exec(head);
    if (!m) return [];
    return [{ id: c.id, severity: (m[1] ?? m[2]).toLowerCase(), file: c.path ?? "", line: c.line ?? c.original_line ?? null, url: c.html_url ?? "", body: String(c.body).slice(0, 4000) }];
  });
}
