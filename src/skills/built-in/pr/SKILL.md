---
description: Push the current branch and open a pull request on GitHub. Use when the user asks for a pull request, or to publish their work for review.
metadata:
  keywords: "pull request, pr, make a pr, open a pr, merge request, publish my branch, push and open"
---

1. Look at the state: `git status --short`, `git branch --show-current`, `git log --oneline <main branch>..HEAD` and `git diff <main branch>...HEAD`.
2. If the main branch is checked out, create one for this work: `git switch -c <short-name>`.
3. If something is not committed yet and belongs to it, commit it first: small, clear commits, no secrets, files added by name.
4. Run the project's tests and typecheck. If they fail, tell the user before you go on.
5. Send the branch with git_push. The user is asked.
6. Open it with create_pull_request. The user is asked again.
   - Title: what the change does, in at most 70 characters.
   - Body: what changes and why, for somebody who was not there; then how it was checked, and only what really was run. Follow the project's template if there is one, such as .github/pull_request_template.md.

End with the address of the pull request. If git_push says that the remote has newer commits, stop and tell the user; never try to force it.
