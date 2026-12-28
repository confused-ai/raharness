<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/svg/logo-on-dark.svg">
  <img src="brand/svg/logo-on-light.svg" alt="Raharness" width="440">
</picture>

### Eight arms for your everyday work. One terminal.

Ask for a slide deck, a research report, a tidy Downloads folder, a video or a working app.<br>
Raharness makes it on your computer, with the AI model you choose.

[![Release](https://img.shields.io/github/v/release/confused-ai/raharness?color=1ac18a&label=release)](https://github.com/confused-ai/raharness/releases/latest)
[![CI](https://github.com/confused-ai/raharness/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/confused-ai/raharness/actions/workflows/ci.yml)
[![License: ISC](https://img.shields.io/badge/license-ISC-1ac18a)](LICENSE)
![macOS, Linux and Windows](https://img.shields.io/badge/macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-0d211e)

[Install](#install) · [What it does](#what-you-can-ask-for) · [Safety](#you-stay-in-control) · [Guide](docs/guide.md)

<img src="docs/images/making-a-deck.png" alt="Raharness drafting a slide deck: numbered tiles show which slides are planned, in progress and written, next to a small green octopus painting" width="820">

</div>

## Install

**macOS, Linux and WSL**

```sh
curl -fsSL https://github.com/confused-ai/raharness/releases/latest/download/install.sh | sh
```

**Windows (PowerShell)**

```powershell
irm https://github.com/confused-ai/raharness/releases/latest/download/install.ps1 | iex
```

Then add an API key, go to any folder and start:

```sh
raharness setup    # choose a provider, paste your key, choose a model
raharness
```

It is one download with everything inside: no Node, no Python, no Docker.

**Free to try.** `raharness setup free` offers the free models of [OpenRouter](https://openrouter.ai),
with a free key from there. With a second free key from [Free LLM Router](https://freellmrouter.com),
those with the fewest problems lately come first. Free models have a daily limit, and some of the
services behind them may train on what you send, so keep private files away from them. Or use a
model that runs on your own computer, with Ollama or LM Studio.

## What you can ask for

```
make a 9-slide deck about our plan for next year, with a chart of the revenue
compare the five best electric bikes under $2,000, with sources
sort my Downloads by topic and give the files clear names
turn these notes into an invoice as a PDF
find out why the tests fail, and fix it
```

|                        |                                                                                              |
| ---------------------- | -------------------------------------------------------------------------------------------- |
| **Documents**          | PowerPoint, Word and PDF files with charts, pictures and six designs                         |
| **Research**           | Reads web pages, in a real browser if needed, and searches with a Tavily or Brave key        |
| **Media**              | Images, speech, music and video, with the service you have a key for                         |
| **Files and data**     | Sorts, renames, summarizes and calculates, in the folder you choose                          |
| **Code**               | Reads a project, changes it, and runs its own type check, linter and tests before it is done |
| **While you are away** | Runs on a schedule or when a file arrives, and answers on your phone through Telegram        |

41 skills come with it, from `resume` to `security-review`, and it picks the right ones by
itself. `/skills find` searches thousands more on [skills.sh](https://skills.sh).

## Why Raharness

- **See the work, not a spinner.** Every slide, section or page is a numbered tile. Something off
  on slide 7? Type `#7 keep this to three bullets`, even while it is still working.
- **Correct it once.** It writes a rule from your correction and sends it along from then on.
- **Use any model.** Switch with `/model` whenever you like, without starting over.
- **Know what it costs.** The price is on screen as you go. Set a limit in dollars for one
  message or a whole day, and it stops there.
- **Take it back.** In a project folder, `/undo` shows what the last message changed and
  restores your files.

**Works with** Anthropic, OpenAI, Google Gemini and Vertex AI, Amazon Bedrock, Azure, Mistral,
xAI, DeepSeek, Groq, Cerebras, Together, Fireworks, OpenRouter, Vercel AI Gateway, OpenCode,
Ollama, LM Studio, and any server that speaks the OpenAI format.

## You stay in control

An agent with access to your computer needs real limits, so these are enforced by code and not
left to the model:

- **It asks first.** In the normal mode you approve each file change and command. Your own rules
  can allow, ask about or forbid anything.
- **Commands run in a sandbox** of your operating system, without internet. When one needs a site,
  you approve exactly that site (macOS so far).
- **Your keys stay yours.** They are saved on your computer and sent only to their own provider.
  The agent cannot read them.
- **Its browser is not your browser.** It has a separate, empty profile and never sees your
  cookies, tabs or passwords.

What you ask, and the files it reads for that, go to the model provider you chose. With a local
model they stay on your computer.

## Make it yours

- **Connect your services** through MCP: `/mcp add notion https://mcp.notion.com/mcp`
- **Add plugins** with tools, commands and agents of your own: [how to write one](docs/plugins.md)
- **Use it in scripts:** `git diff | raharness run "write a commit message"`
- **Take it with you:** `raharness phone` connects a Telegram bot that only you can use

The [guide](docs/guide.md) explains all of it.

## Systems

| System             | Processors      | Shell commands of the agent          |
| ------------------ | --------------- | ------------------------------------ |
| macOS              | Apple and Intel | yes                                  |
| Linux, also Alpine | x64 and ARM64   | yes, with `bubblewrap` installed     |
| Windows with WSL   | x64 and ARM64   | yes, with `bubblewrap` installed     |
| Windows            | x64 and ARM64   | no: there is no sandbox for them yet |

- **Update:** run the install command again. `RAHARNESS_VERSION=v1.2.3` installs that version.
- **Alpine** also needs `libstdc++` (`apk add libstdc++`).
- **macOS** also gets an app with an icon, in `~/Applications`, that opens Raharness in Terminal.
- **Remove it:** see [Uninstall](docs/guide.md#uninstall).

The installer checks every download against its SHA-256 checksum. You can read it first:
[install.sh](scripts/install.sh), [install.ps1](scripts/install.ps1).

## Develop

This needs [Bun](https://bun.sh) 1.3.14. From source, settings come from `.env` in this folder.

```sh
bun install
bun start
bun run typecheck
bun test
bun run test:installed   # builds the program for this computer, installs and tests it
bun run prices           # updates the prices of the models
```

How it is built, and why, is in the [design](docs/harness-spec.md).

Every push and pull request is [checked](.github/workflows/ci.yml): types, format, known
vulnerabilities, and all tests on Linux.

To release, open [New version](https://github.com/confused-ai/raharness/actions/workflows/new-version.yml),
click **Run workflow** and choose patch, minor or major. That tags the next version, and
[the release](.github/workflows/release.yml) builds and tests the programs for Linux and Windows.
If all tests pass, it makes a draft. Then run this on a Mac, which runs all tests there, adds the
programs for Macs and publishes the release:

```sh
scripts/release-mac.sh v1.2.3
```

Commits that start with `feat:`, `fix:` or `perf:`
are listed in its notes.

## License

[ISC](LICENSE). Some of the built-in skills are by others, each with its own license in
[its folder](src/skills/built-in).
