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

// Adds reports to `groups` ([{ item, reports }], kept by the caller for the whole run) and returns { fresh, repeats }.
// `fresh`: the new items. A report is compared with every wording already in a group, not only its first, so a third
// agent's phrasing still matches; one that matches a new item is noted in that item's `why`.
// `repeats`: [{ report, of }], reports in other words that match an item from an earlier call. They are not asked
// again, but the caller lists them, because matching by words can be wrong.
export function addFindings(groups, list) {
  const fresh = [];
  const repeats = [];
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
    if (known) continue;
    if (fresh.includes(group.item)) group.item.why = `${group.item.why}\nAlso reported as: ${s.summary}`;
    else repeats.push({ report: s, of: group.item });
  }
  return { fresh, repeats };
}

const SEVERITY_RANK = { blocking: 3, major: 2, minor: 1 };
const isConcreteRepro = (r) => Boolean(r && !/^unproven\b/i.test(String(r).trim()));
const lineOf = (f) => {
  if (typeof f.line === "number" && Number.isFinite(f.line)) return f.line;
  const m = /:(\d+)/.exec(f.file ?? "");
  return m ? Number(m[1]) : null;
};

// Deduplicates review findings across dual reviewers using sameFinding without mutating inputs.
// Keeps findings on distant lines separate, preserves distinct wording when merging, keeps the
// highest severity, prefers concrete repro text over "unproven", and fills missing line numbers.
export function dedupeFindings(list) {
  const groups = [];
  for (const f of list) {
    const fLine = lineOf(f);
    const group = groups.find((g) => g.reports.some((r) => {
      if (!sameFinding(r, f)) return false;
      const rLine = lineOf(r);
      return rLine == null || fLine == null || Math.abs(rLine - fLine) <= 10;
    }));
    if (!group) {
      groups.push({ item: { ...f }, reports: [f] });
      continue;
    }
    const exactSummary = group.reports.some((r) => r.summary.trim().toLowerCase() === f.summary.trim().toLowerCase());
    group.reports.push(f);
    const item = group.item;
    const prevSummary = item.summary;
    const betterRepro = isConcreteRepro(f.repro)
      ? f.repro
      : (isConcreteRepro(item.repro) ? item.repro : (f.repro ?? item.repro));
    if ((SEVERITY_RANK[f.severity] ?? 0) > (SEVERITY_RANK[item.severity] ?? 0)) {
      item.severity = f.severity;
      item.summary = exactSummary ? f.summary : `${f.summary} (also reported: ${prevSummary})`;
      if (f.line != null) item.line = f.line;
      if (betterRepro !== undefined) item.repro = betterRepro;
    } else {
      if (!exactSummary) {
        const where = fLine != null && fLine !== lineOf(item) ? ` (line ${fLine})` : "";
        item.summary = `${item.summary}; also reported${where}: ${f.summary}`;
      }
      if (item.line == null && f.line != null) item.line = f.line;
      if (!isConcreteRepro(item.repro) && isConcreteRepro(f.repro)) item.repro = f.repro;
    }
  }
  return groups.map((g) => g.item);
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
    return [{ id: String(c.id), severity: (m[1] ?? m[2]).toLowerCase(), file: c.path ?? "", line: c.line ?? c.original_line ?? null, url: c.html_url ?? "", body: String(c.body).slice(0, 4000) }];
  });
}

// Findings CodeRabbit lists only in a review's text (outside the changed lines), as
// "<li><div><strong>title</strong></div><div><code>file</code>, lines ... · <strong>Major</strong> ...": the critical
// and major ones, from the rows of pulls/<n>/reviews. The id
// includes the review's, so one a later review raises again counts as new.
const BODY_FINDING = /<li><div><strong>(.*?)<\/strong><\/div>\s*<div><code>(.*?)<\/code>(.*?)<\/div>([\s\S]*?)(?=<li><div><strong>|$)/g;
export function seriousInReviews(rows) {
  return rows.flatMap((r) => {
    if (r.user?.login !== CODERABBIT) return [];
    return [...String(r.body ?? "").matchAll(BODY_FINDING)].flatMap(([, title, file, meta, rest]) => {
      const severity = /<strong>(critical|major)<\/strong>/i.exec(meta)?.[1];
      return severity ? [{ id: `${r.id}: ${file}: ${title}`, severity: severity.toLowerCase(), file, line: null, url: r.html_url ?? "", body: `${title}\n${rest}`.slice(0, 4000) }] : [];
    });
  });
}
