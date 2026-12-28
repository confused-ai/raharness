---
description: Sort invoices and receipts for taxes or bookkeeping, list them, or write an invoice. Use when the user has bills, receipts or expenses to organize or add up, or needs an invoice for a customer.
metadata:
  keywords: "invoice, receipt, bookkeeping, accountant, expenses, tax, taxes, tax return, bill my, bill a client, bill the client, bills, tax office, tax advisor, tax season, reimbursement, travel costs, vat return, payment reminder, charge my client"
---

Sorting those that exist

1. Look at what is there: count, kinds of files, how they are named. Read some with read_file, also pictures and scans.
2. Take from each: date of the invoice, seller, number, currency, net, tax, gross, what for. Do not guess what is not readable; mark it "check".
3. Check: net plus tax is gross; the same seller, number and amount twice is a double; a gap in monthly bills (such as rent) is one that is missing.
4. Make a list as .xlsx (skill spreadsheets), one row for each, with the file name, and totals for each month and category with formulas. Add up with calculate and compare.
5. Propose names such as `2027-03-14 Seller - what - 129.00 EUR.pdf` and folders for each year and category. Show ten examples and wait for a yes. Then move or copy with one command; never delete, also not doubles: put them into a folder "Doubles". Keep a list of old and new names, so that it can be undone.

Writing one

1. You need: name and address of both, tax or VAT number, invoice number (the next in the user's row), date, date of delivery, each item with quantity and price, tax rate, how and until when to pay. Ask for what is missing. What must be on it depends on the country: look it up from an official source.
2. Work out all sums with calculate. If no tax is added, the reason has to be on it.
3. Make .docx or .pdf with create_document, and read it back. Number and total must be right.

Which expenses can be deducted, and with which tax rate, is for their accountant: say so, and mark such rows instead of deciding.
