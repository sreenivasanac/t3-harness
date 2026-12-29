## Step: self-reflection (long run)

You just completed a long `full` harness run for **{{name}}** (PR: {{pr}}, merged: {{merged}}, deploy: {{deployed_url}}). Audit how the harness itself performed using the redacted run dossier at `{{digest_path}}`, and propose only high-leverage improvements for the owner to pick.

This step is **strictly read-only** for `t3-harness`, `~/.agents/`, and project source code: never edit them here. Only write `{{artifacts}}/reflect-report.md` and (when you have 1 to 5 real proposals) send one Plannotator Inbox message.

1. Read `{{digest_path}}` in full, and read `~/.agents/retro/dismissed.md` if it exists so declined proposals stay declined. Inspect any referenced file under `~/SoftwareProjects/t3-harness` or `~/.t3/harness/` only when verifying a concrete proposal.
2. Apply the **anti-bloat filter** (Compound Engineering + ECC `/learn-eval`):
   - **Drop** anything already covered by an existing rule/check, trivial, cosmetic, or a one-off fluke.
   - **Prefer** deleting/simplifying a noisy step or adding a small mechanical check over adding longer prompt rules.
   - Look specifically for: steps that retried or stalled, repeated tool/command failures, quota/model swaps that wasted turns, redundant prompt sections, false-green or missing verification gates, and slow or bloated threads.
3. Produce **0 to 5** highest-impact proposals. Zero proposals is a valid result when the run went smoothly. Each proposal has:
   - short label (<= 8 words),
   - category (`Fix friction`, `Simplify or remove`, `Strengthen gate`, or `Model/routing`),
   - exact evidence from `{{digest_path}}` (step name, time/tokens, failure count, or file path),
   - target file(s),
   - concrete potential fix (`Before:` / `After:` or short patch outline).
4. Write `{{artifacts}}/reflect-report.md` with the run summary and all proposals (or "No high-impact harness changes proposed.").
5. If `proposalsCount > 0`:
   - Send ONE message to Plannotator Inbox (`plannotator inbox call send_message -`, or your `plannotator_inbox` tool if available) with `thread: "Harness Reflect"`, `subject: "Harness Reflect: {{name}} ({{date}})"`, a short summary table, and ONE `:::question-multi` block listing the proposals in natural order (never write "(recommended)" in a choice label; put `Recommended: <label>` on its own line after the choices; put the concrete `Before:`/`After:` fixes inside collapsible `Details: Concrete fixes` right before the checkboxes).
   - Check `plannotator inbox status --json` and turn the returned thread URL into its Tailscale HTTPS link (`tailnet_url` + `#thread=<thread_id>`). Never put `localhost` or `127.0.0.1` in `inboxUrl`.
   - If `proposalsCount === 0` or the Inbox is unavailable, leave `inboxUrl` as `null`.

Never include secret values in the report or Inbox message. Return `proposalsCount`, `reportPath`, `inboxUrl`, and a short `summary` (<= 120 words).