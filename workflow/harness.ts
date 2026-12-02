// Multi-model coding harness, modelled on the Vorflux flow:
//   explore -> clarifying questions -> plan (decision cards, approval, revisions) -> HTML mockups -> build (worktree)
//   -> cross-vendor review/fix loop -> simplify -> browser test/fix loop -> CodeRabbit -> PR (asks first)
//
// Everything you are likely to change lives outside this file, so editing it needs no version bump:
//   ~/.t3/harness/harnesses/<name>.json        model per step, runtime modes, stages on/off, loop limits
//   ~/.t3/harness/prompts/<step>.md            prompt per step ({{placeholders}}; common.md is prepended)
//   <project>/.t3/harness.json                 per project: { "harness": "quick", ...overrides }
//   <project>/.t3/harness/prompts/<step>.md    per-project prompt override
//
// Start a run:
//   t3 workflow start harness --input '{"project":"/abs/path","task":"..."}' --key <unique-key>
//   optional input: "harness": "quick", "baseRef": "main", "thread": "<id of a thread to explore in>"
import { readFileSync, existsSync, mkdirSync, appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";

const { workflow, step, agent, ask, stop, title, tags, subject } = T3;

// Same home as install.sh and the Console: T3CODE_HOME when set, else ~/.t3.
const HARNESS_HOME = join(globalThis.process?.env?.T3CODE_HOME ?? join(homedir(), ".t3"), "harness");
// Shown as a link on every question card. The Harness Console (`t3-harness-console`) answers the same
// questions with checkboxes, side-by-side mockups and inline plan review.
const CONSOLE_URL = `http://127.0.0.1:${globalThis.process?.env?.HARNESS_CONSOLE_PORT ?? 4317}/#inbox`;
const CONSOLE_LINK = [{ label: "Open in Harness Console", url: CONSOLE_URL }];
const PROMPTS = ["common", "explore", "clarify", "plan", "design", "build", "review", "fix", "simplify", "test", "coderabbit", "pr"];
const ROLES = ["explore", "plan", "design", "build", "review", "test"];

const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {});

// Two-level merge: a key in `b` replaces the same key in `a`, except plain objects, which merge one level
// (so { "roles": { "review": {...} } } replaces only the review role).
function merge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) {
    const both = v && a[k] && typeof v === "object" && typeof a[k] === "object" && !Array.isArray(v);
    out[k] = both ? { ...a[k], ...v } : v;
  }
  return out;
}

function loadHarness(name, seen = []) {
  if (seen.includes(name)) throw new Error(`harness "inherits" loop: ${[...seen, name].join(" > ")}`);
  const file = join(HARNESS_HOME, "harnesses", `${name}.json`);
  if (!existsSync(file)) throw new Error(`no harness config at ${file}`);
  const own = readJson(file);
  return own.inherits ? merge(loadHarness(own.inherits, [...seen, name]), own) : own;
}

const git = (cwd, args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

// Reads config and prompts once per run; the result is journaled, so replays use the same values.
function setupRun(payload, runId) {
  const project = resolve(payload.project.replace(/^~(?=\/|$)/, homedir()));
  if (!existsSync(project)) throw new Error(`project folder not found: ${project}`);
  const local = readJson(join(project, ".t3", "harness.json"));
  const harness = payload.harness ?? local.harness ?? "full";
  const { harness: _ignored, ...overrides } = local;
  const config = merge(loadHarness(harness), overrides);
  for (const r of ROLES) if (!config.roles?.[r]?.model) throw new Error(`harness "${harness}" has no model for role "${r}"`);

  const baseRef = payload.baseRef ?? git(project, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const artifacts = join(project, ".t3", "harness", "runs", runId);
  mkdirSync(artifacts, { recursive: true });
  // Keep run files out of git with the local exclude file (never touches tracked files).
  const exclude = resolve(project, git(project, ["rev-parse", "--git-path", "info/exclude"]));
  mkdirSync(dirname(exclude), { recursive: true });
  if (!(existsSync(exclude) && readFileSync(exclude, "utf8").includes(".t3/harness/runs/"))) {
    appendFileSync(exclude, "\n.t3/harness/runs/\n");
  }

  const prompts = {};
  for (const name of PROMPTS) {
    const file = [join(project, ".t3", "harness", "prompts", `${name}.md`), join(HARNESS_HOME, "prompts", `${name}.md`)].find(existsSync);
    if (!file) throw new Error(`missing prompt ${name}.md`);
    prompts[name] = readFileSync(file, "utf8");
  }
  return { project, artifacts, baseRef, harness, config: JSON.stringify(config), prompts };
}

const render = (tpl, vars) => tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] === undefined ? "" : String(vars[k])));

const Setup = Schema.Struct({
  project: Schema.String,
  artifacts: Schema.String,
  baseRef: Schema.String,
  harness: Schema.String,
  config: Schema.String,
  prompts: Schema.Record(Schema.String, Schema.String),
});
const Option_ = Schema.Struct({ label: Schema.String, description: Schema.String, recommended: Schema.Boolean });
const Decision = Schema.Struct({ question: Schema.String, why: Schema.String, options: Schema.Array(Option_) });
const Question = Schema.Struct({
  question: Schema.String,
  why: Schema.String,
  area: Schema.Literals(["product", "design", "technical"]),
  multiSelect: Schema.Boolean,
  options: Schema.Array(Option_),
});
const ClarifyOut = Schema.Struct({ questions: Schema.Array(Question), assumptions: Schema.Array(Schema.String) });
const VariantOption = Schema.Struct({ key: Schema.String, title: Schema.String, description: Schema.String, recommended: Schema.Boolean, link: Schema.String });
const VariantChoice = Schema.Struct({ key: Schema.String, title: Schema.String, question: Schema.String, options: Schema.Array(VariantOption) });
const PlanOut = Schema.Struct({ planPath: Schema.String, summary: Schema.String, hasUi: Schema.Boolean, decisions: Schema.Array(Decision) });
const DesignOut = Schema.Struct({
  indexPath: Schema.String,
  designPlanPath: Schema.String,
  screenshots: Schema.Array(Schema.String),
  summary: Schema.String,
  choices: Schema.Array(VariantChoice),
});
const BuildOut = Schema.Struct({
  branch: Schema.String,
  worktreePath: Schema.String,
  summary: Schema.String,
  checks: Schema.Array(Schema.String),
  notVerified: Schema.Array(Schema.String),
});
const Finding = Schema.Struct({
  severity: Schema.Literals(["blocking", "major", "minor"]),
  file: Schema.String,
  line: Schema.optional(Schema.NullOr(Schema.Number)),
  summary: Schema.String,
});
const ReviewOut = Schema.Struct({ verdict: Schema.Literals(["clean", "changes"]), findings: Schema.Array(Finding) });
const TestOut = Schema.Struct({
  status: Schema.Literals(["PASSED", "PARTIAL", "FAILED", "BLOCKED"]),
  reportPath: Schema.String,
  failures: Schema.Array(Schema.String),
  notTested: Schema.Array(Schema.String),
});
const Summary = Schema.Struct({ summary: Schema.String });
const PrOut = Schema.Struct({ url: Schema.String });

workflow(
  "harness",
  {
    version: 4,
    payload: Schema.Struct({
      project: Schema.String,
      task: Schema.String,
      harness: Schema.optional(Schema.String),
      baseRef: Schema.optional(Schema.String),
      // An existing thread to explore in (its id), so the run starts from a chat you already had.
      thread: Schema.optional(Schema.String),
    }),
    asks: { clarify: "Clarifying question", decision: "Plan decision", variant: "Mockup option", approval: "Approve plan and mockups", pr: "Open pull request" },
  },
  Effect.fn(function* (payload, run) {
    yield* title(`Harness: ${payload.task.slice(0, 150)}`);
    const setup = yield* step("setup", { returns: Setup }, Effect.sync(() => setupRun(payload, run.id)));
    const cfg = JSON.parse(setup.config);
    yield* tags([`harness:${setup.harness}`]);

    const project = setup.project;
    const base = { task: payload.task, project, artifacts: setup.artifacts, baseRef: setup.baseRef };
    const brief = (name, vars = {}) => render(`${setup.prompts.common}\n\n${setup.prompts[name]}`, { ...base, ...vars });
    const newThread = (r) => ({ project, model: cfg.roles[r], runtimeMode: cfg.runtimeModes?.[r] ?? "auto" });

    // One question card. Multi-select questions get a "Several" choice whose text names the options that apply
    // (the Harness Console sends real multi-select answers in that same shape). Returns "question\n  Owner: answer".
    const askOne = (name, kind, q) =>
      Effect.gen(function* () {
        const choices = q.options.map((o) => ({ value: o.label, description: `${o.recommended ? "Recommended. " : ""}${o.description}` }));
        if (q.multiSelect) choices.push({ value: "Several", description: "More than one applies: name them", requireReason: true });
        choices.push({ value: "Other", description: "Give your own answer", requireReason: true });
        const answer = yield* ask(name, {
          kind,
          title: q.question.slice(0, 200),
          data: { why: q.why, area: q.area ?? null, multiSelect: !!q.multiSelect, options: q.options, ...(q.extra ?? {}) },
          links: CONSOLE_LINK,
          choices,
        });
        const said = Option.isNone(answer)
          ? "no answer: use the recommended option"
          : `${answer.value.choice}${answer.value.reason ? ` (${answer.value.reason})` : ""}`;
        return `- ${q.question}\n  Owner: ${said}`;
      });

    // 1. Explore (read-only by brief).
    const explore = payload.thread
      ? yield* agent("explore", { thread: { threadId: payload.thread, environmentId: null }, brief: brief("explore"), timeout: "1 hour" })
      : yield* agent("explore", { ...newThread("explore"), brief: brief("explore"), timeout: "1 hour" });

    // 1b. Clarifying questions on the explore thread, answered before anything is planned.
    let clarifications = "";
    if (cfg.stages.clarify) {
      const clarify = yield* agent("clarify", { thread: explore.thread, brief: brief("clarify"), returns: ClarifyOut, timeout: "1 hour" });
      const answers = [];
      for (const [i, q] of clarify.value.questions.slice(0, 8).entries()) answers.push(yield* askOne(`clarify-${i + 1}`, "clarify", q));
      const assumed = clarify.value.assumptions.map((a) => `- ${a}`).join("\n");
      clarifications =
        (answers.length ? `The owner answered these clarifying questions; follow the answers:\n${answers.join("\n")}\n` : "") +
        (assumed ? `\nAssumptions taken without asking (the owner may override them at approval):\n${assumed}\n` : "");
    }

    // 2. Plan, with decision cards, optional mockups and an approval gate. Each revision is a new plan file.
    let version = 1;
    let notes = "";
    let plan = yield* agent("plan-v1", {
      ...newThread("plan"),
      brief: brief("plan", { version, explore: explore.value, clarifications }),
      returns: PlanOut,
      timeout: "3 hours",
    });
    const planThread = plan.thread;
    let design = undefined;
    let designThread = undefined;
    let variantPicks = "";

    while (true) {
      // Owner decisions: one card per question, then the planner folds the answers in (at most 3 rounds).
      for (let round = 1; round <= 3 && plan.value.decisions.length > 0; round++) {
        const answers = [];
        for (const [i, d] of plan.value.decisions.entries()) {
          answers.push(yield* askOne(`decide-v${version}-r${round}-${i + 1}`, "decision", { ...d, multiSelect: false }));
        }
        plan = yield* agent(`plan-v${version}-decided-${round}`, {
          thread: planThread,
          brief:
            `The owner answered your decisions:\n${answers.join("\n")}\n\n` +
            `Update ${plan.value.planPath} with these answers, including the "Owner decisions applied" section. ` +
            "Return the same fields. List a decision again only if an answer raised a genuinely new owner question.",
          returns: PlanOut,
          timeout: "2 hours",
        });
      }

      // Mockups, only for work with a user interface.
      if (cfg.stages.design && plan.value.hasUi) {
        const designBrief = brief("design", {
          version,
          plan_path: plan.value.planPath,
          notes: notes ? `Owner notes on the previous version, apply them:\n${notes}` : "",
        });
        design = designThread
          ? yield* agent(`design-v${version}`, { thread: designThread, brief: designBrief, returns: DesignOut, timeout: "3 hours" })
          : yield* agent(`design-v${version}`, { ...newThread("design"), brief: designBrief, returns: DesignOut, timeout: "3 hours" });
        designThread = design.thread;
      } else {
        design = undefined; // a revised plan with no UI must not carry the earlier version's mockups forward
      }

      // Mockup options: one card per section with variations; the picks go to the builder.
      let picks = "";
      if (design && design.value.choices.length > 0) {
        const said = [];
        for (const [i, c] of design.value.choices.entries()) {
          said.push(
            yield* askOne(`variant-v${version}-${i + 1}`, "variant", {
              question: `${c.title}: ${c.question}`,
              why: `Mockups: ${design.value.indexPath}`,
              area: "design",
              multiSelect: false,
              // `link` is the mockup file, absolute, so the Console can show the options side by side.
              options: c.options.map((o) => ({
                label: o.title,
                description: `${o.description} (${o.link})`,
                recommended: o.recommended,
                link: resolve(dirname(design.value.indexPath), o.link),
              })),
              extra: { mockups: design.value.indexPath },
            }),
          );
        }
        picks = said.join("\n");
      }
      variantPicks = picks;

      if (!cfg.stages.planApproval) break;
      const verdict = yield* ask(`approve-v${version}`, {
        kind: "approval",
        title: `Approve plan v${version}${design ? " and mockups" : ""}?`,
        data: { summary: plan.value.summary, plan: plan.value.planPath, mockups: design ? design.value.indexPath : null },
        links: CONSOLE_LINK,
        choices: [
          { value: "Approve", description: "Build it" },
          { value: "Revise", description: "Write your notes; the planner writes the next version", requireReason: true },
          { value: "Stop", description: "End this run" },
        ],
      });
      if (Option.isNone(verdict) || verdict.value.choice === "Stop") return yield* stop("plan not approved");
      if (verdict.value.choice === "Approve") break;
      if (version >= cfg.limits.planVersions) return yield* stop(`no approval after ${version} plan versions`);
      notes = verdict.value.reason ?? "";
      version += 1;
      plan = yield* agent(`plan-v${version}`, {
        thread: planThread,
        brief: brief("plan", {
          version,
          explore: "(the explore notes are earlier in this thread)",
          notes:
            `Owner notes on version ${version - 1}, apply them and keep everything else:\n${notes}` +
            (variantPicks ? `\n\nThe owner's picks among the mockup options:\n${variantPicks}` : ""),
        }),
        returns: PlanOut,
        timeout: "3 hours",
      });
    }

    const planVars = {
      plan_path: plan.value.planPath,
      design_line: design
        ? ` and the approved mockups in \`${design.value.indexPath}\`` +
          (variantPicks ? `. Where a screen has several mockup options, build the one the owner picked:\n${variantPicks}\n` : "")
        : "",
    };

    // 3. Build in its own worktree; later fix rounds continue this same thread and worktree.
    const build = yield* agent("build", {
      ...newThread("build"),
      brief: brief("build", planVars),
      workspace: { type: "worktree", baseRef: setup.baseRef },
      returns: BuildOut,
      timeout: "6 hours",
    });
    const branch = build.value.branch;
    const fix = (name, label, findings) =>
      agent(name, { thread: build.thread, brief: brief("fix", { label, findings }), returns: Summary, timeout: "3 hours" });

    // 4. Cross-vendor review, each round in a fresh worktree of the build branch.
    let review = undefined;
    let previous = "";
    for (let r = 1; r <= cfg.limits.reviewRounds; r++) {
      review = yield* agent(`review-${r}`, {
        ...newThread("review"),
        brief: brief("review", { ...planVars, round: r, branch, previous }),
        workspace: { type: "worktree", baseRef: branch },
        returns: ReviewOut,
        timeout: "2 hours",
      });
      const open = review.value.findings.filter((f) => f.severity !== "minor");
      if (review.value.verdict === "clean" || open.length === 0 || r === cfg.limits.reviewRounds) break;
      yield* fix(`fix-review-${r}`, `review round ${r}`, JSON.stringify(review.value.findings, null, 2));
      previous = `Findings from round ${r}; check each one is really fixed:\n${JSON.stringify(open, null, 2)}`;
    }

    // 5. Simplify, by the builder.
    if (cfg.stages.simplify) {
      yield* agent("simplify", { thread: build.thread, brief: brief("simplify"), returns: Summary, timeout: "1 hour" });
    }

    // 6. Test the branch in a real browser; failures go back to the builder.
    let test = undefined;
    for (let t = 1; t <= cfg.limits.testRounds; t++) {
      test = yield* agent(`test-${t}`, {
        ...newThread("test"),
        brief: brief("test", { ...planVars, round: t, branch }),
        workspace: { type: "worktree", baseRef: branch },
        returns: TestOut,
        timeout: "3 hours",
      });
      if (["PASSED", "BLOCKED"].includes(test.value.status) || t === cfg.limits.testRounds) break;
      yield* fix(`fix-test-${t}`, `test round ${t}`, `${test.value.failures.join("\n")}\n\nFull report: ${test.value.reportPath}`);
    }

    // 7. CodeRabbit before anything is pushed.
    const coderabbit = cfg.stages.coderabbit
      ? yield* agent("coderabbit", { thread: build.thread, brief: brief("coderabbit"), returns: Summary, timeout: "2 hours" })
      : undefined;

    // 8. Pull request, only after the owner says so.
    const openFindings = review ? review.value.findings.filter((f) => f.severity !== "minor").length : 0;
    let prUrl = null;
    if (cfg.stages.pr) {
      const go = yield* ask("open-pr", {
        kind: "pr",
        title: `Open a PR for ${branch}? Tests ${test ? test.value.status : "not run"}, ${openFindings} open review findings`.slice(0, 200),
        data: {
          build: build.value.summary,
          test: test ? test.value.reportPath : null,
          coderabbit: coderabbit ? coderabbit.value.summary : null,
          notVerified: build.value.notVerified,
        },
        choices: [
          { value: "Open PR", description: "Push the branch and open a pull request" },
          { value: "Keep local", description: "Leave the branch in its worktree" },
        ],
      });
      if (Option.isSome(go) && go.value.choice === "Open PR") {
        const pr = yield* agent("pr", { thread: build.thread, brief: brief("pr", { branch }), returns: PrOut, timeout: "1 hour" });
        prUrl = pr.value.url;
        // Ties the run to its pull request, so the PR's view and `t3 workflow list --subject <url>` show it.
        if (/^https?:\/\//.test(prUrl)) yield* subject(prUrl);
      }
    }

    return {
      branch,
      worktree: build.value.worktreePath,
      plan: plan.value.planPath,
      mockups: design ? design.value.indexPath : null,
      test: test ? test.value.status : null,
      testReport: test ? test.value.reportPath : null,
      openReviewFindings: openFindings,
      pr: prUrl,
      artifacts: setup.artifacts,
    };
  }),
);
