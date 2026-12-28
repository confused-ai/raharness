<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/svg/logo-on-dark.svg">
    <img src="brand/svg/logo-on-light.svg" alt="Raharness" width="420">
  </picture>
</h1>

An all-in-one agent for the terminal that works with many model providers: research,
writing, documents and slides, images, audio and video, data, files, apps and code.

## Install

**macOS, Linux and WSL**

```sh
curl -fsSL https://github.com/confused-ai/raharness/releases/latest/download/install.sh | sh
```

**Windows (PowerShell)**

```powershell
irm https://github.com/confused-ai/raharness/releases/latest/download/install.ps1 | iex
```

Nothing else has to be installed first. Run the same command again to update. To
install a certain version, set `RAHARNESS_VERSION`, for example to `v1.2.3`. On macOS you
also get an app with an icon, in the Applications folder of your home folder: it opens
Raharness in Terminal.

| System             | Processors      | Shell commands of the agent          |
| ------------------ | --------------- | ------------------------------------ |
| macOS              | Apple and Intel | yes                                  |
| Linux, also Alpine | x64 and ARM64   | yes, with `bubblewrap` installed     |
| Windows with WSL   | x64 and ARM64   | yes, with `bubblewrap` installed     |
| Windows            | x64 and ARM64   | no: there is no sandbox for them yet |

Alpine also needs `libstdc++` (`apk add libstdc++`).

## Set up

Raharness works with your own API keys. The first start asks for one; you can also
run this at any time, to add a key or change the model:

```sh
raharness setup                     # choose a provider, type the key, choose a model
raharness setup openai              # the same, for this provider
raharness keys                      # which keys are set; never shows a whole key
raharness keys remove openai        # delete one
raharness keys add GITHUB_TOKEN api.github.com   # a key that commands can use there
```

Setup tries the key with a very short request before it saves anything. You can have
keys for many providers: `/model` in the harness switches between their models.

- Keys are saved in `~/.raharness/.env`, as plain text that only your user account
  can read. They are sent only to their own provider.
- The agent cannot read that file, and its shell commands do not get your keys.
- A key of a site, such as `GITHUB_TOKEN` above, is saved in a file of its own. Commands
  only see a stand-in for it, and only that site gets the real key (macOS only so far).
- You can also edit the file by hand. [.env.example](.env.example) explains all
  settings. Variables of the environment come first.
- The `.env` of the project that you start `raharness` in is not read.

Then start `raharness` in the folder of your project. `raharness --help` shows the
options.

You can write while it works: press Enter, and it reads your message before its next step.
So you can correct it without stopping it.

While you type, it opens the connection to your provider, so the reply starts a little
sooner. That request has no key and nothing that you wrote.

## The parts of what it makes

When it makes something with three or more parts, such as a deck, a document, a web page or
an app, you see the parts as numbered tiles while they are made. A dotted tile is planned, a
double one is being worked on, `✓` was found in the finished file and `✗` needs something from
you; the others go on meanwhile.

Say a number to change one part, also while it works: `#7 keep this to three bullets`. Type
`#` to choose from the list. Questions that make nothing show no tiles.

### What commands of the agent can reach

They run in a sandbox without internet. If one needs it, such as `npm install`, the agent
asks you for the exact sites, for example `registry.npmjs.org`, and the command reaches only
those. This works on macOS so far. The details and the limits are in
[the design](docs/harness-spec.md#523-internet-for-commands--srcgate).

### Plugins

Plugins add tools, commands, agents and rules of your own: `/plugins add owner/repository`.
They run outside the sandbox, so add only those that you trust. How to write one is in
[docs/plugins.md](docs/plugins.md).

### Instructions for a project

What `AGENTS.md` and `CLAUDE.md` in the folder say is sent with every message. In a git
project, those of a subfolder are added when the agent first reads or changes a file there.
`/init` writes an `AGENTS.md` for you.

### What it remembers

You need to correct a mistake only once. The harness writes a rule from it, saves it without
asking, and sends it with everything you ask later, in this folder or everywhere. If the agent
still does it wrong, the rule becomes stricter. The same happens with a problem that comes back.
You see one line each time. A model can still miss a rule, so what must never happen belongs in a
permission rule.

- `/memory` shows the rules, and the facts that you asked the agent to remember. To drop one, say
  "forget ...", or edit the file that it names.
- When you ask for something like earlier work in the same folder, the agent is told what was
  done then, what failed and what you said about it. `/memory work` lists these notes.
- Each possible correction costs one small extra request. `LESSONS=off` and `WORK_NOTES=off` turn
  the two off.

### What it costs

The line below your message shows what the conversation has cost so far, and `/usage` also
shows today and this month. Two settings in `~/.raharness/.env` stop the work when an
amount in dollars is reached:

```sh
MAX_TURN_COST=0.50   # for one message, with all agents that work on it
MAX_DAY_COST=5       # for a day, with all conversations and scheduled tasks
```

These are estimates from list prices, for the models only: web searches and media made with
`create_media` are not counted, and the bill of your provider is what counts. A step that has begun is finished, so a limit can
be passed by a little. If the price of your model is not known, Raharness says so, and you
can set it with `MODEL_PRICES`.

## Skills

Skills are instructions for one kind of task. These come with Raharness, and the agent
picks the ones that fit your message by itself; only their names and short descriptions
are sent until then. You can also start one, for example with `/research electric bikes`.

| For           | Skills                                                                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Everyday work | `research`, `writing`, `data-analysis`, `organize-files`, `make-plan`, `web-page`                                                            |
| Documents     | `documents`, `presentations`, `spreadsheets`, `resume`, `invoices`, `meeting-notes`                                                          |
| Media         | `images`, `video`, `video-editing`, `audio`                                                                                                  |
| Content       | `copywriting`, `social-posts`, `content-plan`, `seo`                                                                                         |
| Business      | `lead-research`, `domain-names`, `grilling`                                                                                                  |
| Apps          | `web-app`, `mobile-app`, `app-testing`, `mcp-builder`                                                                                        |
| Design        | `frontend-design`, `web-design-guidelines`                                                                                                   |
| Code          | `init`, `review`, `security-review`, `simplify`, `debugging`, `commit`, `pr`, `changelog`, `react-best-practices`, `postgres-best-practices` |
| More skills   | `find-skills`, `new-skill`                                                                                                                   |

Thousands more are on [skills.sh](https://skills.sh). `/skills find video captions` searches
there and lets you choose one; `/skills add owner/repository@name` adds one that you know, also
from GitHub. You see each one before it is saved. `/skills` lists what you have.

`frontend-design` is by Anthropic (Apache 2.0), `react-best-practices` and
`web-design-guidelines` are by Vercel (MIT), `postgres-best-practices` is by Supabase (MIT),
and `debugging` and `grilling` follow those of Matt Pocock (MIT). Each has its license and source in [its folder](src/skills/built-in).

## Images, audio and video

The agent makes slides, Word files and PDFs with pictures, charts and one of six designs
without anything else. New images, voices, music and clips come from a service that you have a
key for:

| Key               | Images | Speech | Music and sounds | Video |
| ----------------- | ------ | ------ | ---------------- | ----- |
| OpenAI            | yes    |        |                  |       |
| Google            | yes    | yes    |                  | yes   |
| xAI               | yes    |        |                  | yes   |
| Mistral           |        | yes    |                  |       |
| Vercel AI Gateway | yes    | yes    | yes              | yes   |

- Each one asks you first, because it costs money and your text goes to that service.
- On a Mac, speech also works without a key, with the voices of the system.
- A new image shows right in the conversation in Kitty, Ghostty, WezTerm, and in VS Code
  once `terminal.integrated.enableImages` is on. Elsewhere you get a link to the file.
- Settings such as `IMAGE_MODEL` choose another model; [.env.example](.env.example) lists them.
- To put films and podcasts together, or to edit a video, `ffmpeg` has to be installed (on a
  Mac: `brew install ffmpeg`), and Python 3 for the scripts of `video` and `audio`.

## Connected services

Services with an MCP server give the agent more tools, such as your notes, your issues or
your calendar. Add one with a name and its address:

```
/mcp add notion https://mcp.notion.com/mcp
```

If the service wants you to sign in, your browser opens. `/mcp` lists your services,
`/mcp login`, `/mcp logout` and `/mcp remove` change them.

- Each call of such a tool asks you first, unless you allow that tool.
- Sign-ins are saved in `~/.raharness/raharness-sign-ins.json`, as plain text that only
  your user account can read. The agent cannot read that file.
- Servers that are programs, or that need a key or an app of your own, go into
  `~/.raharness/raharness-mcp.json`; [.env.example](.env.example) shows how.

## Web pages in a browser

Many pages only work in a real browser. If Chrome, Edge, Brave or Chromium is installed, the
agent can open such pages, read them, click, type, press keys and look at them. You see
nothing of it, as it works in the background. It also notices errors and failed requests of a
page, which helps when it tries out a web app of yours.

- It is **not your browser**: it has a profile of its own, which is deleted afterwards. It is
  signed in nowhere and cannot see your tabs, cookies or passwords.
- Opening a page, clicking, typing and pressing keys ask you first.
- It never types into fields for passwords, one-time codes or payment.
- It opens public pages with HTTPS, and `http://localhost` to try out a web app that runs on
  this computer. Other addresses in your own network are blocked.
- `CHROME_PATH` names another browser, and `CHROME_PATH=off` turns this off.

## On your phone

You can go on from your phone, with a Telegram bot of your own:

1. In Telegram, write `/newbot` to [@BotFather](https://t.me/BotFather). It gives you a token.
2. On the computer, go to the folder to work in and type `raharness phone`. It asks for the
   token once, and shows a link that connects your phone.
3. Write to your bot. It works on the computer, in that folder, and answers in the chat.

When something needs your approval, you get the whole call with buttons for yes and no.
Pictures and files that you send are read. What you write while it works is read before
its next step, and `/stop` stops it. The answers of scheduled tasks come to your phone too, also
when `raharness phone` is not running.

- The computer has to be on and awake, with `raharness phone` running. On a Mac,
  `caffeinate -i raharness phone` keeps it awake.
- Only you can use the bot: messages from others are ignored. But **whoever can use your
  Telegram account can use this too**, so turn on two-step verification there.
- Telegram can read what is written to and by bots. Do not use this for what it must not see.
- Messages from before the start are not carried out; you are told how many there were.
- Voice messages are not understood, and files that the agent makes stay on the computer.
- `raharness phone remove` disconnects the phone and deletes the token here.

## Scheduled tasks

Tasks can run by themselves, also while Raharness is closed. Ask for one in your own
words, or type it:

```
/schedule every weekday at 8:00 summarize the news about electric cars
/schedule tomorrow at 15:00 list the files in this folder that I have not used for a year
```

You get a notification with the answer. On macOS, allow notifications of Raharness when
you are asked. The answer also appears in Raharness if that is open, or
when you next open it.
`/schedule` lists your tasks, and `/schedule <name>` shows the last answer.

A repeated task can watch something for you: `/schedule every day at 9:00 tell me if this
page has news about the price`. Each run knows what the last ones found. If there is
nothing new, it stays quiet and you get no notification.

A task can also start when a new file arrives in a folder:

```
/schedule when a new file arrives in Downloads: give it a clear name and tell me what it is
```

The folder must be the one you are in or one inside it, and the colon is needed. Files that
arrive while the computer is off are done later. Files that the task makes itself do not start
it again. It starts at most 20 times in an hour, with up to 50 new files each time.

- **Nobody can approve anything during a run**, so whatever would ask you is refused. The
  answer says what that was, and `/schedule allow <name>` allows it for that task only.
  Try a new task at once with `/schedule run <name>`.
- Think before you allow a task both to read web pages or messages and to send something:
  a text that it reads could then try to make it send your data.
- Each run uses your model and costs what a message costs. It is stopped after 30 minutes.
  `MAX_DAY_COST` limits what all of them can cost in a day.
- This needs macOS, or Linux with systemd. The computer has to be on; a task that was
  missed runs once afterwards. On Linux, tasks only run while you are logged in, unless
  you turn on `loginctl enable-linger`.
- macOS may ask whether Raharness may open your Documents, Desktop or Downloads folder.

## In scripts

`raharness run` does one task and ends, for scripts and other programs:

```sh
raharness run "which files here are older than a year?"
git diff | raharness run "write a commit message" > message.txt
raharness run --edits "sort the notes in this folder by topic"
```

- Only the answer goes to the standard output, so you can save it or pipe it on.
- What you pipe in is given to the agent with the task, up to 200,000 characters.
- Nobody is asked anything: what needs approval is refused, unless your rules allow it.
  `--edits` lets it change files in this folder.
- It ends with 0 if it worked, 1 if it did not, 2 if something was refused, and 130 if you
  stopped it.

## Uninstall

First remove your scheduled tasks with `/schedule remove <name>`, as the system would go on
trying to start them.

- macOS, Linux, WSL: `rm -r ~/.local/share/raharness ~/.local/bin/raharness`
- macOS, also the app: `rm -r ~/Applications/Raharness.app`
- Windows: delete `%LOCALAPPDATA%\Programs\raharness`

Your settings and conversations stay in `~/.raharness` until you delete that too.

## Develop

This needs [Bun](https://bun.sh) 1.3.14. From source, settings come from `.env` in
this folder.

```sh
bun install
bun start
bun run typecheck
bun test
bun run test:installed   # builds the program for this computer, installs and tests it
bun run prices           # updates the prices of the models
```

## Release

1. Change `version` in `package.json` and commit it.
2. Tag that commit and push the tag: `git tag v1.2.3 && git push origin v1.2.3`

[The workflow](.github/workflows/release.yml) builds all systems, tests every build
on its own system, and publishes the release only if all tests pass. To try it
without publishing, start it by hand on the Actions page.
