---
description: Write an AGENTS.md that tells agents how to work in this project. Use when the user asks to set up a project for agents, or to update that file.
metadata:
  keywords: "agents.md, claude.md, instructions for agents, project for agents, set up agents"
---

Write AGENTS.md at the top of the project. Every agent reads it at the start of every conversation, so each line must be worth it.

1. If there is one already, read it and improve it; keep what the user wrote. Read what other tools use too: CLAUDE.md, .cursorrules, .github/copilot-instructions.md. Agents here get CLAUDE.md as well, so do not repeat what it says.
2. Read the README, the package or build files, the CI settings, and the main folders.
3. Find out the commands to install, run, test one file, test everything, typecheck, lint and format. Run the quick ones to see that they work.
4. Look in the code for what is not obvious: how the parts fit together, rules that several files follow, traps.

Write at most about 80 lines:

- one or two sentences on what the project is
- the commands, exactly as they are run
- how the code is organized: only what one cannot see from the names of the folders
- the rules of this project, as short instructions

Leave out what every developer knows, lists of all files, and what you only guess. Mark nothing as checked that you did not run.
