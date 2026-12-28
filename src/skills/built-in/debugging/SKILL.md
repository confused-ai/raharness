---
description: Find the cause of a hard bug, crash, flaky or slow code, step by step and with proof. Use when the user says debug or diagnose, or when a first fix did not help.
license: MIT
metadata:
  keywords: "debug, diagnose, crash, flaky, hangs, freezes, memory leak, keeps growing, keeps failing, keeps crashing, sometimes fails, race condition, deadlock, root cause, find the cause, no idea why, figure out why, hard bug, got slow, became slow, investigate, only fails, fails on, fails sometimes, sometimes breaks, stopped working, breaks randomly, random errors, randomly, keeps restarting, what is causing, weird bug, strange bug, track down, a bug i, there is a bug, there is a weird, cannot reproduce, throws an exception, throws an error, find the reason, only in production, only happens, at random, what causes, find out why, on my machine"
  source: https://github.com/mattpocock/skills/tree/688f28b1fffc493a91d0d92f4a41ec1a8a853194/skills/engineering/diagnosing-bugs
  changes: shortened and reworded for this harness; without its script and the phase on architecture
---

1. Get a signal first. You need one command that goes red on exactly this bug, is fast and gives the same answer every time. Without it, reading code only leads to guesses. Ways to get one, best first: a failing test; a request to a server on localhost; the program with a fixed input, compared with the right output; the page in use_browser; a recorded request played again; a small script that runs only the part concerned; many random inputs; `git bisect run` if it worked before; the same input to the old and the new version.
   - Sometimes red: raise the rate. Repeat it 100 times, in parallel, with delays, until it fails often enough.
   - Not possible: say what you tried, and ask for access, a log, or permission to add logging. Do not go on with a guess.
2. Run it and see it fail. Is it what the user described, or another problem nearby? Keep the exact message.
3. Make it smaller: take away inputs, settings and steps, one at a time, and run it after each. Stop when everything that is left is needed for the failure.
4. Write down three to five possible causes, the likeliest first. For each: "If this is it, then changing X makes it go away." A cause that predicts nothing is dropped. Tell the user the list in short; they may know at once. Go on without waiting.
5. Test one cause at a time, changing one thing. Look at values at the border between two parts, with a debugger or a few logs that start with `[DEBUG-1]`, so that they are easy to remove. Slow code: measure before and after, with a profiler or the plan of the query; do not guess.
6. Fix the cause, not the place where it shows. Before the fix, turn the small case into a test where the real code calls it, and see it fail. Then fix, and see it pass. If there is no good place for a test, say so: that is a finding too.
7. Before you say it is done: the first command from step 1 is green, all other tests pass, every `[DEBUG-1]` and trial file is gone. Look for the same mistake in other places. Tell the user the cause, the proof, and what would have caught it earlier.

Never show secrets from logs or requests; write `<REDACTED>`.
