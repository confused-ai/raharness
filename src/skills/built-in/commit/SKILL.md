---
description: Commit the current changes to git with a good message. Use when the user asks to commit.
metadata:
  keywords: "commit, save to git, save this to git, in git, git message, commit message"
---

1. Look at everything first: `git status --short`, `git diff HEAD`, and `git log --oneline -8` for how messages are written here.
2. Leave out what does not belong: secrets, .env files, build results, large files, and changes that have nothing to do with the work. If you are not sure whether something belongs, ask.
3. If the work has clearly separate parts, make one commit for each.
4. Add the files by name, not with `git add -A`.
5. Write the message like the others in this project. The first line says what the change does, in at most 72 characters. Add a body only if the reason is not clear from the change.
6. Commit. If a hook fails, fix the cause and commit again. Never use `--no-verify`, and do not change earlier commits unless the user asks.

Do not push; that needs its own request. End with the hash and the first line of each commit, and what you left out.
