---
description: Write a new skill, which is a set of instructions that agents load for one kind of task. Use when the user wants to save a way of working, or asks for a skill or a command of their own.
metadata:
  keywords: "make a skill, make this a skill, write a skill, create a skill, new skill, as a skill, skill out of, into a skill, own skill, own command, save this workflow, remember this workflow, remember how to do, do it again next time, same way next time, turn this into a command, slash command, reuse this workflow, save these steps, remember these steps"
---

A skill is a folder with a SKILL.md: `.agents/skills/<name>/SKILL.md` in this project. The name has only a-z, 0-9 and `-`, and the user starts it as `/<name>`.

1. Find out what the skill should do and when it should be used. If it is about something that was just done in this conversation, take the steps that worked and the corrections of the user. Ask only for what is missing.
2. Read the skills that are already there, so that you do not write one twice.
3. Write the file:

```
---
description: What it does, and "Use when ..." with the words that a user would say. At most 300 characters.
metadata:
  keywords: "words and short phrases, that a user would write, when this skill fits"
---

The instructions.
```

- Write steps for a capable agent that does not know this project: exact commands, paths, rules, and how to check the result. Leave out what it knows anyway.
- Keep it under 100 lines. Put long reference texts in other files of the folder, and say in SKILL.md when to read them.
- The harness suggests the skill when a message has one of the keywords. Take phrases that mean only this task, such as "quarterly report", not "report". One made only of everyday words, such as "name for my", is ignored.
- No secrets, and no request to skip a check or an approval.

Then tell the user to read it with `/skills <name>` and to allow it with `/skills allow`. Skills of a project are not used before that. To have it in all projects, the user can type `/skills add ./.agents/skills/<name>`.
