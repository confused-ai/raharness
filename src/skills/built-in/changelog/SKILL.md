---
description: Write a changelog or release notes from the git history, for users. Use when the user prepares a release, or wants to tell customers or an app store what is new since a version.
metadata:
  keywords: "changelog, release notes, what changed since, since version, since the last release, new release, new in version, since the last tag, since the last version, customers what is new, patch notes, customers get in, in this release, summarize the commits, commits since, changes since"
---

1. Find the range: the last tag (`git describe --tags --abbrev=0`) to HEAD, or what the user names. Look at how CHANGELOG.md and earlier notes are written, and keep that form.
2. Read `git log --no-merges --format='%h %s' <from>..HEAD` and `git diff --stat <from>..HEAD`. Commit messages can be wrong or empty: open the diff where it is not clear what a user notices.
3. Keep what a user notices: new, changed, fixed, removed, security. Leave out refactoring, tests and builds, unless the readers are developers of the project. Put commits about the same thing into one entry.
4. What breaks comes first, with what one has to do: old way, new way.
5. Write each entry from the side of the user, in one sentence: "Exports keep the order of your columns", not "fix sort in exporter". Names of settings and commands exactly as in the code. For a fixed security problem: how bad it is and who should update, without a recipe for using it.
6. Choose the version by the rules of the project; with semantic versions, breaking is major, new is minor, fixes are patch. Suggest it, do not set it unasked.
7. Check: does each entry have a commit, and does each large change have an entry? Thank people who helped if the project does that.

For customers: three highlights with what they are good for, then the list. App stores: at most 500 characters for Google Play, 4,000 for Apple, and the first two lines count. Do not tag, push or publish unless you are asked.
