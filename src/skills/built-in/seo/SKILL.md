---
description: Improve how a website is found in Google and in answers of AI, with technical SEO, titles, content, structured data. Use when the user asks about SEO, ranking, keywords, search traffic or meta tags.
metadata:
  keywords: "seo, google, search engine, search results, search traffic, rank higher, ranking on, meta tag, meta description, sitemap, keywords, backlinks, cited by, found by chatgpt, visitors from google, more visitors, organic traffic, more traffic, found online, search console, rank for, show up in search"
---

1. Look at the real thing. With the source: read the templates, robots.txt, sitemap and headers. Without: fetch_url for the pages, `/robots.txt` and `/sitemap.xml`. Ask for the numbers of Google Search Console, if there are any; without them you do not know which searches bring people, and have to say so.
2. Check in this order; a page that cannot be found does not need better words:
   - Reachable: not blocked by robots.txt or `noindex`, status 200, in the sitemap, linked from another page, one address for each page (`canonical`, one of www or not, https). Does the HTML have the text without scripts?
   - Fast and usable: sizes of pictures given, scripts deferred, readable on a phone.
   - Understandable: one `<h1>`, a title of its own under 60 characters with the subject first, a description under 155 that makes one want to click, headings that say what follows, `alt` for pictures, links with words that say where they lead.
   - Helpful: does the page answer the question of its searchers at once, better than what ranks now? Look at the first results with web_search, if you have it. Who wrote it, when, on what experience or data?
   - Structured data (JSON-LD) that matches what one sees: Organization, Product, Article, Recipe, Event, LocalBusiness, BreadcrumbList.
   - Languages: `hreflang` in both directions.
3. Keywords: group searches by what people want (know, compare, buy, find a place), one page for each want. Do not make several pages for the same one, and do not repeat words for the machine.
4. For answers of AI: clear sentences that are true on their own, numbers with sources, a short definition or answer below each question, the name and facts of the company the same everywhere.
5. Report as a table: problem, where, proof, what to change, effect (high, medium, low), effort. The five that matter come first. Make the changes in the code if the user wants that, and check the new HTML.

Never promise a rank. No bought links, hidden text or made-up reviews: they get sites removed.
