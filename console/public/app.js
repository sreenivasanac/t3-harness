// Harness Console page. No framework: small render functions, one per view, redrawn on navigation.
import { toAnswer, duration } from "/shared.mjs";

const POLL_MS = 5000;
const LIVE_STATUSES = ["running", "waiting", "paused"];
const main = document.getElementById("main");
let app = null; // /api/state: projects, providers, harnesses, constants
let pollTimer = null;

// ---- helpers ----
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === false || v == null) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}
// replaceChildren that skips null and false, so views can use `cond ? el : null`.
function fill(el, ...kids) { Element.prototype.replaceChildren.apply(el, kids.flat().filter((k) => k != null && k !== false)); return el; }
async function api(method, path, body) {
  const res = await fetch(path, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}
const fileUrl = (path) => `/file?path=${encodeURIComponent(path)}`;
function toast(text) {
  const el = document.getElementById("toast");
  el.textContent = text; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 4000);
}
// Runs `fn` with the button disabled, and shows a failure next to it instead of losing it.
async function busy(button, errorEl, fn) {
  button.disabled = true; if (errorEl) errorEl.textContent = "";
  try { await fn(); } catch (e) { if (errorEl) errorEl.textContent = e.message; else toast(e.message); } finally { button.disabled = false; }
}
function ago(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
const options = (items, selected) => items.map(([value, label]) => h("option", { value, selected: value === selected }, label));
const shortTitle = (t) => String(t ?? "").replace(/^Harness:\s*/, "");
function projectSelect(selected, onchange, extra = []) {
  return h("select", { onchange: (e) => onchange(e.target.value) },
    options([...extra, ...app.projects.map((p) => [p.path, `${p.title}  (${p.path.replace(/^\/Users\/[^/]+/, "~")})`])], selected));
}

// ---- Needs you ----
let inboxSignature = "";
function questionEl(q, refresh) {
  const r = q.request, d = r.data ?? {}, multi = !!d.multiSelect, key = `${q.runId}:${q.name}`;
  const details = (r.choiceDetails ?? r.choices.map((value) => ({ value }))).filter((c) => !["Other", "Several"].includes(c.value));
  const needsText = details.filter((c) => c.requireReason).map((c) => c.value);
  const freeText = r.choices.includes("Other") || needsText.length > 0;
  const error = h("p", { class: "error", role: "alert" });
  const text = freeText ? h("textarea", { rows: 3, placeholder: needsText.length ? "Notes for the planner (needed for Revise)" : "Other answer, or a note to go with your pick" }) : null;
  const send = h("button", { class: "primary", type: "submit" }, "Send answer");

  const form = h("form", {
    oninput: () => (error.textContent = ""),
    onsubmit: (e) => {
      e.preventDefault();
      const picked = [...form.querySelectorAll("input:checked")].map((i) => i.value);
      const value = toAnswer({ picked, other: text?.value ?? "", multi, needsText });
      if (value.error) return void (error.textContent = value.error);
      busy(send, error, async () => { await api("POST", "/api/answer", { runId: q.runId, name: q.name, value }); toast(`Sent: ${value.choice}`); inboxSignature = ""; await refresh(); });
    },
  },
    h("ul", { class: "options" }, details.map((c) => h("li", {}, h("label", {},
      h("input", { type: multi ? "checkbox" : "radio", name: key, value: c.value }),
      h("span", {}, c.value),
      c.description ? h("span", { class: "desc" }, c.description) : null)))),
    text ? h("label", { class: "field" }, h("span", {}, multi ? "Anything else" : needsText.length ? "Notes" : "Other answer"), text) : null,
    h("div", { class: "row actions" }, send), error);

  const extras = [];
  // Mockup options side by side, each in a sandboxed frame.
  const linked = (d.options ?? []).filter((o) => o.link);
  if (r.kind === "variant" && linked.length) {
    extras.push(h("div", { class: "frames" }, linked.map((o) => h("figure", {},
      h("figcaption", {}, o.label, o.recommended ? h("span", { class: "muted" }, "  recommended") : null, "  ", h("a", { class: "caption", href: fileUrl(o.link), target: "_blank", rel: "noopener" }, "open full size")),
      h("iframe", { src: fileUrl(o.link), title: o.label, sandbox: "allow-scripts", loading: "lazy" })))));
  }
  if (r.kind === "pr" && d.risk) {
    extras.push(
      h("p", {}, h("strong", {}, `Risk ${d.risk.score}/10 · ${d.risk.level} · ${d.risk.verdict}`)),
      d.risk.summary ? h("p", {}, d.risk.summary) : null,
      d.risk.concerns?.length ? h("ul", {}, d.risk.concerns.map((c) => h("li", {}, c))) : null,
      h("div", { class: "row" },
        d.description ? h("a", { href: fileUrl(d.description), target: "_blank", rel: "noopener" }, "Pull request description") : null,
        d.test ? h("a", { href: fileUrl(d.test), target: "_blank", rel: "noopener" }, "Test report") : null));
  }
  if (r.kind === "scope" && d.file) extras.push(h("p", { class: "caption mono" }, d.file));
  if (r.kind === "approval") {
    const reviewError = h("p", { class: "error", role: "alert" });
    const reviewLine = h("p", {});
    const showReview = (rv) => {
      fill(reviewLine, ...(rv?.status === "open"
        ? ["Review is open: ", h("a", { href: rv.url, target: "_blank", rel: "noopener" }, "go to the review"), `. Approve or send feedback there and this question is answered (${rv.files} file${rv.files === 1 ? "" : "s"}).`]
        : rv?.status === "failed" ? [h("span", { class: "error" }, `Review failed: ${rv.error}`)] : []));
    };
    showReview(q.review);
    const open = h("button", { type: "button", onclick: () => busy(open, reviewError, async () => { const { review } = await api("POST", "/api/review", { runId: q.runId, name: q.name }); showReview(review); window.open(review.url, "_blank", "noopener"); }) },
      "Review with inline comments");
    extras.push(
      d.summary ? h("p", { class: "summary" }, d.summary) : null,
      h("div", { class: "row" }, open,
        d.plan ? h("a", { href: fileUrl(d.plan), target: "_blank", rel: "noopener" }, "Plan file") : null,
        d.mockups ? h("a", { href: fileUrl(d.mockups), target: "_blank", rel: "noopener" }, "All mockups") : null),
      reviewLine, reviewError,
      h("p", { class: "caption" }, "Or answer here without inline comments:"));
  }
  return h("section", { class: "question" },
    h("h2", {}, r.title),
    d.why ? h("p", { class: "muted" }, d.why) : null,
    h("p", { class: "caption" }, [d.area, multi ? "pick any that apply" : null, q.name, ago(q.askedAt)].filter(Boolean).join(" · ")),
    extras, form);
}
async function viewInbox() {
  const list = h("div", {}, h("p", { class: "muted" }, "Loading…"));
  fill(main, h("h1", {}, "Needs you"), h("p", { class: "lede" }, "Questions your harness runs are waiting on. They also appear in T3 Code and on your phone."), list);
  inboxSignature = "";
  let loading = false; // one refresh at a time, so a slow reply never lands after a newer one
  const refresh = async () => {
    if (loading) return;
    loading = true;
    let questions;
    try { ({ questions } = await api("GET", "/api/inbox")); } catch (e) { return void fill(list, h("p", { class: "error" }, e.message)); } finally { loading = false; }
    setCount(questions.length);
    // Redraw only when the set of questions changed, so a poll never wipes what is being typed.
    const signature = questions.map((q) => `${q.runId}:${q.name}:${q.review?.status ?? ""}`).join("|");
    if (signature === inboxSignature) return;
    inboxSignature = signature;
    if (!questions.length) return void fill(list, h("p", { class: "muted" }, "Nothing is waiting. A run's clarifying questions, plan approval and PR question will appear here."));
    const groups = Map.groupBy(questions, (q) => q.runId);
    fill(list, ...[...groups.values()].map((qs) => h("div", { class: "run-group" },
      h("p", { class: "caption" }, shortTitle(qs[0].runTitle)), qs.map((q) => questionEl(q, refresh)))));
  };
  pollTimer = setInterval(refresh, POLL_MS); // set before the first await, so leaving the view always clears it
  await refresh();
}
function setCount(n) {
  const el = document.getElementById("count");
  el.hidden = n === 0; el.textContent = n; el.setAttribute("aria-label", `${n} open`);
}

// ---- Runs ----
async function viewRuns() {
  const detail = h("div", { class: "detail" });
  const body = h("tbody", {}, h("tr", {}, h("td", { colSpan: 3, class: "muted" }, "Loading…")));
  fill(main, h("h1", {}, "Runs"), h("p", { class: "lede" }, "The latest harness runs on this machine."),
    h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Task"), h("th", {}, "Status"), h("th", {}, "Started"))), body)), detail);
  const { runs } = await api("GET", "/api/runs");
  if (!runs.length) return void fill(body, h("tr", {}, h("td", { colSpan: 3, class: "muted" }, "No runs yet. Start one under New run.")));
  let openRun = null; // token of the latest open: a reply for an older open, or after leaving Runs, is dropped
  const show = async (id) => {
    const mine = {};
    clearInterval(pollTimer); openRun = mine;
    const current = () => openRun === mine && detail.isConnected;
    fill(detail, h("p", { class: "muted" }, "Loading…"));
    let d;
    try { d = await api("GET", `/api/run?id=${id}`); } catch (e) {
      if (current()) fill(detail, h("p", { class: "error", role: "alert" }, `${e.message} Click the run again to retry.`));
      return;
    }
    if (!current()) return;
    const cancel = h("button", { onclick: () => confirm("Cancel this run? Its agents stop; files and branches stay.") && busy(cancel, null, async () => { await api("POST", "/api/cancel", { runId: id }); toast("Run cancelled"); location.reload(); }) }, "Cancel run");
    const caption = h("p", { class: "caption mono" }), files = h("div", {}), notes = h("div", {}), actions = h("div", { class: "actions" }, cancel);
    const stepsBody = h("tbody", {}), rows = new Map(); // step name -> tr
    // Updates the drawn detail in place, so a refresh keeps focus and scroll and never flashes "Loading…".
    const update = (d) => {
      const live = LIVE_STATUSES.includes(d.run.status);
      const total = d.run.startedAt ? duration((d.run.endedAt ? new Date(d.run.endedAt) : Date.now()) - new Date(d.run.startedAt)) : null;
      // The path may wrap; the id and the time stay whole.
      fill(caption, ...[[id, "seg"], [d.project?.replace(/^\/Users\/[^/]+/, "~"), null], [total && (live ? `${total} so far` : `took ${total}`), "seg"]]
        .filter(([t]) => t).flatMap(([t, cls], i) => [i ? " · " : "", h("span", { class: cls }, t)]));
      // Files appear as the run writes them (plan, mockups, test reports).
      const fileKey = d.files.map((f) => f.path).join("\n");
      if (files.dataset.key !== fileKey) {
        files.dataset.key = fileKey;
        fill(files, d.files.length ? h("p", {}, "Files: ", d.files.flatMap((f, i) => [i ? ", " : "", h("a", { href: fileUrl(f.path), target: "_blank", rel: "noopener" }, f.label)])) : null);
      }
      fill(notes,
        d.threads === "unavailable" ? h("p", { class: "caption" }, "Could not read T3 threads, so thread links are hidden.") : null,
        !d.recorded && d.steps.some((s) => s.kind === "agent" && !s.model) ? h("p", { class: "caption" }, "This run started before settings were recorded, so steps whose thread is gone show no model.") : null);
      if (!d.steps.length) fill(stepsBody, h("tr", {}, h("td", { colSpan: 6, class: "muted" }, "No steps yet. They appear as the run starts them.")));
      else if (!rows.size) stepsBody.replaceChildren();
      for (const s of d.steps) {
        if (!rows.has(s.name)) rows.set(s.name, stepsBody.appendChild(h("tr", {})));
        setStepCells(rows.get(s.name), s);
      }
      actions.hidden = !live;
      if (!live && openRun === mine) clearInterval(pollTimer);
    };
    fill(detail,
      h("h2", {}, shortTitle(d.run.title)), caption,
      files, notes,
      h("div", { class: "scroll" }, h("table", { class: "steps" },
        h("colgroup", {}, ["c-status", null, "c-model", "c-mode", "c-time", "c-thread"].map((c) => h("col", { class: c }))),
        h("thead", {}, h("tr", {}, [["Status", "nw"], ["Step"], ["Model"], ["Mode", "nw"], ["Time", "nw"], ["Thread", "nw"]].map(([t, c]) => h("th", { class: c }, t)))), stepsBody)),
      actions);
    update(d);
    detail.scrollIntoView({ block: "nearest" });
    if (!LIVE_STATUSES.includes(d.run.status) || !current()) return;
    let loading = false;
    pollTimer = setInterval(async () => {
      if (loading) return;
      loading = true;
      // A failed refresh keeps the table as it is and tries again on the next tick.
      try { const next = await api("GET", `/api/run?id=${id}`); if (current()) update(next); } catch {} finally { loading = false; }
    }, POLL_MS);
  };
  fill(body, ...runs.map((r) => h("tr", { class: "pick", tabIndex: 0, onclick: () => show(r.runId), onkeydown: (e) => e.key === "Enter" && show(r.runId) },
    h("td", {}, shortTitle(r.title)), h("td", { class: `status-${r.status}` }, r.status, r.detail ? h("span", { class: "muted" }, `  ${r.detail}`) : null), h("td", { class: "num muted" }, ago(r.startedAt)))));
}
// Fills a step row's six cells. Each cell is redrawn only when its text changed, so a focused link survives a refresh.
function setStepCells(tr, s) {
  const dash = () => h("span", { class: "muted" }, "—");
  const model = s.model ? [s.model.name, s.model.effort].filter(Boolean).join(" · ") : "";
  const took = s.startedAt ? duration((s.endedAt ? new Date(s.endedAt) : Date.now()) - new Date(s.startedAt)) : "";
  const time = !took ? "" : !s.endedAt ? `${took} so far` : s.kind === "ask" ? `${took} to answer` : took;
  const thread = s.thread === "open" && s.link ? "open" : s.thread === "removed" ? "thread removed" : s.thread === "remote" ? "on another machine" : "";
  const cells = [
    [`nw status-${s.status}`, s.status, () => s.status],
    ["", `${s.name}\n${s.detail ?? ""}`, () => [h("span", { class: "mono" }, s.name), s.detail ? h("span", { class: "caption muted" }, s.detail) : null]],
    ["model", model, () => model || dash()],
    ["nw", s.mode ?? "", () => (s.mode ? h("span", { class: "mono" }, s.mode) : dash())],
    ["nw num", time, () => time || dash()],
    ["nw", `${thread}\n${s.link ?? ""}`, () => (thread === "open" ? h("a", { href: s.link, target: "_blank", rel: "noopener" }, "Open thread") : thread ? h("span", { class: "muted" }, thread) : dash())],
  ];
  cells.forEach(([cls, key, draw], i) => {
    const td = tr.cells[i] ?? tr.appendChild(h("td", {}));
    td.className = cls;
    if (td.dataset.key !== key) { td.dataset.key = key; fill(td, draw()); }
  });
}

// ---- New run ----
async function viewNew() {
  const error = h("p", { class: "error", role: "alert" });
  const path = h("input", { type: "text", placeholder: "/path/to/project", hidden: true, "aria-label": "Project folder" });
  const harness = h("select", {}), branch = h("select", {}), thread = h("select", {});
  const task = h("textarea", { rows: 6, required: true, placeholder: "What should be built or changed? Requirements, constraints, anything the agents should know." });
  const note = h("p", { class: "caption" });
  const autopilot = h("input", { type: "checkbox" });
  const followUps = h("div", {});
  // Findings earlier runs saved for later: one click turns one into this run's task.
  const drawFollowUps = (items) => fill(followUps, items.length ? [
    h("h2", {}, "Saved follow-ups"),
    h("ul", { class: "list" }, items.map((it) => h("li", {},
      h("p", {}, it.summary), h("p", { class: "caption" }, [it.why, it.file, it.date].filter(Boolean).join(" · ")),
      h("div", { class: "row" },
        h("button", { type: "button", onclick: () => { task.value = `${it.summary}${it.file ? ` (${it.file})` : ""}\n\nWhy: ${it.why}`; task.focus(); } }, "Use as task"),
        h("button", { type: "button", class: "quiet", onclick: async () => { try { drawFollowUps((await api("POST", "/api/followups/remove", { project: current(), id: it.id })).items); } catch (e) { toast(e.message); } } }, "Remove")))))] : []);
  const start = h("button", { class: "primary", type: "submit" }, "Start run");
  const current = () => (picker.value === "" ? path.value.trim() : picker.value);
  let loads = 0; // a slow reply for a project picked earlier must not overwrite the current one
  const load = async () => {
    error.textContent = ""; note.textContent = "";
    const mine = ++loads, project = current(); // counted before the empty check, so "Another folder…" also cancels a pending load
    if (!project) return;
    try {
      const p = await api("GET", `/api/project?path=${encodeURIComponent(project)}`);
      const follow = await api("GET", `/api/followups?project=${encodeURIComponent(project)}`);
      if (mine !== loads) return;
      fill(harness, ...options(app.harnesses.map((n) => [n, n]), p.harness));
      fill(branch, ...options(p.branches.map((b) => [b, b === p.current ? `${b} (checked out)` : b]), p.current));
      fill(thread, ...options([["", "A new thread"], ...p.threads.map((t) => [t.id, t.title])], ""));
      note.textContent = p.isGit ? "" : "This folder is not a git repository yet: the build step needs one (git init and a first commit).";
      autopilot.checked = !!p.effective?.autopilot;
      drawFollowUps(follow.items);
    } catch (e) { error.textContent = e.message; }
  };
  const picker = projectSelect(app.projects[0]?.path ?? "", (v) => { path.hidden = v !== ""; load(); }, [["", "Another folder…"]]);
  path.addEventListener("change", load);
  if (!app.projects.length) path.hidden = false;
  fill(main, h("h1", {}, "New run"), h("p", { class: "lede" }, "Starts the harness on one project. Questions it asks appear under Needs you."),
    h("form", { onsubmit: (e) => { e.preventDefault(); busy(start, error, async () => {
      await api("POST", "/api/start", { project: current(), task: task.value, harness: harness.value, baseRef: branch.value || undefined, thread: thread.value || undefined, autopilot: autopilot.checked });
      toast("Run started"); location.hash = "#runs";
    }); } },
      h("label", { class: "field" }, h("span", {}, "Project"), h("div", { class: "row" }, picker, path)), note,
      h("label", { class: "field" }, h("span", {}, "Task"), task),
      h("div", { class: "row" },
        h("label", { class: "field" }, h("span", {}, "Harness"), harness),
        h("label", { class: "field" }, h("span", {}, "Branch to build from"), branch),
        h("label", { class: "field" }, h("span", {}, "Explore in"), thread)),
      h("label", { class: "row", style: "margin-top:16px" }, autopilot, "Autopilot: answer each question with the recommended option and approve the plan without asking. The pull-request question still waits for you."),
      h("div", { class: "row actions" }, start), error), followUps);
  await load();
}

// ---- Harnesses ----
async function viewHarness() {
  const C = app.constants;
  let scope = { kind: "harness", name: app.harnesses.includes("full") ? "full" : app.harnesses[0] };
  let cfg = null, meta = {};
  const editor = h("div", {}), error = h("p", { class: "error", role: "alert" });
  const provider = (id) => app.providers.find((p) => p.instanceId === id);
  const model = (role) => provider(role.instanceId)?.models.find((m) => m.slug === role.model);
  const optionValue = (role, id) => (role.options ?? []).find((o) => o.id === id)?.value ?? "";
  const setOption = (role, id, value) => { role.options = [...(role.options ?? []).filter((o) => o.id !== id), ...(value ? [{ id, value }] : [])]; };

  // Harness files written before a setting existed: show the value the workflow would use.
  const fillDefaults = () => {
    cfg.runtimeModes ??= {}; cfg.stages ??= {}; cfg.limits ??= {};
    cfg.roles.planReview ??= structuredClone(cfg.roles.review);
    cfg.limits.testQuestions ??= 2;
  };
  const draw = () => {
    const rows = [...C.ROLES, ...C.OPTIONAL_ROLES].map((r) => {
      const role = cfg.roles[r], p = provider(role.instanceId), m = model(role);
      const known = p?.models.some((x) => x.slug === role.model);
      return h("tr", {},
        h("td", {}, h("strong", {}, ROLE_LABELS[r] ?? r)),
        h("td", {}, h("select", { "aria-label": `${r} provider`, onchange: (e) => { const np = provider(e.target.value); cfg.roles[r] = { instanceId: np.instanceId, model: np.models[0]?.slug ?? "", options: [] }; draw(); } },
          options([...(p ? [] : [[role.instanceId, `${role.instanceId} (not available)`]]), ...app.providers.map((x) => [x.instanceId, x.name])], role.instanceId))),
        h("td", {}, h("select", { "aria-label": `${r} model`, onchange: (e) => { role.model = e.target.value; const ids = (model(role)?.options ?? []).map((o) => o.id); role.options = (role.options ?? []).filter((o) => ids.includes(o.id)); draw(); } },
          options([...(known ? [] : [[role.model, `${role.model} (not listed)`]]), ...(p?.models ?? []).map((x) => [x.slug, x.name])], role.model))),
        h("td", {}, h("div", { class: "row" }, (m?.options ?? []).filter((o) => o.values.length > 1).map((o) =>
          h("select", { "aria-label": `${r} ${o.label}`, title: o.label, onchange: (e) => setOption(role, o.id, e.target.value) },
            options([["", `${o.label}: default`], ...o.values.map((v) => [v.id, `${o.label}: ${v.label}`])], optionValue(role, o.id)))))),
        h("td", {}, h("select", { "aria-label": `${r} permission mode`, onchange: (e) => (cfg.runtimeModes[r] = e.target.value) }, options(C.RUNTIME_MODES.map((x) => [x, x]), cfg.runtimeModes?.[r] ?? "auto"))));
    });
    const saveAs = h("input", { type: "text", placeholder: "new-harness-name", "aria-label": "New harness name" });
    const save = h("button", { class: "primary", onclick: () => busy(save, error, async () => {
      if (scope.kind === "harness") await api("PUT", "/api/harness", { name: scope.name, inherits: meta.inherits, description: meta.description, effective: cfg });
      else await api("PUT", "/api/project", { path: scope.path, harness: scope.harness, effective: cfg });
      toast("Saved. New runs use it; runs already started keep their settings.");
    }) }, scope.kind === "harness" ? `Save "${scope.name}"` : "Save for this project");
    const copy = h("button", { onclick: () => busy(copy, error, async () => {
      const name = saveAs.value.trim();
      await api("PUT", "/api/harness", { name, create: true, inherits: scope.kind === "harness" ? scope.name : scope.harness, description: "", effective: cfg });
      app.harnesses = [...new Set([...app.harnesses, name])].sort(); scope = { kind: "harness", name }; toast(`Saved as "${name}"`); await load();
    }) }, "Save as a new harness");
    fill(editor, 
      meta.inherits ? h("p", { class: "caption" }, `Follows "${meta.inherits}" wherever it is not changed here.`) : null,
      h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, ["Step", "Provider", "Model", "Options", "Permission mode"].map((t) => h("th", {}, t)))), h("tbody", {}, rows))),
      h("h2", {}, "Stages"),
      h("div", { class: "row wide" }, C.STAGES.map((s) => h("label", { class: "row" }, h("input", { type: "checkbox", checked: !!cfg.stages?.[s], onchange: (e) => (cfg.stages[s] = e.target.checked) }), STAGE_LABELS[s] ?? s))),
      h("h2", {}, "Autopilot"),
      h("label", { class: "row" }, h("input", { type: "checkbox", checked: !!cfg.autopilot, onchange: (e) => (cfg.autopilot = e.target.checked) }),
        "Answer each question with the recommended option and approve the plan without asking. The pull-request question still waits for you."),
      h("h2", {}, "Loop limits"),
      h("div", { class: "row wide" }, C.LIMITS.map((l) => h("label", { class: "row" }, LIMIT_LABELS[l] ?? l, h("input", { type: "number", min: 1, max: 20, value: cfg.limits?.[l] ?? 1, onchange: (e) => (cfg.limits[l] = Number(e.target.value)) })))),
      h("div", { class: "row actions" }, save, saveAs, copy), error);
  };
  const load = async () => {
    error.textContent = ""; fill(editor, h("p", { class: "muted" }, "Loading…"));
    try {
      if (scope.kind === "harness") { const d = await api("GET", `/api/harness?name=${scope.name}`); cfg = d.effective; meta = d; }
      else { const d = await api("GET", `/api/project?path=${encodeURIComponent(scope.path)}`); cfg = d.effective; meta = {}; scope.harness = d.harness; }
      fillDefaults();
      drawScope(); draw();
    } catch (e) { fill(editor, h("p", { class: "error" }, e.message)); }
  };
  const scopeBar = h("div", { class: "row" });
  const drawScope = () => fill(scopeBar, 
    h("select", { "aria-label": "What to edit", onchange: (e) => { const v = e.target.value; scope = v.startsWith("h:") ? { kind: "harness", name: v.slice(2) } : { kind: "project", path: v.slice(2) }; load(); } },
      h("optgroup", { label: "Harness" }, options(app.harnesses.map((n) => [`h:${n}`, n]), scope.kind === "harness" ? `h:${scope.name}` : "")),
      h("optgroup", { label: "One project's own settings" }, options(app.projects.map((p) => [`p:${p.path}`, p.title]), scope.kind === "project" ? `p:${scope.path}` : ""))),
    scope.kind === "project" ? h("label", { class: "row" }, "based on", h("select", { onchange: async (e) => { scope.harness = e.target.value; const d = await api("GET", `/api/harness?name=${scope.harness}`); cfg = d.effective; fillDefaults(); draw(); } }, options(app.harnesses.map((n) => [n, n]), scope.harness))) : null);
  fill(main, h("h1", {}, "Harnesses"), h("p", { class: "lede" }, "Which model, effort and permission mode each step uses, which stages run, and how many rounds the loops get."), scopeBar, editor);
  await load();
}
const ROLE_LABELS = { planReview: "plan check" };
const STAGE_LABELS = { clarify: "Clarifying questions", planCheck: "Plan check by a second model", memory: "Project memory", planApproval: "Plan approval", design: "HTML mockups", simplify: "Simplify pass", coderabbit: "CodeRabbit review", pr: "Pull request" };
const LIMIT_LABELS = { planVersions: "Plan versions", reviewRounds: "Review rounds", testRounds: "Test rounds", testQuestions: "Tester's questions" };

// ---- Prompts ----
async function viewPrompts() {
  let project = "", name = "common", prompts = [];
  const names = h("ul", { class: "names" }), area = h("textarea", { class: "code", spellcheck: false, "aria-label": "Prompt text" });
  const info = h("p", { class: "caption" }), error = h("p", { class: "error", role: "alert" });
  const reset = h("button", { onclick: () => busy(reset, error, async () => { await api("POST", "/api/prompt/reset", { name, project }); toast("Back to the shared prompt"); await load(); }) }, "Use the shared prompt again");
  const save = h("button", { class: "primary", onclick: () => busy(save, error, async () => { await api("PUT", "/api/prompt", { name, text: area.value, project: project || undefined }); toast(`Saved ${name}.md`); await load(); }) }, "Save");
  const draw = () => {
    const p = prompts.find((x) => x.name === name);
    fill(names, ...prompts.map((x) => h("li", {}, h("button", { "aria-pressed": String(x.name === name), onclick: () => { name = x.name; draw(); } }, x.name, x.overridden ? " *" : ""))));
    area.value = p.text;
    const vars = [...new Set(p.text.match(/\{\{\w+\}\}/g) ?? [])];
    info.textContent = [
      name === "common" ? "Prepended to every step's prompt." : `The ${name} step's instructions.`,
      vars.length ? `Placeholders: ${vars.join(" ")}` : null,
      project ? (p.overridden ? "This project has its own version (marked *)." : "Shared prompt shown. Saving here creates this project's own version.") : null,
    ].filter(Boolean).join("  ");
    reset.hidden = !(project && p.overridden);
  };
  const load = async () => { ({ prompts } = await api("GET", `/api/prompts${project ? `?project=${encodeURIComponent(project)}` : ""}`)); draw(); };
  fill(main, h("h1", {}, "Prompts"), h("p", { class: "lede" }, "What each step is told. Saved prompts apply to runs started afterwards."),
    h("label", { class: "row" }, "Edit for", projectSelect("", (v) => { project = v; load().catch((e) => (error.textContent = e.message)); }, [["", "Every project (shared)"]])),
    h("div", { class: "split" }, names, h("div", {}, info, area, h("div", { class: "row actions" }, save, reset), error)));
  await load();
}

// ---- routing ----
const VIEWS = { inbox: viewInbox, runs: viewRuns, new: viewNew, harness: viewHarness, prompts: viewPrompts };
async function route() {
  clearInterval(pollTimer);
  const view = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : "inbox";
  for (const a of document.querySelectorAll(".rail a")) a.dataset.view === view ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current");
  try {
    app ??= await api("GET", "/api/state");
    await VIEWS[view]();
  } catch (e) { fill(main, h("h1", {}, "Something went wrong"), h("p", { class: "error" }, e.message)); }
  if (view !== "inbox") api("GET", "/api/inbox").then(({ questions }) => setCount(questions.length)).catch(() => {});
}
addEventListener("hashchange", route);
route();
