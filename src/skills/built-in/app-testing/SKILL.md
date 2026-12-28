---
description: Test a web app in a real browser like a user would, and report what is broken. Use when the user wants to try out a local web app, or check a flow such as sign-up or checkout.
metadata:
  keywords: "test my web app, test the site, test the website, in a browser, in the browser, click through, checkout flow, try the form, sign-up form, sign-up flow, end-to-end test, e2e, smoke test, playwright, test that login works, test that sign-up works, test the login, test the checkout, like a real person, like a real user, go through the registration, localhost, does the site still work, works in the browser, click every, as a new visitor, still order, still sign up, still log in, still pay, can get from, see if a customer, see if a visitor, see if people can"
---

1. Find out how it starts (README, package.json) and what matters most: usually signing in, the main action, and paying or sending. Write the list of what you will try before you start.
2. Start the server with run_command, `background` and `localhost`, on 127.0.0.1. Wait until its output says that it is ready. Use data for tests, never the real database, and no real mails or payments.
3. Open the page with use_browser. If you do not have it, use what the project has (Playwright, Cypress), or requests with curl on localhost, and say that nobody has seen the pages.
4. Work through each flow as a user: read the page, act, read again. Do not take a click for a success: check that what should be saved is there after opening the page again. Errors and failed requests that use_browser reports are findings too, even if the page looks right.
5. Then try to break it:
   - nothing filled in, much too long, `<b>x</b>`, emojis, a negative number, a date in the past
   - the button twice, back, reload in the middle, the address of a page without signing in, the number of somebody else's thing in the address
   - an empty list, one entry, very many
6. Look at the pictures (action look): is anything cut off, on top of something else, or hard to read? Can everything be reached with the keyboard (action press, key Tab)? For a phone, ask for a narrow layout test from the project's own tools if there is one.
7. When something fails, read the output of the server and find the cause in the code before you report it (skill debugging).
8. Report as a list, the worst first: what one does, what happens, what should happen, where in the code. Then what works, and what you did not try. Offer to fix it, and to turn the most important flow into an automatic test in the way the project does it.

Stop the server that you started, and only that one.
