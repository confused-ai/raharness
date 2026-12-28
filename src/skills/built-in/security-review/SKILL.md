---
description: Look for security holes (vulnerabilities) in a change or in a part of the code. Use when the user asks for a security review, or whether code is safe to expose.
metadata:
  keywords: "security review, security audit, security hole, security holes, vulnerability, vulnerabilities, exploit, hack, hacker, sql injection, injection, xss, csrf, penetration test, is it secure, safe to expose, secure enough, security problems, attacker, attack, hacked, secure, leak data, data leak, access other users, authorization flaw, malicious, security, bypass, safe from, leaked, break into, get hacked, could be hacked, hack into"
---

Find holes that somebody could really use. Report them; change nothing unless the user asked for fixes.

1. Find out what to review. Without another wish that is the change of this branch: `git diff HEAD`, new files, and `git diff <main branch>...HEAD`.
2. List where data from outside comes in: requests, files, messages, arguments, environment, results of other services.
3. Follow each of them to where it is used, and look for:
   - commands, SQL, templates, paths, HTML or addresses built from it (injection, path traversal, XSS, SSRF)
   - missing checks of who is asking and what they may do
   - secrets in code, logs, error messages or addresses
   - weak or home-made cryptography, predictable tokens, comparisons that leak timing
   - unsafe parsing, and input without a limit on size or time
   - checks that happen before the thing they check can still change
4. For each finding, describe an attack step by step. If a check elsewhere stops it, it is not a finding.

Report the most dangerous first: file and line, who can do what with it, and the smallest fix. Never print a secret that you find; say where it is. Name what you did not look at.
