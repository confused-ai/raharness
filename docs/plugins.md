# Plugins

A plugin adds tools, slash commands, agents, skills and MCP servers to the harness. It can
also stop tool calls or have you decide about them, change what agents see of a result, tell
agents something along with your message, and follow what they do.

**A plugin is trusted code.** It runs inside the harness, outside the sandbox, with
your rights and your environment, including your keys. Install only plugins that you
would run as a program yourself.

## Install one

In the harness, without starting it again:

```
/plugins                          what is used, and what failed
/plugins add owner/repository     from GitHub, also with an address there
/plugins add ./my-plugin          from a folder on this computer
/plugins add <source> <name>      one of several plugins in the same place
/plugins add <source> as <name>   under another name
/plugins remove <name>
/plugins reload                   after you changed a plugin or its settings
```

`/plugins add` shows what the plugin brings and where you can read its code, and asks before
it uses anything of it. Adding one that you already have replaces it and keeps its settings.
The old version, and a plugin that you remove, go to `~/.raharness/plugins-archive`.

Nothing else is installed: packages that a plugin needs have to come with it, in its
`node_modules`. Links in it are left out.

If a plugin that is in use cannot be loaded again, all plugins stay as they were. During a
change, the old and the new version of a plugin exist at the same time for a moment.

By hand, it takes a folder `~/.raharness/plugins/<name>/` and an entry in
`~/.raharness/raharness-plugins.json`, then `/plugins reload`. The folder's name is the
plugin's name: up to 24 of `a-z`, `0-9` and `-`. It cannot be a link.

```json
{
  "plugins": {
    "guard": {
      "required": true,
      "allow": ["rules"],
      "config": { "blocked": ["git push"], "ask": ["rm -r"] }
    }
  }
}
```

A folder alone does nothing: only plugins in this file are used.

| Setting    | Default | Meaning                                                                 |
| ---------- | ------- | ----------------------------------------------------------------------- |
| `enabled`  | `true`  | `false` turns the plugin off, unless it is `required`                   |
| `required` | `false` | The harness does not start without this plugin                          |
| `allow`    | `[]`    | Its tools that run without your approval; `*` stands for any characters |
| `config`   | `{}`    | Passed to the plugin; `${NAME}` is read from the environment            |

`allow` also covers the tools of the plugin's MCP servers. Set `required` for every
plugin that enforces a rule. Otherwise the harness starts without it if it fails to
load, and only shows a problem. A mistake in this file always stops the harness.

## Write one

```
guard/
  plugin.json      required
  main.ts          optional: code, named by "main" in plugin.json
  agents/*.md      optional: agents, written like those in ~/.raharness/agents
  commands/*.md    optional: messages to send with a slash command
  skills/*/SKILL.md  optional: instructions for one kind of task
  mcp.json         optional: MCP servers, written like raharness-mcp.json
```

`plugin.json`:

```json
{
  "apiVersion": 1,
  "version": "1.0.0",
  "description": "Stops chosen commands",
  "main": "main.ts"
}
```

The main file exports a function, which may be async. It gets everything it needs as
its argument, and must add everything before it returns:

```ts
export default ({ z, config, addTool, addCommand, addGuard, on, onClose }) => {
  addTool({
    name: "find_ticket",
    description: "Finds a ticket by its number",
    input: z.object({ number: z.number().int() }),
    readOnly: true,
    run: async ({ number }, { signal }) => {
      const response = await fetch(`${config.url}/tickets/${number}`, {
        signal,
      });
      return response.json();
    },
  });
};
```

With `reuseMinutes: 10`, the same call within ten minutes, by any agent in the same
folder, gets the known result instead of running again. Use it for slow or costly
lookups that change nothing. A call of a tool of the plugin that is neither `readOnly`
nor reusable makes the known results of all its tools void.

| Function          | Purpose                                                                                 |
| ----------------- | --------------------------------------------------------------------------------------- |
| `addTool`         | A tool for agents. Text is passed on as it is; anything else becomes JSON               |
| `addCommand`      | A slash command. Return text to show it, or `{ prompt }` to send it to the agent        |
| `addGuard`        | Checks each tool call before it runs. Return a reason to stop it, or `{ ask: reason }`  |
| `addContext`      | Returns text that the agent gets along with a message, or nothing                       |
| `addResultFilter` | Returns what the agent sees instead of a tool's result, or nothing to leave it as it is |
| `on`              | Follows events, see below                                                               |
| `onClose`         | Cleans up when the plugin is removed or reloaded, or the harness ends                   |
| `log`             | Writes to the harness's log file                                                        |

`config`, `folder` (where the plugin is installed) and `z` (zod) are there as well.
All types are in [src/plugins/api.ts](../src/plugins/api.ts). A complete example is
in [examples/plugins/guard](../examples/plugins/guard).

**Guards.** With `{ ask: "It changes the shop." }` you are asked each time, also about calls
that would run without asking otherwise, and your reason is shown. If one guard asks and
another one blocks, the call is blocked. A plugin cannot approve a call.

**Context.** `addContext(({ message, agent, isHelper }) => ...)` runs once before each
message is worked on, not for what you write while the agent works. All plugins together can
add up to 8,000 characters. The harness treats this text like a web page: from then on, calls
that send data out ask you first.

**Result filters.** They get the text of a result, not its images, one filter after the
other. When a long result is kept in a file, that file has what the tool returned.

| Event               | When                                                 |
| ------------------- | ---------------------------------------------------- |
| `conversationStart` | A conversation is new, or was opened again           |
| `conversationEnd`   | You left it for another one, or the harness ends     |
| `summarized`        | Its earlier part was replaced by a summary           |
| `turnStart`         | An agent begins to work on a message                 |
| `toolEnd`           | A tool call is done                                  |
| `turnEnd`           | The agent has answered, or an error stopped the work |

After a reload, the old version of a plugin gets `conversationEnd` and the new one
`conversationStart`.

A command in `commands/<name>.md` has a `description` and optionally an `argument`
between `---` lines, then the message. `$ARGUMENTS` stands for what the user typed.

A skill in `skills/<name>/SKILL.md` follows the [Agent Skills format](https://agentskills.io):
a `description` between `---` lines, then the instructions. Agents always see the
description, and load the rest when it fits. Other text files in its folder can be read
too, but scripts in it cannot be run. With `disable-model-invocation: true`, only the
user can start it.

## Names

Plugins cannot replace anything that is built in, or belongs to another plugin.

| What        | Name                         |
| ----------- | ---------------------------- |
| Tools       | `guard__rules`               |
| Commands    | `/guard:check-changes`       |
| Agents      | `guard:auditor`              |
| Skills      | `/guard:release`             |
| MCP servers | `guard-tickets`              |
| Their tools | `guard-tickets__find_ticket` |

A plugin's MCP servers start in the plugin's folder.

## What happens when a plugin fails

| Failure                                    | Result                                                         |
| ------------------------------------------ | -------------------------------------------------------------- |
| It cannot be loaded, or needs over 10 s    | Nothing of it is used. If it is `required`, the harness stops  |
| A guard throws, or needs over 5 s          | The tool call is blocked                                       |
| A result filter throws, or needs over 5 s  | The agent does not get the result, only that it was withheld   |
| A context source throws, or needs over 5 s | The agent works without it, and you are told once              |
| A tool throws, or exceeds the time limit   | The agent gets the error. The limit is `TOOL_TIMEOUT_MS`       |
| A command throws, or needs over 60 s       | The error is shown. Ctrl-C stops a command, too                |
| An `on` handler throws, or needs over 5 s  | It is logged. After 3 in a row, the plugin gets no more events |
| `onClose` needs over 5 s                   | The harness ends anyway                                        |
| One of its MCP servers is not available    | A problem is shown, also for a `required` plugin               |

Guards see every tool call of every agent, also of agents that work for another one,
and before you are asked for approval. They get a copy of the input, so they cannot
change it. Handlers get events in order, and agents do not wait for them.

Time limits only work while the plugin waits for something. Code that computes
without end, such as `while (true) {}`, blocks the whole harness.
