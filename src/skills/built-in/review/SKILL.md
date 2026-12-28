---
description: Review a change for bugs, before it is committed or merged. Use when the user asks for a code review, or whether a change is right.
metadata:
  keywords: "code review, review my, review the, review this, review it, look over my, before i merge, before merging, safe to merge, ready to merge, second opinion on the change, what do you think of my, my diff, this diff, find bugs in, feedback on my code, did i miss anything, any problems with this change, review what, review all, review everything"
---

Find the bugs in a change. Report them; change nothing unless the user asked for fixes.

1. Find out what to review. Without another wish that is everything not committed yet: `git status --short`, `git diff HEAD` and the new files. If there is nothing, take the commits of this branch: `git log --oneline <main branch>..HEAD` and `git diff <main branch>...HEAD`.
2. Read the changed code in its files, not only the diff. Find who calls it with search_files, and check that they still work.
3. For each change, ask what input or state makes it fail: empty and missing values, errors and early returns, several things at once, limits, order, removed checks, changed defaults, a caller that expects the old behavior.
4. Try to prove each suspicion wrong: read the code that would prevent it, or run a test. Drop what you cannot support.
5. Run the project's tests and typecheck if there are any.

Report the worst first. For each problem: the file and line, what goes wrong, and with which input. Leave out style, praise and guesses. Mark what you could not confirm. If you find nothing, say that, and what you checked.
