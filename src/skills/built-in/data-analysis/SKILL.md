---
description: Analyze data such as a CSV, spreadsheet, JSON or log for totals, trends, averages, duplicates and outliers. Use when the user asks what their data shows, or wants it cleaned, merged or reported on.
metadata:
  keywords: "csv, tsv, analyze, dataset, survey, statistics, trend, average, median, outlier, correlation, pattern in, totals, plot, revenue, this data, my data, our data, in this spreadsheet, log file, these numbers mean, by region, by month, per month, per region, over time, sales develop, sales by, percentage of, average order value, forecast from, results of the survey, this log"
---

1. Look before you count: the first lines, the number of rows, what each column means, its unit, and the period. Do not load a large file whole; use a script.
2. Check the data: empty cells, duplicates, numbers saved as text, mixed formats of dates and decimals ("1.234,5"), impossible values, total rows between the others. Say how many rows are affected and what you did with them.
3. Never change the original. Write cleaned data to a new file.
4. Do the math with a script in run_command, or calculate for single numbers; never in your head. Use what is installed; there is no internet for packages. Without Python, use another language that is there, or awk or sqlite3.
5. Check the result another way: do the parts add up to the total, does the number of rows after a merge fit, does one row worked out by hand agree?
6. Compare fairly: the same periods, shares instead of totals for groups of different size, the median when a few values are extreme. Two things that change together are not cause and effect. With few rows, say so.
   Answer: the finding in a sentence with its number, a small table, what you left out or assumed, and what the data cannot tell. For a chart use the skill web-page, for an Excel or Word file the skill documents.
