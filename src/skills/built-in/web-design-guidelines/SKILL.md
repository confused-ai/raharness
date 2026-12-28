---
description: Review the interface of a website or app for accessibility, forms, focus, animation, dark mode and wording, with rules from Vercel. Use when the user asks to check or audit a UI, its UX or its accessibility.
license: MIT
metadata:
  keywords: "accessibility, accessible, a11y, wcag, screen reader, keyboard navigation, color contrast, usability, audit the ui, audit my ui, ux review, check the ui, check my ui, blind people, blind users, visually impaired, color blind, disabled, disabilities, contrast, alt text, usable with, without a mouse, keyboard only, ux, focus states, focus state, focus ring"
  source: https://github.com/vercel-labs/agent-skills/tree/18e8440f8e9eebe072fe1617bf19af957e942a97/skills/web-design-guidelines
  changes: shorter description and instructions; the rules are unchanged
---

# Web Interface Guidelines

1. Read `references/command.md`: it has all rules and the format of the answer. Where it says `$ARGUMENTS`, use the files that the user asked to review.
2. Read those files. If none are named, take the interface files of the last change, or ask which ones.
3. Check them against the rules, and answer in that format: grouped by file, one line for each finding.

You see the code, not the page. Say so where a finding depends on how it looks.
