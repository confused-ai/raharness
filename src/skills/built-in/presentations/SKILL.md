---
description: Make a slide deck or pitch that tells a story, with pictures, charts, a theme and speaker notes. Use when the user wants a presentation, slides, a PowerPoint (.pptx), a pitch or a talk.
metadata:
  keywords: "presentation, slides, slide deck, slideshow for, deck, pitch, powerpoint, pptx, keynote, present our, present my, my talk, slides on, slides about, keynote about, lecture, give a talk, powerpoint about, speaker notes, investor deck"
---

1. Know three things before you write: who listens, what they should do or believe afterwards, and how long it takes. Ask for what you cannot find out; suggest an answer with each question. About one slide a minute.
2. Collect the facts. Every number needs a source; never make one up. What the user has to fill in stays marked.
3. Write only the headings first. Each is a full sentence with the message of its slide, such as "Web sales doubled after the new shop", not "Sales". Read alone, one after the other, they must tell the whole story. Show them to the user if the deck is long or important.
   - Pitch: problem, for whom, solution, proof, market, how it earns money, competition, team, what you ask for.
   - Decision: what to decide, recommendation, why, the options compared, risks, next steps with names and dates.
   - Report: the result, what drove it, what went wrong, what comes next.
   - Lesson: a question, the idea, an example, practice, summary.
4. Give each slide the one form that shows its message:
   - one strong sentence alone: a slide with only a short paragraph shows it large
   - two to four things side by side: `###` headings, which become cards
   - change or comparison: a chart, in a code block that starts with ```chart column (or bar, line, area, pie, doughnut) and holds a table; the text beside it says what to see
   - exact values: a small table, at most six rows
   - people, places, products: a picture, `![what it shows](file.png "caption")` on its own line
   - else at most five short points. Two slides in a row should not look the same.
5. Pictures: use the user's own first. With create_media (kind image) you can make some; each costs money, so say how many. Use one style for all, and none that is only decoration. The first slide looks best with one.
6. In a deck with more than eight slides, `#` headings between the `##` ones become dark slides that start a part.
7. Put what the speaker says in a quote (`>`) on each slide: full sentences, not the slide read aloud.
8. Make it with create_document, ending .pptx. Choose the theme that fits: classic (business), modern (technology), elegant (culture, food), nature (health, environment), bold (start-ups, events), dark (large screens). `color` takes the color of the user's brand.
9. Check it: read it with read_file and compare every number. If `soffice` and `pdftoppm` are there, make pictures and look at each slide with read_file: `soffice --headless --convert-to pdf deck.pptx && pdftoppm -r 60 -png deck.pdf look`. Too much text on a slide: split it or move it to the notes.

Tell the user where the file is, which numbers they should check, and what is still open. A deck that exists cannot be changed in place: write a new file.
