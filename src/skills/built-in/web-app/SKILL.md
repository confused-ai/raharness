---
description: Build a complete web app from an idea, with pages, data, sign-in and tests, that runs on this computer. Use when the user wants an app, a website with a backend, a tool for a team, a shop, or a prototype built.
metadata:
  keywords: "web app, web application, website where, site where, saas, online shop, web shop, online store, online tool, tool for our team, tool for my team, app for our team, prototype, with accounts, with login, with a login, booking system, build a site where, build a website where, site for our, website with a database, marketplace, people can, members can, neighbours can, customers can, web tool, web-based, booking tool, internal tool, full-stack, full stack app, with a database"
---

1. Understand the smallest version that is useful: who uses it, the one thing they come for, what has to be saved, who may see what. Ask at most five questions, each with your suggestion. Write the answer down as a list of what one can do, and what is left out for now.
2. Choose the plainest technology that does it, and what the user already knows or has:
   - one page, one person, nothing shared: one HTML file (skill web-page)
   - a few pages with saved data: one server with SQLite and HTML from the server
   - much interaction, several developers: Next.js or a similar framework with TypeScript and Postgres
     In an existing project, use what is there.
3. Commands here have no internet. Prefer what the runtime has itself (Bun or Node with SQLite, Python with sqlite3). If packages are needed, write the files with exact versions, and ask the user once to run the install command in their own terminal. Go on when it is done.
4. Build one thin slice first: one page, one table, one action, from the click to the database and back. Run it, then widen it. Keep it working after each step, and commit only if the user wants that.
5. Data first: tables with types, required fields, keys and what happens on delete. Changes to them go into migration files, never by hand.
6. Design: a small set of colors, sizes and spaces, used everywhere (skill frontend-design). Every page has its state for empty, loading, error and too much. It works at 375 pixels width, with the keyboard, and with labels on all fields.
7. Safety, from the start: check every input and every right on the server; queries with parameters; text escaped; passwords only as hashes from a known library, better a sign-in that exists; cookies httpOnly, secure and sameSite; secrets only in `.env`, which is not in git, with an `.env.example`; limits for uploads and requests.
8. Test it: automatic tests for the rules and for each action, also the wrong ones (not signed in, somebody else's data, empty, twice). Then use it as a user would (skill app-testing).
9. Leave a README: what it is, how to start, test and publish it. Say honestly what is missing before strangers may use it: backups, mail, legal pages, monitoring.

Start servers with `background` and `localhost`, on 127.0.0.1. Publishing it costs money or opens it to the world: prepare it and explain the steps, but let the user do them.
