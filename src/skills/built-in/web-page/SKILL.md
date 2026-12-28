---
description: Make a web page, dashboard, chart or diagram as one HTML file. Use when the user wants to see something, such as numbers as a chart, an overview, a report to click through, or a small interactive tool.
metadata:
  keywords: "web page, html page, html file, one html, dashboard, diagram, flowchart, flow chart, chart of, infographic, mind map, org chart, one-page, visualize, interactive chart, chart in html, in html, as html, simple website, single page, show these numbers, diagram of, draw a diagram, timeline of, how our services, architecture of, html invitation, small tool, as a chart, as a diagram"
---

Make one HTML file that works by itself when it is opened in a browser: its styles, scripts and data are inside, and it loads nothing from the internet.

1. Get the real data first, and work out numbers with calculate or a script. If you have to use examples, say so on the page.
2. Choose what fits the question:
   - change over time: a line; comparing things: bars, sorted, starting at zero; parts of a whole: one stacked bar; one number: big text with what it is compared to
   - how things connect or follow each other: a diagram in SVG with few boxes and labeled arrows
   - many exact values: a table that can be sorted
3. Draw charts and diagrams with SVG in the page. Label lines and bars directly, name the unit, and say in the heading what one should see.
4. Make it readable: `<!doctype html>`, `lang`, `<meta charset="utf-8">`, `<meta name="viewport" content="width=device-width">`, system fonts, text of at least 16px, good contrast in light and dark (`prefers-color-scheme`), no sideways scrolling on a phone, buttons that work with the keyboard. One accent color; do not tell things apart by color alone.
5. Put text from data into the page with `textContent`, never with `innerHTML`.
6. Check it: read the file again, run its script through a syntax check if there is a tool for it, and compare the numbers with the source.

Write it to a file with a clear name, and tell the user to open it. You cannot see the page yourself, so say that you have not checked how it looks.
