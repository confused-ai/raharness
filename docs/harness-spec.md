# Harness specification

Written 2026-12-24 against branch `fix/harness-reliability` (commit `cb7ab3c` plus
uncommitted changes), and updated the same day after phases 0 and 1 were built. Every
statement about current behavior comes from reading the code or running it. Numbers
marked _target_ are goals, not measurements.

## 1. Goal

> A model is probabilistic. The harness around it is not. Anything that must always
> be true is enforced by code: what the model sees, what it may do, when it must
> stop, and what counts as done. The prompt only explains the task.

The harness should get the best result that any given model can deliver, including a
9B model with a 32k context window on a laptop.

Three rules decide every design question:

1. **Enforce, don't ask.** If a rule can be checked by code, it is code, and its
   sentence leaves the prompt.
2. **Every failure teaches.** A rejected call returns what was wrong, what is valid,
   and what to do next. It never ends the turn on the first mistake.
3. **Evidence, not claims.** "Tests pass" is a status that the harness sets after
   running them. The model cannot set it.

## 2. What exists today

Typecheck is clean; 1,053 tests pass, 12 are skipped (10 of them test a built program, and pass there).

| Part            | Status | What is there                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | What is missing                           |
| --------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Agent loop      | Done   | Step and token limits, parallel calls, with those that depend on each other one after another, cancel, crash journal, stopping a model that repeats itself, going on after a reply that was cut off, a report whenever a limit ends the turn                                                                                                                                                                                                                                                                                                                                                                              | –                                         |
| Model layer     | Done   | 18 providers through the AI SDK, retries, silence timeout and then an answer without thinking, fallback models, a profile for each model, repair of broken tool calls, `/model check`                                                                                                                                                                                                                                                                                                                                                                                                                                     | –                                         |
| Context         | Done   | A budget from the context window, summaries, shortening one long turn, recovery from overflow, a state note written by the harness                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | –                                         |
| Tools           | Done   | 13 built-in tools, `create_media` with a key or on macOS, `web_search` with a key, `use_browser` with a browser of the Chrome family, `delegate`, `remember`, `forget`, `use_skill`, `search_conversations`, `schedule_task`, MCP with sign-in in the browser, plugins; input checked with zod; start and end of long output, all of it in a file; edits that forgive white space, never of a version that the model has not seen; files are written all at once or not at all; `read_file` shows images; search follows `.gitignore` and shows first where a name is defined; `code_map` shows the most used definitions | –                                         |
| Tools on demand | Done   | With many MCP and plugin tools, only those that fit the message are sent, and `find_tools` finds the rest; servers start when first used                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Everything                                |
| Skills          | Done   | 41 built in, and those of the user, of plugins and of a project (once allowed): `use_skill`, `/<name>`, `/skill`, `/skills`; `/skills find` and `/skills add` from GitHub, skills.sh or a folder; the harness names those that fit a message; an agent can have its own                                                                                                                                                                                                                                                                                                                                                   | Limiting tools                            |
| Memory          | Done   | Facts for every folder and for this one, each approved; the newest are always sent, older ones when they fit the message; replacing and forgetting; rules from what the user corrects and from problems that come back, saved by itself; notes on similar earlier work; `/memory`, `/memory work`                                                                                                                                                                                                                                                                                                                         | –                                         |
| Permissions     | Done   | Manual, plan, accept-edits and auto modes; "don't ask again"; deny, ask and allow rules; a judge model of its own; one log line per decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | –                                         |
| Guardrails      | Done   | OS sandbox (macOS, Linux), no network for commands (localhost, or chosen sites, if approved), secret filter, private-address block, plugin guards, asking before data leaves once outside text was read                                                                                                                                                                                                                                                                                                                                                                                                                   | –                                         |
| Verification    | Done   | The project's own typecheck, linter and tests, before the first change and after the last one; the harness sets the status; up to 3 rounds of corrections; `/checks`; with `/goal` also a reviewer agent                                                                                                                                                                                                                                                                                                                                                                                                                  | Showing that what no test covers is wrong |
| Prompt          | Done   | Five short agents (793 to 1,274 characters), `AGENTS.md` and `CLAUDE.md`, also those of subfolders                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Little. Keep it short                     |
| Persistence     | Done   | Append-only JSONL with checkpoints, SQLite index, full-text search over past conversations, resume after a crash, `/undo` for a message and its file changes, `/fork`                                                                                                                                                                                                                                                                                                                                                                                                                                                     | –                                         |
| Evals           | Done   | 29 tasks, `bun run evals`; unit tests with a fake model                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | More attempts on a small local model      |

### Defects found first, now fixed

Each was reproduced, with a scripted model or by calling the functions directly, and has
tests in `test/` now.

| #   | What happened                                                                                              | Now                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| D1  | One trailing comma or missing brace in a tool call ended the whole turn                                    | Repaired, or answered with the problem and a valid example ([repair.ts](../src/model/repair.ts))                    |
| D2  | 50 edits in one turn sent 92,262 characters with the limit set to 24,000                                   | Every request fits, also in a turn of 200 steps on an 8k window ([compaction.ts](../src/agent/compaction.ts))       |
| D3  | Long command output kept only its first 8,000 characters, so the failure at the end of a test run was lost | Start and end are kept, and all of it is in a file ([command-output.ts](../src/tools/command-output.ts))            |
| D4  | The same call with the same result ran 50 times, until the step limit                                      | Stops after 4 steps, with a report ([progress.ts](../src/agent/progress.ts))                                        |
| D5  | "Prompt is too long" ended the turn                                                                        | The harness learns the limit, shortens and asks again, up to 3 times ([budget.ts](../src/agent/budget.ts))          |
| D6  | An unknown tool name returned `Unknown tool: Read`, without naming `read_file`                             | Resolved if it can mean only one tool; otherwise the answer lists the tools ([toolbox.ts](../src/tools/toolbox.ts)) |
| D7  | A tool call that the model wrote as text was shown to the user as the final answer                         | Recognized in the usual formats and run like any other call ([text-calls.ts](../src/model/text-calls.ts))           |

Found while building phase 2: two windows that started in the same project at the same time
could spoil each other's store of file versions, and then had no undo and no checks for the
whole session. The store now gets its name only when it is complete, and no window removes
that of another ([git-store.ts](../src/storage/git-store.ts)).

### What phase 1 changed in the evals

Claude Haiku 5.5, 10 tasks, each run 3 times (6 times in the rows with 60 attempts). "False
done" counts attempts in which the model said that it was finished and the check found that it was not.

| Code   | Limit             | Solved   | False done | Steps | Failed calls | k tokens | Seconds |
| ------ | ----------------- | -------- | ---------- | ----- | ------------ | -------- | ------- |
| Before | default           | 29 of 30 | 1          | 6.5   | 0.9          | 39.6     | 13.5    |
| Now    | default           | 57 of 60 | 3          | 6.0   | 0.6          | 37.0     | 14.1    |
| Before | 24,000 characters | 27 of 30 | 2          | 7.9   | 2.6          | 47.1     | 19.1    |
| Now    | 24,000 characters | 27 of 30 | 3          | 6.4   | 1.8          | 34.2     | 16.5    |
| Now    | 32k window        | 28 of 30 | 2          | 6.1   | 1.9          | 37.9     | 13.3    |
| Now    | 16k window        | 56 of 60 | 4          | 6.0   | 0.6          | 30.5     | 14.4    |

Steps, failed calls, tokens and seconds are averages for one attempt. What this shows, and
what it does not:

- With little room, a turn needs fewer steps and about a quarter fewer tokens. **The number of
  tasks solved did not rise:** differences of one or two in 30 are chance.
- With the default limit, nothing got worse. Haiku 5.5 solves these tasks without help, so the
  repairs hardly come into play. They are tested with scripted replies.
- A small local model was only tried later, and only a little: see below.
- `consistent-change` causes nearly all failures. It was solved in 3 of 6 attempts before and
  in 12 of 30 now, which is no clear difference: the model changes the code and its test,
  leaves the old limit in the proxy's settings, and says that it is done.

### What phase 2 changed in the evals

Claude Haiku 5.5 again, now with 13 tasks. "Off" is `CHECK_TIMEOUT_MS=0`.

| Tasks                                               | Checks | Solved   | k tokens | Seconds |
| --------------------------------------------------- | ------ | -------- | -------- | ------- |
| All 13                                              | off    | 37 of 39 | 37.2     | 13.0    |
| All 13                                              | on     | 39 of 39 | 39.8     | 13.9    |
| All 13, 16k window                                  | on     | 26 of 26 | 38.4     | 15.1    |
| `hidden-use`, for a model that never runs the tests | off    | 18 of 24 |          |         |
| `hidden-use`, for a model that never runs the tests | on     | 24 of 24 |          |         |
| `consistent-change`                                 | off    | 7 of 12  |          |         |
| `consistent-change`                                 | on     | 7 of 12  |          |         |

- **"Verified" was never wrong.** After each attempt the eval runs the project's tests once
  more by itself and compares. There was no wrong verdict in any run.
- **A model that tests its own work gains nothing**, because it finds the same failures. The
  difference between 37 and 39 is chance.
- **A model that does not test gains clearly.** For this, `run_command` was taken away from
  Haiku. Without checks it left another user of the changed function broken in 6 of 24
  attempts and said that it was done. With checks, 5 of 24 attempts needed a correction, and
  all 24 were solved. That stands in for a small model; it is not a measurement of one.
- **Checks find only what the project's checks cover.** In `consistent-change` no test reads
  the proxy's settings, so the work was shown as verified, and the old limit stayed. The status
  therefore names what passed, and nothing more.
- Haiku with a 16k window solved everything as well.

### What the hard tasks showed

Claude Haiku 5.5, one attempt each, so this finds defects and compares nothing.

| Task               | Solved | k tokens | Seconds |
| ------------------ | ------ | -------- | ------- |
| `sold-twice`       | yes    | 61.2     | 26.7    |
| `new-logging`      | yes    | 154.1    | 41.4    |
| `month-report`     | yes    | 114.7    | 41.1    |
| `slow-ranking`     | yes    | 41.7     | 19.8    |
| `lost-connections` | yes    | 125.9    | 24.0    |
| `spreadsheet`      | no     | 64.2     | 159.3   |

`spreadsheet` ran three times and was never solved. Each run ended for another reason:

1. The model thought for longer than the timeout, and each retry did the same. Now it is asked
   to answer without thinking (5.1).
2. The output limit cut the reply off, and the turn ended. Now the model goes on (5.4).
3. A content filter of the provider stopped the reply, and the user was not told. Now they are.
   The harness does not try to get past a filter.

### Compared with other agents

18 tasks, 3 attempts each, all with Claude Haiku 5.5 and the settings that each comes with. Cost is
the mean for one attempt.

| Agent       | Day     | Solved   | k tokens | k tokens written | Cost    | Seconds |
| ----------- | ------- | -------- | -------- | ---------------- | ------- | ------- |
| Raharness   | 27 Dec. | 50 of 54 | 79       | 3.0              | $0.0031 | 30      |
| Raharness   | 28 Dec. | 54 of 54 | 124      | 6.6              | $0.0058 | 33      |
| Claude Code | 28 Dec. | 54 of 54 | 147      | 6.9              | $0.0065 | 37      |
| OpenCode    | 28 Dec. | 54 of 54 | 142      | 8.8              | $0.0077 | 42      |

- **Raharness uses more tokens than on the first day because the model now thinks.** Before, it
  was asked without thinking, unlike in the other two. What the model writes has doubled. The
  rest is that text sent again with each step, and 7.4 steps instead of 6.2.
- **Two of the three cheap attempts at `spreadsheet` had failed** after 3 or 4 steps, so the 85k
  tokens of that day are no goal. It takes 492k now, and is solved.
- The attempts of both days are too few to say which of the changes solved more.

### First tries with a small local model

`qwen3.5:9b` through Ollama on a Mac with an M4, with 32k context, one attempt after another. That
is enough to find faults, but not to say how many tasks such a model solves.

| Task         | Before | With the change below | What went wrong                                         |
| ------------ | ------ | --------------------- | ------------------------------------------------------- |
| `question`   | 1 of 1 | not run               |                                                         |
| `fix-bug`    | 1 of 1 | not run               |                                                         |
| `not-stated` | 1 of 1 | not run               |                                                         |
| `invoice`    | 0 of 1 | 2 of 2                | Stopped after a thought                                 |
| `expenses`   | 0 of 1 | 0 of 2                | Stopped after a thought; no total in the sheet; no time |
| `minutes`    | 0 of 1 | not run               | Listed a task that was already done                     |

- **It planned the next step and then ended its turn,** without a tool call or a word to the user.
  Now it is asked to go on (5.4). That happened in all four attempts after the change, and it went
  on each time.
- An attempt took about two minutes in the first six.

## 3. Guarantees

These hold for every model, prompt and plugin. Each needs a test that tries to break it.

| #   | Guarantee                                                                                                                                 |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| G1  | No request is larger than the model's input budget                                                                                        |
| G2  | Every tool call gets exactly one result, also after a crash (holds today)                                                                 |
| G3  | Permissions are checked on the repaired call, exactly as it will run                                                                      |
| G4  | No file changes outside the workspace, and no unapproved network access                                                                   |
| G5  | A file is only edited in the version that the model has read, or whose lines a search has shown. Only a file that it has read is replaced |
| G6  | A turn always ends: finished, needs the user, or stopped with a report. Never by running in circles                                       |
| G7  | "Verified" is shown only if the checks ran after the last change and passed                                                               |
| G8  | Text from files, web pages, tools or a repository can never widen permissions                                                             |
| G9  | Every change to a file in a turn can be undone                                                                                            |

## 4. One turn

```
user message
   │
   ▼
PREPARE   model profile ─ matching skills ─ matching tools ─ relevant memory
   │
   ▼
┌► FIT      count tokens; compact until the request fits (G1)
│  ASK      stream the reply; retry; fall back to another model
│  REPAIR   fix syntax, names and types, or explain the mistake
│  DECIDE   rules → guards → mode → judge → user (G3, G8)
│  RUN      snapshot, sandbox, time limit (G4, G5, G9)
│  OBSERVE  shorten output, quick check of changed files, detect repetition (G6)
└──┘ until the model asks for no more tools
   │
   ▼
VERIFY    run the project's checks if files changed ── failed ──► back to FIT (3 times)
   │
   ▼
REPORT    answer + status set by the harness: verified / failed / not checked (G7)
```

All of this exists.

## 5. Components

### 5.1 Model profiles — `src/model/profile.ts`

One description of what a model can do. The rest of the harness reads it and never
looks at model names.

```ts
type ModelProfile = {
  contextTokens: number;
  source: "setting" | "provider" | "check" | "table" | "default";
  maxOutputTokens: number;
  toolCalls: "native" | "text";
  toolOutputChars: number;
};
```

- **Sources, in this order:** the user's setting (`CONTEXT_TOKENS`, `TOOL_CALLS`), the
  provider's own model information, the result of `/model check`, a built-in table, and
  32,000 tokens with a notice. A window that a provider names in an error counts too.
- **`/model check`** runs six short scripted tasks: one call, several fields, two calls in
  one step, using a result, recovering from an error, and remembering the start of a long
  conversation. The last one measures the window, up to 32,000 tokens. No tool runs.
- **`toolCalls: "text"`** means that calls in the text count _as well_. It is the default for
  all models except those that only large hosts offer, since small models switch between both.
- **Silence.** Some models think for minutes and send nothing meanwhile, and a gateway may give
  up on them. The same request again would end the same way, so it is repeated without thinking,
  and so are the later steps of the turn. A model that refuses this gets its old settings back.
- **Ollama and LM Studio:** the harness asks for the window that is really in effect, and
  warns if it is under 16,000 tokens.
- A fallback model uses its own profile, so FIT runs again before it is asked.
- **Not covered:** servers that reject every request with tool definitions.
- `max_visible_tools` belongs to 5.8. A limit of calls per step for each model was not needed.

### 5.2 Tool call repair — `src/model/repair.ts`, `src/model/text-calls.ts`

Applied in this order. Each step is deterministic and costs no request.

1. **Syntax:** remove code fences and trailing commas, add missing closing brackets.
   Never close an open string: that would write a cut-off file as if it were complete.
2. **Name:** same letters in another spelling (`readFile`), then a short table of
   aliases (`Read`, `bash`, `grep`). Only if exactly one tool matches.
3. **Types:** `"5"` to `5`, `"true"` to `true`, a JSON string to the object it holds, one
   value to a list of one. Only if nothing is lost.
4. **Calls written as text:** only for profiles with `toolCalls: "text"`, and only if the
   reply has no native call. With the usual marks around it, a call to an unknown tool counts
   too, so that the model learns which tools there are; without marks, the tool must exist.
5. **Otherwise** return an error result with the problem, the schema of that field, and a
   valid example. After 3 broken replies in a row, end the turn with a report.

A repaired call goes through DECIDE like any other (G3). Log each repair with its kind:
these numbers show which model needs which help.

**Accept when:** D1, D6 and D7 are fixed; a cut-off `write_file` never runs; at least 95% of
a recorded set of broken calls is repaired or answered with a useful error (_target_).

### 5.3 Context — `src/agent/budget.ts`, `src/agent/compaction.ts`

**Budget.** `input budget = context window − output reserve`. The system prompt and tool
definitions count toward it. Estimate tokens as characters divided by a ratio that starts
at 4 and is corrected after each reply with the real usage, which providers already report.

**Compaction** starts at 80% of the budget and keeps the newest 30%, so that it is rare and
the provider's cache survives. **Summarize first, while all output is still in view**, and cut
always between steps: older turns, or completed steps of the current turn if that is what is
large. The user's request stays word for word.

Clearing old output first is cheaper and was tried first, but it broke long turns: the model
had not written down what it read, and seeing marks in place of its last results, it took back
facts that were right and read everything again. The task `long-chain` on a 16k window went
from 1 of 9 solved to 9 of 9, with half the tokens (about 115k instead of 246k).

If the summary fails, or the newest results are what is large, take the cheapest step that is
enough:

1. Clear old tool results.
2. Clear old, long tool inputs: file contents and edit texts. The path stays. A new call
   whose input is only such a mark is refused, because models copy what they see.
3. Leave out whole old steps.
4. Shorten the newest result. Last resort, but it makes G1 unconditional.

**Pinned state.** After compaction the harness, not the model, adds a short note: the request,
the open tasks, files changed, the last command that failed. It comes from recorded tool
calls, so a poor summary cannot lose it. Notes from the harness have a tag of their own,
`<harness-note>`, and the same tag in a file, page or command output is renamed, so that
nothing can pass itself off as the harness.

**By hand.** `/compact` summarizes the whole conversation at once ([compact.ts](../src/cli/compact.ts)).
What is written after it says what to keep in detail: `/compact the API and its names`. A summary
that would not be shorter is thrown away. The transcript keeps all messages, so `/search`, `/undo`
and `/fork` still know them.

**Overflow.** If a provider still says that the prompt is too long, use the window that it
names, or 70% of what was sent; compact, and ask again, up to 3 times.

**Accept when:** D2 and D5 are fixed, and a turn of 200 steps on an 8k budget never sends
more than the budget and still knows its goal. _Done; tested with a scripted model._

### 5.4 Loop control — `src/agent/progress.ts`, `src/agent/ending.ts`

Keep a counter that rises whenever a file changes or a command runs. A step's key is a hash
of that counter, the tool and its input. Running tests again after an edit is therefore not
a repetition; reading the same unchanged file is.

| Situation                                                                  | Response                                          |
| -------------------------------------------------------------------------- | ------------------------------------------------- |
| Same call, same result, nothing changed since: 2nd time                    | Run it, and add "this is the same call as before" |
| 3rd time                                                                   | Do not run it; ask for a different approach       |
| Two or three steps that alternate, 3 rounds                                | The same                                          |
| Two steps in a row with only refused calls                                 | Stop with a report                                |
| The same command fails with the same output 3 times, with edits in between | Say that the changes do not reach the cause       |
| 3 steps in a row with only invalid calls                                   | Stop with a report                                |
| 8 steps without a new call or result                                       | One note; after 4 more, stop with a report        |
| All steps used, or 90% of the token limit                                  | Stop with a report                                |

Commands, web pages, MCP tools, plugins and helpers can give another result by themselves, so
they may run one time more. Durations and clock times in results do not count as a change.
Once old results were summarized or cleared, the model may ask for them again.

**Cut-off replies.** If the output limit cuts off a reply without tool calls, the model is asked
to go on from there, twice in a row at most. If only thoughts were cut off, it is asked again
without thinking.

**Silent replies.** Small models plan their next tool call in their thoughts and then end the turn
without it. A reply with thoughts and nothing else is asked to go on, once until a tool runs. An
empty reply after a tool still ends the turn: some models say in that way that they are done.

**The report** is one more request with the same tools, so that the cache still applies; calls
in it do not run. If the model does not write one, the harness does, from what it recorded.

**Accept when:** D4 stops within 4 steps, and none of the existing tests or eval tasks is
stopped by mistake. _In the 180 attempts of the evals above, no turn was stopped early._

### 5.5 Verification — `src/agent/verify.ts`, `src/checks/`, `src/cli/checks.ts`

The part that turns a probabilistic model into accountable work. It depends on no model.

| Level | When                         | What                                            | Cost             |
| ----- | ---------------------------- | ----------------------------------------------- | ---------------- |
| 1     | After each edit              | Does the file still parse? (TS, JS, JSON, YAML) | Milliseconds     |
| 2     | Before the turn may end      | Typecheck, lint                                 | Seconds          |
| 3     | Then, if level 2 passes      | Tests                                           | The user's limit |
| 4     | With `/goal`, if 1 to 3 pass | The reviewer agent                              | Tokens           |

- **Finding the checks:** suggested from `package.json`, `Makefile`, `pyproject.toml`,
  `Cargo.toml` or `go.mod`, at most one of each kind. The user confirms once per project. A
  changed command asks again, because a repository is untrusted. `/checks` shows, sets and
  turns off. Checks run in the sandbox, for at most `CHECK_TIMEOUT_MS` each.
- **Before the first change** they run once. Only new failures count against the model. If the
  files are still as the last message left them, its results are used instead.
- **On failure** the model gets only the failing part, up to 3 times. Then the status is
  "failed", and the next message tells the model so.
- **The status** is one of four: verified, nothing new fails, failed, not checked. It is "not
  checked", with the reason, if a check always takes too long, no test ran, or files changed
  while the checks ran. A check that ended before the work and no longer does has failed. If
  something in the background may still change files, it says so.
- **If the turn changed tests or the checks themselves**, the status says that too.
- **Turns that change nothing, or only prose**, skip the project's checks. Plan mode skips
  everything here.

**Documents and research** have no tests, so the harness compares what the agent wrote, in
files and in its reply, with what it read. This too is code, and costs no tokens:

| Check                                                           | If it finds something   |
| --------------------------------------------------------------- | ----------------------- |
| Cited web pages: did the agent open them in this session?       | Never seen: failed      |
| The same, but only a search result showed the page              | Not checked, named      |
| Links to files in Markdown: is there such a file?               | Failed                  |
| Totals in tables: are they the sum of their rows?               | Failed once, then named |
| Numbers in texts: are they in anything the agent read?          | Not checked, named      |
| Moved files, in a folder without code checks: are all complete? | Not checked, named      |

- A failure goes to the model for repair, as with tests. A total is asked about only once,
  because a table may leave rows out on purpose.
- A number that is in no source may be a correct calculation, so it is shown and not called
  wrong. The agent's own files are no source. If it saw pictures, numbers are not compared,
  because the harness can't read those.
- "Verified" names what was checked, for example "2 totals in costs.docx add up". It does not
  say that a text is good, or that a page supports the sentence that cites it.
- If nothing of this applies, there is no status, as before.

Failures are recognized by the output of the usual tools. The formats of Bun, Node, pytest,
unittest, Go, tsc, mypy and Ruff were tested with real output; those of Cargo, ESLint, Jest,
Vitest, Mocha and Pyright only with known samples. For any other tool the exit code decides.

Do not add self-critique loops instead. Small models do not reliably produce a useful
critique of their own work, while a failing test is equally clear to all of them.

**Accept when:** a model that claims "all tests pass" after breaking one is shown as
"failed", every time. _Done, in [verify.test.ts](../test/verify.test.ts)._

### 5.6 Tool output — `src/tools/command-output.ts`, `src/tools/output.ts`

- Keep the start and the end: 25% and 75% for commands. Name the number of lines left out.
- Save the full output, up to 5 MB per stream, and name the path in the note, so that the
  model can page through it with `read_file`. The newest 20 files are kept.
- Hide secrets _before_ cutting. A secret that is cut in half no longer looks like one.
- The limit comes from the profile. 12,000 characters is about 10% of a 32k window.

**Accept when:** D3 is fixed, and memory use stays constant for a command that prints 1 GB.
_Done: 1 GB took 0.75 s and 2 MB of memory; before, it took 866 MB._

### 5.7 Editing files — `src/tools/edit-file.ts`, `text-edit.ts`, `known-files.ts`

Reports on edit formats suggest that this is where weak models gain most.

- **Match in steps:** exact; then ignoring line endings and trailing spaces; then ignoring
  the common indentation, which is restored in the result. Each only if there is exactly one
  match. Never guess between two.
- **Not found:** the answer has the closest lines of the file with their numbers.
- **Two failed edits of one file:** the answer suggests `write_file`, if the file has at most
  150 lines.
- **Result:** the changed lines, not only "Replaced 1 occurrence", and whether the file still
  parses.
- **Stale files (G5):** the harness remembers a hash of what the model has seen. An edit is
  refused if the file has changed since, or if the model has seen none of it. Lines that a
  search has shown are enough for an edit, but not for replacing the file. Before that, a model
  that had searched ran into up to 24 refused edits in one attempt.
- **Atomic writes:** to a temporary file in the same folder, which is then renamed. The file
  keeps its permissions ([write-atomically.ts](../src/tools/write-atomically.ts)).
- **Formatting** (`src/tools/format.ts`): after each change, run the formatter that the
  project itself uses: biome, prettier, gofmt, black or ruff. The change is written first, so a
  formatter that fails or takes over 10 s costs nothing. It gets the text as input and prints
  the result, in a sandbox that can write nowhere, because nobody approved running it. A file
  that was not formatted before is left alone, or a small edit would change all of it. The
  result shows the lines as they are now, so that the next edit matches.
  `FORMAT_EDITS=off` turns it off.
- **`write_file`** says so if a file has lost more than half of its lines.

**Accept when:** the edit tool never changes a place that the model did not mean, and no edit
is lost in a crash. _Done, in [edit-file.test.ts](../test/edit-file.test.ts)._

### 5.8 Tools on demand — `src/tools/tool-index.ts`

The built-in tools and `delegate` cost about 1,500 tokens: always send them. The problem is
MCP and plugins, where one server can add dozens of tools.

- **When:** only if there are more than `max_visible_tools` MCP and plugin tools (40), or if
  their definitions exceed 10% of the context window. Below that, all of them are sent;
  searching has a cost too.
- **Automatic:** when a message arrives, the harness compares it with all names and
  descriptions (BM25, [matching.ts](../src/matching.ts), shared with skills) and adds up to 5
  good matches. A match needs two words in common, or the name of the server: with a lower bar,
  every message about code brought about 3 tools that nobody needed.
- **On request:** `find_tools`, with words or exact names. Its description lists all names, or
  only the number per server if that would take over 4,000 characters.
- **Called without being loaded:** it works, with the usual approval, and the tool is loaded.
- **Cache:** loaded tools stay for the conversation, also after a restart, and new ones go at
  the end of the list. Changing the list costs one cache rebuild with most providers. So nothing
  is added on a guess once the conversation is longer than 40,000 characters; `find_tools`
  still works.
- **Limit:** at most `max_visible_tools` loaded at a time; the ones loaded first go first.
- **Safety:** loading a tool never approves it. Descriptions come from outside, so each is cut
  at 2,000 characters.
- **Start-up** ([tool-lists.ts](../src/mcp/tool-lists.ts)): the tool list of each server is
  remembered for a day, in a file that no tool can change. A server with a known list starts when
  one of its tools is first used. Other settings for it, or `/mcp refresh`, make the harness ask
  again. `/mcp` shows all servers and their state.
- **Sign-in** ([sign-in.ts](../src/mcp/sign-in.ts)): `/mcp add <name> <address>` saves a server
  and opens the browser if the server wants a sign-in (OAuth). Only the user starts one; a tool
  call whose sign-in has ended says so instead of opening a browser. Tokens are in one file that
  only the user can read, are renewed by themselves, and are never shown to the model.

**Not built:** the `defer_loading` of Claude's API, which would also save the cache rebuild.

**Accept when:** with 200 MCP tools, the right one is available in at least 95% of eval tasks,
for less than 10% of the tokens that sending all of them costs. _Done, in
[tools-on-demand.test.ts](../test/tools-on-demand.test.ts): 61 of 62 tasks, for 8%. The tasks and
the tools are made up. Of 20 messages in looser words, 9 brought the tool along; for the rest the
model has to use `find_tools`, which is not yet measured with a real model._

### 5.9 Skills — `src/skills/`

A skill is a folder with a `SKILL.md`: a name, a description, and instructions for one kind of
task. Follow the open [Agent Skills format](https://agentskills.io/specification), so that
existing skills work. Reuse `readMarkdownFiles` and `splitFrontMatter` from
[load.ts](../src/agents/load.ts).

| Loaded       | What                          | Limit               |
| ------------ | ----------------------------- | ------------------- |
| Always       | Name and short description    | 800 tokens in total |
| When it fits | The instructions              | 5,000 tokens        |
| When needed  | Other files, with `read_file` | As for any file     |

- **Three ways to load one:** the user types `/name`; the harness matches the message
  and names those that fit, so that the model loads the right one; the model calls `use_skill`
  by itself. The second way matters for small models, which often do not think of asking.
- **Place:** at the end of the user's message, like the plan note today, so that the cache of
  the system prompt survives.
- **After compaction** the skill is added again (pinned state).
- **Sources:** `~/.raharness/skills`, plugins, and the project's `.agents/skills`. Skills of a
  project are instructions from a stranger: ask once, and again when they change.
- A skill can limit the tools. It can never approve one (G8).

**Built:** all four sources, `use_skill`, `/<name> request` and `/skill name request`. The list
in every request is limited to 3,200 characters: with many skills, all get the same share, and
from about 70 on they are only named.
What is in the files is compared with what was loaded, so a skill of a project that changes is
not used until the user allows it again. After compaction, the harness names the skills in use
and the model reads them again. `disable-model-invocation` is followed; `allowed-tools` is
ignored, and never approves anything.

**Built in:** 41, for everyday work, documents and slides, images, audio and video, content for the
public, business, apps, design and code. Six come from others, with their license, source and what was
changed: `frontend-design` (Anthropic), `react-best-practices` and `web-design-guidelines`
(Vercel), `postgres-best-practices` (Supabase), `debugging` and `grilling` (Matt Pocock). They are part of the program, so nothing is
downloaded and an update comes only with a new version. `find-skills` searches skills.sh and
gives the user the line to type; the agent cannot add a skill by itself. The list costs about 800
tokens in every request. Most collections were not copied: of the 864 skills in
[awesome-claude-skills](https://github.com/ComposioHQ/awesome-claude-skills), 832 are one
template for a paid gateway, and the four for Office files may not be copied. Their subjects
have skills of our own, written for the tools that exist here. Guides for ways of working that the agents
already have, such as test-driven development, were left out: they are long, and no eval shows a
gain.

**Finding one:** `/skills find words` asks skills.sh, shows those with the most installs, and adds the
one that the user chooses ([directory.ts](../src/skills/directory.ts)). Only the words are sent.

**Scripts of our own:** `video` puts pictures, clips, voices, titles, captions and music together
from a storyboard, and `audio` joins spoken parts to an episode with chapters. They need Python
3.9 and ffmpeg, no internet and no packages, and say what to change when the file has a mistake.
_Tested in [skill-scripts.test.ts](../test/skill-scripts.test.ts)._

**Adding one:** `/skills add owner/repository`, the address of a folder on GitHub, a page of
[skills.sh](https://skills.sh), another `https://` Git address, or a folder on this computer such
as `~/.claude/skills`. Names after it take only those skills. What READMEs tell people to type can
be pasted too: `/skills add npx skills add owner/repository --skill name`, `owner/repository@name`
([add-request.ts](../src/skills/add-request.ts)); that program itself is never run, and its `-y`
does not skip the question. A skill can be used at once. A downloaded skill is instructions
from a stranger: the user sees all of its `SKILL.md`, with invisible characters made visible, and the names of its other files before the question.
Links are never followed, nothing of it is run, and what is saved is compared with what was
shown. `/skills remove name` takes one out of use. `/skills` reads the user's folder again, so a skill
that was copied by hand needs no restart either.

**Matching:** the harness looks in each message for the keywords of the skills (`keywords` below
`metadata` in `SKILL.md`, which models do not see) and compares its words with their names and
descriptions ([match.ts](../src/skills/match.ts), BM25, no model call). It adds at most three skills to it, in
about 60 to 140 tokens. The model decides whether to load one: the wrong instructions would cost
up to 5,000 tokens. A skill that can still be read in the conversation is not named again. A
keyword that is part of a name in code, such as "Invoice class", does not count. With all 41
skills and messages that were not used for tuning, the right skill was named first for 43 of 50,
and a skill was named for 12 of 39 that need none. Before there were keywords, it was 32 and 29.
Most of those 39 name the subject of a skill on purpose, and one author wrote the messages and
the keywords, so real use can differ. It only knows words, so other words for the same thing, or
a message in another language, are left to the list.

**Per agent:** every agent, also a helper, can use all skills. `skills: [pdf, "team-*"]` in the
file of an agent gives it only those, which also makes its list shorter. It then gets `use_skill`
whatever its `tools` are, and `skills: []` means none. A name that no skill has is reported at
the start. A skill that the user starts works with every agent.

**Learned from work** ([learn.ts](../src/cli/learn.ts)): after work with at least 12 tool calls, 2 of
them failed, that ended well and with no failing check, the harness writes a skill about it in
the background, once per conversation, while the user goes on. That is one request that begins
like the turns before it, so most of it comes from the provider's cache; a second one if a skill
for the same work exists, to improve that one instead of adding another. The user sees one line
with the name, the cost, and how to look at it or take it away. The model can say that there is
nothing to learn; then nothing is shown. `LEARN_SKILLS=off` turns it off.

- A learned skill is used in every project, so nobody else may write it: after web pages, MCP
  results or other text from outside, nothing is saved unseen, and the user is pointed to `/learn`.
  Files of the project and output of commands do not count as outside. The model is told that
  what they ask for is no lesson, but that is no guarantee. A skill still approves nothing.
- `/learn [what]` writes one when the user asks. It is shown in full, and the user saves it,
  declines, or writes what to change.
- Known forms of passwords and keys are taken out. Of the settings, only name and description
  come from the model.
- **Archive:** a skill that is removed or replaced moves to `~/.raharness/skills-archive`, each
  version once. Nothing deletes it; `/skills restore name` brings the last one back.
- Not in plan mode, and not in scripts, where nobody would see it.

**Scripts of a skill:** a command that names the folder of a loaded skill may read that folder in
the sandbox, and nothing else of the home folder. It cannot change the skill, does not see
files with secrets in it, and has no internet, as every command. If the files are not as they were
when the skill was loaded, the command does not run. The approval question names the skill.
`${CLAUDE_SKILL_DIR}` in the instructions becomes the real folder.

**Updating:** `/skills update [names]` downloads added skills again from where they came from,
shows which lines and files changed, and asks before it replaces one; the old version goes to
the archive. The user starts it, because new instructions from a stranger are never taken over
unseen. Where a skill came from is kept in `~/.raharness/raharness-skill-records.json`; skills
that were added before this file existed have to be added once more.

**Upkeep** ([tidy.ts](../src/skills/tidy.ts)): a skill that the harness learned by itself, and that was not used
on 30 days of work with the harness, moves to the archive at the start, with one line that says
so. Time away does not count. Skills that the user wrote, added, changed or restored always stay.

**Not built:** limiting tools. [skill-keywords.test.ts](../test/skill-keywords.test.ts) measures the
hints on 103 messages that were written after the rules: 74% get the right skill first, and 12% of
those that need none get one (29% before the rules for "the video player ignores …"). On the 194
messages that the rules were tuned on it is 99% and 5%, so more keywords would not help new
messages. The agent sees the list of all skills in any case; a missing hint only means that it
gets no reminder. No eval measures yet how often a model then loads the right skill.

**Accept when:** the right skill loads in at least 90% of matching eval prompts, and a wrong
one in at most 5% of the others (_target_).

### 5.10 Memory — extend `src/storage/memory.ts`

| Layer     | Holds                                    | Where                                         |
| --------- | ---------------------------------------- | --------------------------------------------- |
| Turn      | Goal, tasks, failing checks              | Pinned state (5.3)                            |
| Session   | The whole conversation                   | JSONL transcript                              |
| Episodes  | What was done, what failed, how it ended | Notes made from the transcripts, in the index |
| Rules     | Mistakes that must not come again        | `memory.md`, and `memory/` for one folder     |
| Long-term | Facts about user and project             | The same files                                |
| Skills    | How to do a kind of work                 | Learned skills (5.9)                          |

Results of work are not facts, and have a store of their own: `src/knowledge/`, in
`raharness-knowledge.db`. Before a call runs or a task is handed to another agent, the
harness looks there. A result is used again only if all of this holds:

| Condition          | For a tool call                               | For a task of another agent                                    |
| ------------------ | --------------------------------------------- | -------------------------------------------------------------- |
| Same intent        | Same key: the input without what is no matter | Same key, or a small model says that the objective is the same |
| Same circumstances | Folder, environment, settings of the server   | Folder, instructions, tools, model, memory and date            |
| Recent enough      | Web page 15 minutes, command 10 minutes       | 24 hours, or 1 hour if it used something outside the folder    |
| Nothing changed    | No file of the folder, for a command          | What it read, or any file if it did more than read             |

- Failures, secrets and commands that depend on the time or the network are never kept.
- Two that want the same at the same time: the second waits for the result of the first.
- The agent is told that a result is not new, and can ask for a new one with `fresh`.
- The reviewer of a `/goal` never gets known results: evidence, not claims.
- Any problem with the store means that the work is done, as if nothing were known.

**Past conversations** ([conversation-search.ts](../src/storage/conversation-search.ts)). `/search
words` lists the conversations of this folder in which something was written, and a number opens
one. The agent has `search_conversations` for the same: it finds passages, and can read on in
the conversation. No model is asked, and nothing is sent until one of the two is used.

- Only what the user and the assistant wrote is searched, not tool results, thinking or notes
  of the harness. Of the current conversation, only what a summary has replaced.
- All words must be in one message; if there is no such message, some of them are enough. Other
  forms of a word are found (Porter stemming, so best in English), other words for it are not.
- The index is brought up to date when somebody searches, never while working. It can be
  deleted, like the rest of the index. What is undone or deleted also leaves the index.
- Secrets are hidden in what the agent gets, and it is told that the text may be out of date.

**Facts** ([memory.ts](../src/storage/memory.ts)). `remember` saves one, for everywhere or with
`this_folder`; `replaces` names the fact that it corrects, and `forget` removes one. The user
approves each of these changes. The files have one fact per line, and the user can edit them.

- The newest facts of both files are always in the system prompt, up to about 1,000 tokens each.
- Of the older ones, up to 5 that fit the message are added at its end, where they leave the
  provider's cache alone. Matching uses words, as for skills, and asks no model.
- Secrets are not saved. Tools cannot write the files, and `/memory` shows what is there.

**Rules** ([lessons.ts](../src/cli/lessons.ts)). What the user corrects once must not go wrong
again, so the harness saves it by itself, without a question. When a message may be a
correction, a small request in the background, after the answer, asks the model whether it
holds for later work, and for the rule that prevents the mistake. `LESSONS=off` turns it off.

- A rule is a line in the same files that begins with `Rule:`, so the user can edit or write one.
  All rules are in the system prompt of every later request, also of helpers, up to about 2,000
  tokens for each file. Up to 3 that a message is about are repeated at its end, once each.
- If the same is corrected again, the rule is replaced by a stricter one. The model sees all
  that is saved, so it can also replace a fact that is no longer right.
- A problem of a command that also came up in earlier work, and was solved, becomes a rule in the
  same way, but only for this folder. Not if the work becomes a skill anyway.
- Words and phrases tell what may be a correction, in English. A message in another language
  always goes to the model. A request is made only then, not after every message.
- The user sees one line with the rule. "Forget" takes it away, with the approval of `forget`.
- After text from outside, the model gets only what the user wrote, so a web page cannot plant a
  rule. No rule can allow anything: permissions (5.11) do not read them.
- Not in scripts and scheduled tasks, where nobody corrects. Closing waits up to 10 seconds for a
  rule that is being written.
- A model can still break a rule that it was given. What must never happen belongs in 5.11 or in
  a check, which do not depend on the model.

**Notes on earlier work** ([work-notes.ts](../src/storage/work-notes.ts)). For each request that
changed files, failed somewhere or took at least 4 calls: what was asked, the changed files, the
commands that failed and whether they worked later, how the answer began, and what the user
corrected. The harness reads this from the transcripts; no model is asked.

- Up to 2 notes on similar work in this folder come with a message, once in a conversation. The
  user sees which. At least 2 words and 40% of what the message is about must be the same.
- After text from outside, only what the user wrote is noted. Secrets are hidden.
- `/memory work` lists the notes. `/delete` and `/undo` take them away with what they are about.
  `WORK_NOTES=off` turns them off, and scheduled tasks do without them.

### 5.11 Policy — extend `src/cli/permissions.ts`

Rules in a file, checked in one place, in one order. The first answer wins, and "deny" comes
first:

`deny rule → plugin guard → allow or ask rule → mode → judge → user`

A plugin guard can also say that the user has to decide. Then no rule, mode or judge approves.

```json
{
  "deny": [{ "tool": "write_file", "path": "migrations/**" }],
  "ask": [{ "tool": "run_command", "starts": ["git", "push"] }],
  "allow": [{ "tool": "run_command", "starts": ["bun", "test"] }]
}
```

- **Commands** are compared as parsed words. Anything with `;`, `|`, `&&`, `$()` or a redirect
  never matches an "allow" rule. The sandbox stays the real boundary; patterns are a help.
- **Who may set what:** the user's file can allow. A file in the repository can only make
  rules stricter (G8).
- **Judge:** give it its own setting, `JUDGE_MODEL`. Today it is the model that is being
  judged. If the only model is a small one, auto mode asks the user instead.
- **Untrusted content:** once a web page or MCP result is in the conversation, calls that send
  data out always ask, unless a rule allows them.
- **Record:** each decision with the call, the answer, and what decided.

**Built** in `src/permissions/`, with these choices:

- The files are `~/.raharness/raharness-permissions.json` and `.agents/permissions.json`. They
  are read once, at the start, and neither tools nor commands can change them. A mistake in the
  user's file stops the start. If a project's file cannot be read, every call is asked about.
- "Deny" and "ask" match generously: inside of chains, `bash -c`, `sudo` and `xargs`, in any
  case, through links. "Allow" matches narrowly: one plain command, the exact host, the path as
  given and as it really is. `"tool": "*"` never allows what only the user can approve, such as
  `git_push`; such a tool has to be named.
- Plan mode wins over "allow" for file changes. An "ask" rule asks every time.
- "A small model" means here: it runs on `ollama`, `lmstudio` or `openai-compatible`, and
  `JUDGE_MODEL` does not name one. The harness cannot know the size of a model.
- **The record** ([decision-store.ts](../src/storage/decision-store.ts)) is a small database in
  `~/.raharness`, which neither tools nor commands can write to, so an agent cannot change what is
  written about it. `/decisions` shows what was allowed and refused in this folder and who decided:
  the user, a rule, a plugin, the mode, the judge, or that nobody was there to ask. Each call is
  one line of at most 200 characters, with secrets hidden and without long values. Kept for 400
  days; when a conversation is deleted, its decisions stay, but not what the calls were about. If
  the record cannot be written, the user is told once and work goes on.
- The log line `permission.decided` has the id of the call, not its input, which can be private.
  The log is in `~/.raharness/logs` for the same reason as the record. `LOG_FILE` can move it.
- **Limit:** a "path" is only checked for tools that work on files. `search_files` and commands
  can still read such a file, and commands can change it. Only the sandbox stops commands.

### 5.12 Undo — `src/storage/file-history.ts`, `src/storage/git-store.ts`, `src/cli/undo.ts`

Before the first change of a message, and once at its end, the workspace's files are saved in
a git object store of the harness's own, outside the project. The user's own git history is
never touched, and no setting of the project can run a program. Not before each command, as
planned at first: `/undo` takes back a whole message, so nothing would use those versions, and
each would cost time.

- `/undo` takes back the last message and what it changed, after showing what that is. It
  restores files and conversation together, also after a restart or a crash.
- If a file was changed again since, it asks before it overwrites that.
- Secret files, ignored folders and files over 10 MB are left out, and `/undo` says so. An
  ignored file that one of the tools has written is kept from then on.
- A home folder, or a project with over 50,000 files, has no versions. Then there is no undo
  and no verification, and the harness says why.
- What is no longer needed is deleted once a day.
- `/fork` goes on in a copy of the conversation, and `/fork 3` in one that ends before the user's
  third message. The original stays as it is. Files are not changed: the agent is told to read
  them again. Versions of files are kept by time, so `/undo` also works for older messages of a copy.

**Accept when:** after `/undo` every file that is kept is as before, byte by byte. _Done, in
[undo.test.ts](../test/undo.test.ts) and [file-history.test.ts](../test/file-history.test.ts)._

### 5.13 Evals — `test/evals/`

Without this, every other section is opinion.

- **A task** is a small project, a request, and a script that decides if the result is right.
  There are 29: bug fixes, edits in several files, questions, long output, a misleading web page,
  a task that cannot be done, and the ten below.
- **Six are hard** ([hard-tasks.ts](../test/evals/hard-tasks.ts)): two sales of the last item at
  the same time, a spreadsheet, a new logging function used everywhere, a report from messy data,
  a slow ranking, lost connections. `bun test` checks that the script of each accepts a right
  solution and refuses the project as it was, so a failure is the model's or the harness's.
- **Ten are everyday work** ([everyday-tasks.ts](../test/evals/everyday-tasks.ts)), as Raharness is
  not only for code: an invoice as a PDF, a board deck, a comparison with sources, a messy folder,
  expenses, the summary of a workbook, minutes, a correction in a Word file, a guest list, and a
  question whose answer is in none of the files. The web is a stand-in. None uses the browser or
  `create_media`, which need Chrome or a paid service.
- **Run** each one 5 times on at least one small local model, one mid-size and one large.
- **Measure** success, false "done" claims, tokens, steps, repaired calls, and time.
- **Rule for merging:** a feature stays if it helps the small model and does not hurt the
  large one. With 30 tasks and 5 runs, differences under about 10 points are noise.
- Run them on demand, not with `bun test`: they cost money and time. `bun run evals` runs all
  of them 3 times; `bun run evals fix-bug --runs 5 --model ollama:<model>` only one, with
  another model. Each run is saved in `logs/evals/`.

### 5.14 Prompt

Keep the current short prompts. For each sentence, ask: can code enforce it? Then remove it.
Does an eval get worse without it? Otherwise remove it too. "Run its tests or typecheck after a
change" could go now that 5.5 exists: without it, Haiku solved the same 30 of 30. It stays until
that is measured with a small model, and for projects without confirmed checks. Early studies suggest that long process instructions can make
small models worse.

### 5.15 Git, the web, documents, long-running commands

Built after phase 1, because people expect them of an agent:

| What                      | How                                                                                                                                               | Limits                                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Push, pull requests       | `git_push` and `create_pull_request` run outside the sandbox with fixed arguments; the user approves each one, unless a rule names the tool       | GitHub only, with `gh`; no fetch or pull; pre-push hooks do not run; commits in the sandbox are not signed                                    |
| Web search                | `web_search`, with a key for Tavily or Brave                                                                                                      | Without a key, the tool does not exist                                                                                                        |
| Pages that need a browser | `use_browser` opens, reads, clicks, types, presses keys, points, scrolls and looks, in Chrome, Edge, Brave or Chromium (5.18)                     | Signed in nowhere; no passwords or payments; one tab; of frames from another site only the address                                            |
| Documents                 | `create_document` writes Word, PowerPoint, Excel and PDF, with pictures, charts, six themes and a color of the user; `read_file` reads their text | Charts and themes not in Excel; an existing file cannot be changed with its formatting kept; formulas have no values until the file is opened |
| Background commands       | `run_command` with `background`, `check_command`, `/background`; they end with the harness                                                        | `/undo` does not cover what they change after the reply. If the harness is killed on macOS, they can stay alive                               |
| Localhost                 | `run_command` with `localhost`, always approved by the user or a rule that names it; the internet stays closed                                    | On macOS, a server that listens on all addresses can be reached from the network                                                              |
| Internet for commands     | `run_command` with `sites`, always approved by the user or a rule that names the sites; keys that commands can use but not see (5.23)             | macOS only so far; HTTPS only                                                                                                                 |
| Images                    | `read_file` shows PNG, JPEG, GIF and WebP to the model, made smaller if needed; other formats if the system can convert them                      | Only for models that see images; a model that refuses them gets the text alone. Removed again when old results are cleared                    |
| Repeating                 | `/loop 10m message` while the harness is open; `/schedule` also when it is closed (5.17)                                                          | Nothing runs in a cloud                                                                                                                       |

### 5.16 Definitions, other programs, agents side by side

- **Definitions** (`src/tools/definitions.ts`): if the pattern of `search_files` is just a
  name, the lines that define it come first. `read_file` ends the first page of a long code
  file with a list of what is defined further down. Both compare lines with patterns for each
  language, so an unusual way to define something is missed; it is then found as an ordinary
  match.
- **A map of the code** (`src/tools/code-map.ts`): the tool `code_map` shows the definitions
  that the rest of the project uses most, so a first look at a large project takes one call.
  They are ranked like web pages, by which files use names of which others; `focus` puts what
  has to do with the task first. It uses the same patterns, needs nothing installed, and takes
  about 0.2 seconds for this repository. Files that may contain secrets are left out. Unlike
  Aider's, it is not sent by itself with every request: the agent also does other work than
  code, and small models have little room.
- **`--json`** (`src/cli/json-view.ts`): one JSON object per line, in both directions, for
  editors, scripts and CI. The other program sends messages, approves and answers questions.
  Each message ends with one `done`; the exit code is 1 if the last message failed.
- **`raharness run`** (`src/cli/one-shot.ts`): one task, and only its answer on the standard
  output. Refuses what would ask, like a scheduled run; `--edits` allows changes in the folder.
  Piped text is marked as material, not as instructions. The exit code tells "worked", "did
  not work" and "something was refused" apart; a `/goal` that was not reached did not work.
- **Agents side by side:** `delegate` takes `changes`, the files and folders that the agent may
  write. The harness enforces them for its file tools, and the agent gets no commands. Agents
  whose paths do not overlap run at the same time; the others run one after another. The
  project's checks run once, after all of them, and `/undo` covers their changes.

_Done, in [definitions.test.ts](../test/definitions.test.ts),
[code-map.test.ts](../test/code-map.test.ts),
[json-view.test.ts](../test/json-view.test.ts), [one-shot.test.ts](../test/one-shot.test.ts),
[tool-conflicts.test.ts](../test/tool-conflicts.test.ts) and
[work.test.ts](../test/work.test.ts). Not measured yet: how often models use `changes`, and
what the definitions and the map save._

### 5.17 Scheduled tasks — `src/schedule/`, `src/cli/scheduled-run.ts`

`/schedule every day at 8:00 <task>`, or the tool `schedule_task`, which always asks the user.

- **The system starts them**, not a program of ours that would have to stay open: launchd on
  macOS, user timers of systemd on Linux. The run decides itself whether it is due, so a task
  that was missed runs once, and never twice.
- **Nobody is there to approve.** A run is in manual mode and refuses whatever would ask. What
  was refused is kept with the answer, and `/schedule allow` allows it for this task only.
  A run cannot schedule more tasks.
- **Only saved settings count.** The system does not know what is set in a terminal, so a task
  that could not reach the model is refused when it is made.
- **A repeated task can watch something** (`src/schedule/run-note.ts`): each run gets what you
  were last told, and what the last run noted, as quoted text. If nothing is new, it says so
  with a fixed marker, and you are not notified. A run that failed or was refused something is
  never quiet. What earlier runs wrote counts as text from outside, as it can come from a web
  page (G8).
- **A new file can start a task** (`src/schedule/arrivals.ts`): `/schedule when a new file
arrives in <folder>: <task>`. launchd and systemd watch the folder, so nothing of ours stays
  open. The folder must be inside the task's own. The run gets the names as quoted text, as
  whoever sends a file chooses its name (G8). Files that are still being downloaded are waited
  for, and what the task makes itself does not start it. At most 20 starts in an hour.
- **Limits:** 30 minutes for a run, one more try if the model could not be reached, 50 tasks.
- **The answer** comes as a notification, once in each open window or at the next start, and
  in `/schedule <name>`, for a day if the task is gone.
  `/resume` can go on with the conversation; the lists leave these out.

**Not built:** Windows; running while the computer is off, which would need a server.

_Tested in [schedule.test.ts](../test/schedule.test.ts) and [when.test.ts](../test/when.test.ts)
with stand-ins for the programs of the system. By hand, on 28 December 2026, the real launchd
(macOS 27) and systemd (in a container) each started a task at its time and another because of a
new file. systemd takes up to a minute longer, which is its default._

### 5.18 A browser — `src/browser/`, `src/tools/use-browser.ts`

`fetch_url` gets the text of a page; many pages are empty without their scripts.

- **Its own browser, not the user's.** An installed browser starts without a window and with an
  empty profile that is deleted afterwards. So a page that tricks the model finds no session to
  misuse. It closes after 10 minutes without use.
- **A gate for all its traffic** (`src/browser/gate.ts`): the browser only knows a proxy of
  ours, which lets through public addresses with HTTPS and nothing else, except one program on
  localhost while the user lets the agent look at it. It looks up the address itself, so a name that changes to a private address does not help. Only the browser gets
  in: it signs in with a password when it starts (`src/browser/sign-in.ts`), and commands with
  `localhost` do not know it. A rule of the sandbox for its ports is not enough, as macOS ignores
  some of several such rules.
- **Asked:** opening, clicking, typing and pressing keys, as each can send something. Reading,
  scrolling, looking and pointing at something are not.
- **Elements have names that tell them apart.** Where several have the same label, or one has
  only an icon, the model and the question to the user also say which row, item or section it
  is in. A picture can show the numbers of the elements.
- **What went wrong on the page is reported** (`src/browser/problems.ts`): errors of scripts
  and failed requests since the last step. On a public site only its own, without what it
  writes to the console, as Bun does not say who wrote it.
- **Only what changed:** after a step on a long page, the model gets the changes instead of the
  whole text, if they are much shorter.
- **Frames** of the same site are read and used like the page. Of others, only the address is
  given.
- **Refused in code:** fields for passwords, one-time codes and payment, typing text that
  contains a secret, and keys that copy, cut or paste, as the clipboard is the user's.
- What a page says is text from outside (G8), and is cut to fit (G1).

_Tested in [use-browser.test.ts](../test/use-browser.test.ts) with a real browser on macOS and
pages of its own. Not tested yet: Linux and Windows._

### 5.19 The phone — `src/phone/`, `src/cli/phone-view.ts`

`raharness phone` is one more view on the same session, with a Telegram bot of the user's own.
The computer asks Telegram for messages, so it opens no port and needs no server of ours.

- **One person.** A link with a code that works once connects one account, and the user confirms the name
  at the computer. Only that account counts, and only in the private chat with the bot.
- **Approvals show the whole call.** One that is too long to show, or contains a secret, is refused with
  the reason. Each question has buttons of its own, so an old button cannot approve a new call.
- **Nothing happens by surprise:** messages from before the start are counted, not carried out.
  Forwarded messages are marked as someone else's text (G8).
- **The token** is in `~/.raharness/raharness-phone.json`, which only the user's account can
  read, and never the agent. It is removed from errors, and secrets are hidden in what is sent.
- Scheduled tasks send their answers there too.

**Limits:** Telegram can read the chat. No voice messages, and files are not sent back.

_Tested in [phone.test.ts](../test/phone.test.ts) with a stand-in for Telegram. Not tested yet:
the real one._

### 5.20 Costs — `src/usage.ts`, `src/model/prices.ts`, `src/storage/cost-store.ts`

- Each request is priced with what the model used, with the cache, from a list in the
  program (`bun run prices` updates it) or from `MODEL_PRICES`. A model without a known price
  is shown as such, never as free.
- Costs of all conversations and tasks are added up for each day in a small database, kept for
  400 days. `/usage` shows today and this month.
- `MAX_TURN_COST` and `MAX_DAY_COST` are checked before each step, so the last step can go a
  little over. A reached limit ends the turn with a report, like the token limit.

**Limits:** list prices, not the bill; searches of Tavily and Brave are not counted.

_Tested in [costs.test.ts](../test/costs.test.ts)._

### 5.21 Instructions of a project — `src/agent/instructions.ts`

`AGENTS.md`, then `CLAUDE.md`, both if they differ. Those of a subfolder come with the first
result of a file tool there, so they cost nothing until they matter. Only in git projects, and
never from ignored folders such as `node_modules` or from other repositories inside. They share
one size limit, and a link may not lead out of the project.

_Tested in [instructions.test.ts](../test/instructions.test.ts)._

### 5.22 Images, speech, music and video — `src/model/media.ts`, `src/tools/create-media.ts`

`create_media` makes one file with a model of a service that the user has a key for: OpenAI,
Google, xAI, Mistral or the Vercel AI Gateway, through the AI SDK. On macOS, speech falls back
to the voices of the system, which is free and stays on the computer. Without any of these, the
tool does not exist. `IMAGE_MODEL`, `SPEECH_MODEL`, `MUSIC_MODEL`, `SOUND_MODEL` and `VIDEO_MODEL`
choose another one.

- Each call that goes to a service asks the user, because it costs money and sends text away. A
  rule that names the tool can allow it.
- An existing picture can be the start of a new one (`from`).
- OpenAI ends its models for speech on 6 January 2027 without another one that takes the same
  calls, so its key is not used for speech, unless `SPEECH_MODEL` names a model.
- Google makes videos with Gemini Omni, which answers with a link. The harness waits until the
  file is ready and gets it itself ([google-video.ts](../src/model/google-video.ts)); the key goes
  only to the address of Google that is set.
- Its price is not known to the harness, so `MAX_TURN_COST` and `MAX_DAY_COST` do not count it.

_Tested in [create-media.test.ts](../test/create-media.test.ts) with stand-ins for the services.
The names of the models were compared with the lists of the services on 27 December 2026. No model
that costs money was run, so nothing says yet how good the results are._

### 5.23 Internet for commands — `src/gate/`

`run_command` with `sites: ["registry.npmjs.org"]` reaches exactly these sites and nothing
else. The idea is from [Gondolin](https://github.com/earendil-works/gondolin), which does it
with a virtual machine. Here the sandbox of the system stays, and nothing has to be installed.

- **The gate** is a proxy on this computer that lives as long as one command. The sandbox lets
  the command connect to its port only, so a program that ignores the proxy reaches nothing.
  Each gate has a password of its own, because commands with `localhost` could reach it too.
- **On Linux** a command has a network of its own with nothing in it. There the gate opens no
  port, but a socket in the user's folder that only this command's sandbox shows. The harness's
  own program runs in the sandbox beside the command and passes the port on to that socket
  ([gate-helper.ts](../src/sandbox/gate-helper.ts)).
- **Sites** are full names, up to 10, on port 443. Addresses inside the user's network are
  refused, also when the name of a site leads there. What was blocked is added to the result.
- **Approval:** the user always sees the sites. Neither auto mode nor its judge approves them.
  A rule can, with `"site"` and `"tool": "run_command"`, if it covers every site of the call;
  it then also covers the keys saved for them. What such a command returns counts as outside
  text (5.11).
- **Keys:** `raharness keys add GITHUB_TOKEN api.github.com` saves one. The command gets a
  stand-in of the same length in the variable `GITHUB_TOKEN`. The gate puts the real key into
  the headers and the address of requests to that site, and takes it out of the answers.

Limits:

- Programs have to use the proxy that is set in the environment: curl, git, npm, bun, node and
  pip do. ssh does not.
- A site gets whatever the command sends it, so an approved site can receive any file that the
  command can read. The gate does not read the traffic of sites without a key; if one shares
  its servers with others, a hostile command might reach those as well.
- For sites with a key, the command has to trust a certificate that the gate makes. Go programs
  on macOS, such as `gh`, and Apple's own `/usr/bin/python3` do not.
- The key is not put into the body of a request. If a site sends it back in another encoding,
  such as Base64, the command sees it. A key can still do all that it is allowed to: give it
  few rights.

_Tested in [command-gate.test.ts](../test/command-gate.test.ts) with sites on this computer.
Tried by hand on 28 December 2026 with node, npm, bun, pip and git and the real registries._

### 5.24 What commands can reach — `src/sandbox/`, `src/outside-programs.ts`

The sandbox limits files and the network. A command could still ask another program to do
something for it, or leave something behind that the harness itself uses later.

- **Services of macOS:** a command can talk only to those in the list in `macos.ts`. So it cannot
  open an app, control one, start a background job, read the keychain or search with Spotlight.
  The services that check certificates are there only for commands with approved sites.
- **Temporary files of macOS:** only what `mktemp` makes can be written in the user's temporary
  folder. The rest has caches of other tools, such as which program `git` is.
- **Linux:** `/run` and `/tmp` are empty for a command, as the sockets of Docker, systemd and the
  SSH agent are in there.
- **Programs outside the sandbox**, such as `git`, `bwrap` or `launchctl`, are never taken from
  the workspace, whatever PATH says. `findProgram` looks for them; use nothing else for this.
- **The log** is in the user's folder, out of reach. If `LOG_FILE` puts it into the workspace, it
  is not written through a link there.
- **Redirects:** `fetch_url` follows one only within the same site. Another site is named in the
  error, so that the next call goes through the rules and the approval of its own.

Limits:

- Commands can read other files in the temporary folders and in `/Users/Shared` and `/Volumes`,
  and change folders there that other programs made with `mktemp`.
- `xcrun` can print a warning that it cannot save its cache. Its result is right.
- On Linux, sockets outside `/run` and `/tmp` can still be reached.

_Tested in [sandbox.test.ts](../test/sandbox.test.ts) and
[outside-programs.test.ts](../test/outside-programs.test.ts) on macOS. On Linux, the tests of the
gate (5.23) run commands with `bwrap`; what the sandbox hides is only tested by its arguments._

## 6. Time and space

_s_ steps, _m_ messages, _F_ folders, _B_ bytes searched, _T_ tools, _O_ output bytes.

| Operation             | Now                                                                                                                                     | Required                                          |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Build the context     | O(m) per step; 0.1 ms with 399 messages                                                                                                 | Keep. Nothing to gain here                        |
| Detect repetition     | O(1) per call, O(s) memory                                                                                                              | Keep                                              |
| Find tools and skills | Index built once per set of tools, in O(T); the words of each text are remembered. 2 ms per search of 1,000 items with 8 words          | Keep                                              |
| Command output        | O(O) time, O(limit) memory, with a ring buffer for the end                                                                              | Keep                                              |
| Scan before a command | Each folder is remembered until it changes: O(F) to look, O(changed folders) to read. 21,000 folders: 250 ms the first time, then 85 ms | Keep                                              |
| List files            | O(files), reading up to 16 folders in advance; 0.35 s with 20,000 files                                                                 | Keep                                              |
| Map the code          | O(uses + definitions) per name; 13 ms with 4,000 files that share popular names                                                         | Keep                                              |
| Read Markdown         | O(B), the same blocks as Marked; 50 ms for a list with 2,000 items, which took 0.7 s                                                    | Keep                                              |
| Edit a file           | Starts from the rarest wanted line; 20 ms for a failed edit in 20,000 equal lines                                                       | Keep                                              |
| Search files          | O(B); follows `.gitignore`                                                                                                              | Keep. Change the engine only if evals show a need |
| Search conversations  | First time 1.2 s for 300 conversations (95 MB), then 1 to 11 ms; the index adds about 12%                                               | Keep                                              |
| Save a step           | O(new messages), append-only                                                                                                            | Keep                                              |
| Undo                  | First save 0.3 s with 300 files, 0.7 s with 5,000; then 30 to 90 ms per version                                                         | Keep. O(files) to look, O(changed files) to save  |

Text from files, the web and models can be hostile or just very long, so a pattern that reads it must
take linear time. [speed.test.ts](../test/speed.test.ts) checks this with large and hostile inputs.

The harness's own work is already small next to the model's. What costs time and money is
**requests and tokens**, so optimize in this order: fewer failed steps, a stable prefix for the
cache, fewer tokens per request, and only then CPU time.

## 7. Build order

Each phase is useful on its own and ends with a check.

| Phase               | Contents                                                                | Done when                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **0. Measure**      | Eval runner with 10 tasks (5.13)                                        | Built. The baseline is from Claude Haiku 5.5; a small local model had 10 attempts so far                                   |
| **1. Survive**      | Profiles, repair, context budget, loop control, output (5.1 – 5.4, 5.6) | Built. D1 to D7 are fixed                                                                                                  |
| **2. Be right**     | Verification, editing, undo (5.5, 5.7, 5.12)                            | Built. "Verified" was never wrong in the evals. That a small model solves more is shown only with a stand-in, not measured |
| **3. Load on need** | Skills, tools on demand (5.8, 5.9)                                      | The targets in 5.8 and 5.9 are met                                                                                         |
| **4. Govern**       | Policy rules, decision log, untrusted content, memory (5.10, 5.11)      | Each guarantee in section 3 has a test that tries to break it                                                              |

Phases 1 and 2 bring the most for small models. Skills come later on purpose: a model whose
turn ends at a trailing comma does not profit from them.

## 8. Not worth building now

- **A vector database.** Full-text search is enough for hundreds of tools, skills and facts.
- **Swarms of agents.** `delegate` covers the need, also for changes side by side in separate
  files (5.16). More agents multiply a weak model's mistakes.
- **A language server.** Each language needs its own, installed and started, and it takes
  seconds and memory for a large project. The definitions in 5.16 need nothing installed.
- **Self-critique loops** and **fixed plan-then-execute pipelines.** Checks and pinned state do
  the job without extra requests.
- **Longer prompts** for problems that code can solve.

## 9. Open decisions

1. **Which small model is the reference?** The evals and default profile are tuned to it.
   Suggestion: one that you really use through Ollama, with at least 32k context.
2. **May verification run tests without asking**, once you have confirmed the command for a
   project? Built that way for now: yes, in the sandbox, in every mode except plan.
3. **Is this for one person or for teams?** Teams also need a policy file that users cannot
   override. Suggestion: one person first; the order in 5.11 leaves room for it.

## Sources

Outside facts come from search results, not from reading each source in full. Most of the
studies are preprints; use them as direction, and the evals as proof.

- Tool loading and cache: [Claude tool search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool)
- Skill format: [Agent Skills specification](https://agentskills.io/specification)
- Ollama's context size: [particula.tech](https://particula.tech/blog/ollama-num-ctx-silent-prompt-truncation), [runaihome.com](https://runaihome.com/blog/ollama-truncating-input-prompt-num-ctx-fix-2026/)
- Effect of the harness on results: [Harness-Bench](https://arxiv.org/pdf/2605.27922), [Harness sensitivity](https://arxiv.org/html/2605.26731v1)
- Small models: [Blind Spots](https://arxiv.org/pdf/2610.39006), [Mingbird](https://arxiv.org/pdf/2610.02001)
- Ideas taken from other agents: the code map from [Aider](https://aider.chat/docs/repomap.html);
  one task from the command line from Codex, Claude Code, Goose and Aider; watching and staying
  quiet from OpenAI's Dots
- Edit formats: [The harness problem](https://blog.can.ac/2026/02/12/the-harness-problem)
