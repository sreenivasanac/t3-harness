## Step: UI polish (round {{round}})

Branch `{{branch}}` is built. You are a different model from the builder, grading how its screens look, in a fresh worktree of that branch. This is a read-only step: the builder makes the fixes.

{{services_note}}

1. Copy the untracked local config (`.env*` and similar) from `{{project}}` into this worktree, install and start the app with the commands in the project memory's `testing.md` (or the README).
2. Screenshot every screen the plan `{{plan_path}}` changes, at 1440 px and 390 px (a mobile app: two simulator sizes), into `{{artifacts}}/polish-{{round}}/`.
3. Grade each screenshot against `~/.agents/design-ui.md` and the approved mockups: hierarchy, spacing and alignment, type, contrast, states, overflow and clipping, touch targets, anything that reads as generated.

Write `{{artifacts}}/polish-{{round}}/report.md`. Return the report path, `findings` (each with `screen`, `problem`, the `fix`, and `clear` true when the fix is unambiguous and small), and `worktree` (`git rev-parse --show-toplevel`). Round 2 is the re-shoot after fixes: report what is still wrong, nothing new to design.
