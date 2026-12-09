---
status: resolved
trigger: Simplify report email and PDF exports, auto-close on successful email, and investigate missing erroneous reports.
---

The email checks the case-row export setting from the published card. Its previous renderer missed case rows within period payloads. The renderer now handles each period, with the existing 25-case cap across periods and the published permission applied to the whole card. Snapshot storage preserves the table column order.
Email uses the report title as its heading and subject title, then the optional sender note, content, and report metadata footer. Removed threshold copy and the snapshot notice from email, removed the snapshot notice from PDF, and simplified both layouts. Successful email shows Report sent and closes after five seconds.

Verification: 66 focused Django and Chromium tests passed using NAS scratch space. An additional 37 focused Django tests passed after the email layout refinement. All 102 JavaScript tests passed. Inspected all three pages of the synthetic PDF and the final synthetic HTML email screenshot.
