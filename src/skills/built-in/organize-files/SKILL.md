---
description: Organize or tidy up many files, such as downloads, photos or invoices, and find duplicates, without losing any. Use when the user wants a mess cleaned up, or files moved or sorted by a rule.
metadata:
  keywords: "downloads, desktop folder, my desktop, tidy up my, my folders, organize my files, organize the files, sort my files, sort the files, organize files, duplicate files, duplicate photos, duplicates and, rename all, rename these, rename the files, sort the photos, sort my photos, photos by, scans, folder is a mess, into folders, folder structure, clean up my downloads, clean up my desktop, messy folder, archive old files, free up space, sort everything, by date and, documents folder, pictures folder, folder is chaos, chaos, sort my pictures, sort the pictures, sort these, sort all my"
---

Lost files cannot be made up for, so plan first and move later.

1. List what is there: how many files, which kinds, sizes and dates. Work only in the folder that the user named. Leave hidden files, program folders and folders with a `.git` alone.
2. Suggest a simple rule that fits what you see, such as `2026/2026-03-14 invoice power company.pdf`: dates as year-month-day so that they sort, few folders, the ending unchanged. If the date or kind is in the document, read it; do not guess it from the name.
3. Show the plan with some real examples of old and new names, how many files it touches, and which ones do not fit. Go on after the user agrees, unless they already gave the exact rule.
4. Do it with one script that
   - writes every old and new path to a list first, so that it can be taken back
   - never overwrites: if the name exists, it adds " (2)"
   - works with spaces and special characters in names
5. Duplicates are files with the same content (checksum), not the same name. Never delete: move them into a folder such as `to delete`, and let the user empty it.
6. Count again: the number of files before and after must be equal. Say where the list is and how to undo it.
