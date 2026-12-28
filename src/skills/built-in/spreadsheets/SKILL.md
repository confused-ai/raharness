---
description: Make an Excel workbook that calculates, such as a budget, tracker, price list or forecast. Use when the user wants a spreadsheet, an .xlsx, formulas or a template to fill in.
metadata:
  keywords: "spreadsheet, excel, xlsx, workbook, google sheets, formula, price list, budget tracker, pivot table, excel sheet, sheet that, track my expenses in, tracker for, budget template, csv into excel, loan calculator, vat calculator, pivot, to xlsx, xlsx file"
---

1. Ask what the workbook should answer, who fills it in, and how often. That decides the sheets; most need two or three.
2. Plan them:
   - Inputs: everything that can change, one in each row, with its unit and where it comes from. No number that a person decides is hidden in a formula.
   - Data: one row for each thing (payment, customer, day), one column for each fact, no empty rows, no totals in between.
   - Summary: the answers, calculated from the others. This sheet comes first.
3. Write it with create_document, ending .xlsx. Every heading starts a sheet with the one table below it, and the heading is its name. Keep names short and without spaces, so that formulas stay easy: `=SUM(Data!D2:D200)`.
   - The table starts in A1 and its head is row 1, so the first value is in row 2. Count rows carefully.
   - Numbers have no unit and no thousands separator. The unit goes into the head: "Price (EUR)". Dates are 2027-03-01, shares are 0.19 with "Share" in the head.
   - Useful: SUM, AVERAGE, SUMIFS, COUNTIFS, ROUND, IF, IFERROR, INDEX with MATCH, EDATE. Avoid new ones such as XLOOKUP and FILTER, which older programs do not have.
   - Guard divisions: `=IF(B2=0,0,C2/B2)`.
4. Check every formula by hand once: work out the expected results from the example values with calculate. Formulas get values only when the file is opened. If `soffice` is there, let it calculate and compare: `soffice --headless --convert-to pdf --outdir check a.xlsx`, then read the PDF with read_file. Look for #REF!, #DIV/0! and #NAME?.
5. Add a check where money is added up: a cell that compares two ways to the same total, and shows 0 when they agree.

Mark example values as examples. Tell the user which cells to fill in, what each sheet answers and which assumptions you made.
