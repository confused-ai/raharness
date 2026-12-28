---
description: Make a Word, PDF or Excel file, such as a report, letter, proposal or contract, or read one. Use when the user wants a .docx, .pdf, .pptx or .xlsx, or has one that the task is about.
metadata:
  keywords: "pdf, docx, word document, word file, in word, contract, proposal, report as, form in, letterhead, quote for, business letter, docx file, formatted pdf, agreement, certificate, form to fill in, printable, user manual, handbook, white paper, terms and conditions, merge these pdfs"
---

Reading: read_file gives you the text of .docx, .pptx, .xlsx and .pdf files.

Making: create_document writes a new file from Markdown. The ending of the path decides the format. For slides, use the skill presentations; for workbooks with formulas, the skill spreadsheets.

1. Work out who will read it and what they should know or decide afterwards. Collect the facts first; never make up numbers, names or quotes. Mark what the user still has to fill in, such as [date].
2. Choose the parts that this kind of document needs:
   - report: summary with the result, what was found, what it means, what to do; details and sources at the end
   - proposal: the client's goal in their words, what you will do, what they get, time, price, what is not included, next step
   - letter: one page; why you write in the first sentence, what you want in the last
   - minutes: decisions first, then tasks with a name and a date
   - manual: one task for each section, numbered steps, what one sees after each
   - contract or policy: numbered sections, defined words, one rule in each sentence. Say that a lawyer should read it before it is signed.
3. Write it: `#` for the title, `##` for sections, short paragraphs, tables for numbers, lists only for real lists. The first paragraph has the most important thing.
4. Add what words cannot show: `![what it shows](file.png "caption")` on its own line for a PNG or JPEG. A chart is only drawn in .pptx; elsewhere it becomes a table, so for a report draw it with the tools that are there, such as Python, and put in the picture.
5. Choose the look: theme classic, modern, elegant, nature or bold, and `color` for the color of a brand. All documents that belong together get the same.
6. Create it, then read it back with read_file and compare: is everything there, and are the numbers right? If `soffice` and `pdftoppm` are there, look at the pages too: `soffice --headless --convert-to pdf a.docx && pdftoppm -r 60 -png a.pdf look`, then read_file on the pictures.

An existing file cannot be edited in place: its layout would be lost. Write a new file next to it, and say so. Tell the user where the file is.
