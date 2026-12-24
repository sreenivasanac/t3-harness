// When the harness answers its own questions with the recommended option because the owner is asleep, and the list
// of those answers the owner reads afterwards. Used by the harness (harness.ts).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The owner's night. Override in <harness home>/quiet-hours.json with any of these fields; "off": true turns it off.
// The file is read at every question, so a change reaches runs already going.
export const DEFAULT_QUIET_HOURS = { timeZone: "America/Los_Angeles", from: "22:00", to: "08:00", off: false };
// A question asked just before the night still stays open this long.
export const MIN_OPEN_MINUTES = 30;
const DAY = 24 * 60;

const minuteOf = (hhmm) => {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm));
  if (!m) throw new Error(`not a time of day: ${hhmm}`);
  return Number(m[1]) * 60 + Number(m[2]);
};
const clock = (at, timeZone) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);

// A file that can't be read or holds a bad time or zone gives the defaults: a typo must not stop a run at night.
export function readQuietHours(harnessHome) {
  try {
    const file = join(harnessHome, "quiet-hours.json");
    const hours = { ...DEFAULT_QUIET_HOURS, ...(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}) };
    // Checked first and in quotes too: a file meant to turn the night off must never leave it on.
    if (String(hours.off) === "true") return { ...DEFAULT_QUIET_HOURS, off: true };
    hours.off = false;
    minuteOf(hours.from); minuteOf(hours.to); clock(new Date(), hours.timeZone);
    return hours;
  } catch {
    return DEFAULT_QUIET_HOURS;
  }
}

// { quiet, openMinutes, time }: whether it is night now, how long a question asked now may stay open before the
// night answers it (null when quiet hours are off), and the owner's local time.
export function quietAt(hours, at = new Date()) {
  const time = clock(at, hours.timeZone);
  const from = minuteOf(hours.from);
  const to = minuteOf(hours.to);
  if (hours.off || from === to) return { quiet: false, openMinutes: null, time };
  const now = minuteOf(time);
  const quiet = from < to ? now >= from && now < to : now >= from || now < to;
  return { quiet, openMinutes: Math.max(MIN_OPEN_MINUTES, (from - now + DAY) % DAY), time };
}

const oneLine = (s) => String(s ?? "").replace(/^Recommended\.\s*/, "").replace(/\s+/g, " ").trim();
const option = (o) => `${o.label}${oneLine(o.description) ? `: ${oneLine(o.description)}` : ""}`;

const RISK_RANK = { high: 0, medium: 1, low: 2 };

export function riskOfStep(step = "") {
  const s = String(step ?? "");
  if (/merge|deploy/i.test(s)) return "high";
  if (/approve|decide|scope|verify/i.test(s)) return "medium";
  return "low";
}

// One answer the harness gave: { question, why, step, by, time, picked, others, risk }. `options` are the ones the
// question's card would have shown, as { label, description }. `note` says how it was decided, when that was not
// simply the recommended option.
export function decision({ question, why = "", step, by, time = null, picked, note = "", options, risk }) {
  const took = options.find((o) => o.label === picked);
  const level = Object.hasOwn(RISK_RANK, risk) ? risk : riskOfStep(step);
  return { question, why: oneLine(why), step, by, time, risk: level, picked: took ? option(took) : picked, note: note ?? "", others: options.filter((o) => o !== took).map(option) };
}

// `outcome`: lines on how the run came out, put first. Ranked highest risk first, preserving order inside each tier.
export function decisionsList(decisions, outcome = []) {
  const ranked = decisions
    .map((d, idx) => ({ d, idx, rank: RISK_RANK[d.risk ?? riskOfStep(d.step)] ?? RISK_RANK.low }))
    .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
    .map(({ d }) => d);
  const entries = ranked.map((d, i) => {
    const level = d.risk ?? riskOfStep(d.step);
    const tag = level === "high" ? "[HIGH RISK] " : "";
    return [
      `${i + 1}. **${tag}${d.question}** (${[d.step, d.by, d.time].filter(Boolean).join(", ")})`,
      d.why && `   - Why it was asked: ${d.why}`,
      `   - Taken: ${d.picked}`,
      ...(d.note ? ["   - How it was decided:", ...d.note.split("\n").map(oneLine).filter(Boolean).map((l) => `     - ${l}`)] : []),
      ...(d.others.length ? ["   - Other options:", ...d.others.map((o) => `     - ${o}`)] : ["   - Other options: none were given"]),
    ].filter(Boolean).join("\n");
  });
  return `# Decided for you: ${decisions.length}\n\n${outcome.length ? `${outcome.map((l) => `- ${oneLine(l)}`).join("\n")}\n\n` : ""}The harness took these answers itself, the recommended option unless a note says how it was decided. Ranked highest risk first.\n\n${entries.join("\n")}\n`;
}
