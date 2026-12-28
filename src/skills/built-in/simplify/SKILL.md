---
description: Make changed code simpler without changing what it does. Use when the user asks to clean up, simplify or shorten code.
metadata:
  keywords: "simplify, simpler, too complicated, clean up the code, clean up this code, clean this code, shorten the code, shorten this code, reduce duplication, overengineered, easier to read, make it shorter, function shorter, code shorter, more readable, less code, cleaner code, hard to follow, too long and complicated, spaghetti, tidy up the code, tidy this code, dead code, clean it up"
---

Make the code simpler; its behavior stays the same.

1. Take what the user named, or else what is not committed yet: `git diff HEAD` and the new files.
2. Run the tests first, so that you know they pass. If there are none for this code, say so.
3. Look for: code that the project already has somewhere else (search for it), repeated parts, options and layers that only one caller uses, dead code, needless state, nesting that an early return removes, unclear names, comments that repeat the code, work done twice.
4. Change one thing at a time with edit_file. Keep public names, messages and edge cases. Leave alone what is not part of the change.
5. Run the tests and the typecheck again.

Do not make it shorter where that makes it harder to read. Say what you simplified, and what you left and why. If it is fine as it is, say so and change nothing.
