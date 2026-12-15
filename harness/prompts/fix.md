## Step: fix ({{label}})

Another agent checked your branch and found the problems below. Judge each one against the code: the reviewer can be wrong.

<findings>
{{findings}}
</findings>

For each real one:
- Reproduce it first: rerun its repro, or for a test failure write a check that fails on it (the `diagnosing-bugs` skill). Then fix the root cause with the smallest change, and rerun the repro to see it pass.
- If a finding comes back after an earlier fix, the earlier fix rested on a wrong assumption: name that assumption and check it before changing code again.
- Safety and validation checks this branch added stay as strong as they are; a finding is fixed in the code, never by loosening a check.

Rerun the project's checks and commit. For each finding you leave, give the reason in one line; the next reviewer will judge it.

Return a summary of what you fixed (with the repro result before and after) and what you left.
