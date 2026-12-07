---
status: complete
---

# Report V2 A4 portrait PDF download

Replaced the Report V2 toolbar's print action with a direct PDF download. The endpoint shares the existing snapshot owner/project/report/expiry checks and renders the frozen data and current overrides, with private/no-store download headers. It reuses the existing PDF reservation, subprocess timeout, process-tree cleanup, private temporary profile and output-size limit. The new worker serves only known shipped CSS/JavaScript in memory and blocks every other browser request.

Portrait exports use a 186 mm content area with 12 mm A4 margins, one card per row, chart resizing for paper geometry, extra room for boxplot labels, and multi-period and long-table pagination. Print/PDF output uses en dashes. HTML email code/templates and Report V1 are untouched; the shared automated API/email PDF mode keeps its existing script-free rendering path.

## Verification

- 41 focused Django print, email, visual-export and existing renderer tests passed.
- 51 API, Report V2 page and editor tests passed.
- Added real PDF multi-period/long-table test passed with five charts spanning pages and all 65 table rows retained.
- Real Chromium download/preview/email journey passed using 2,000 isolated synthetic studies; direct PDF download completed in approximately 3.5 seconds. Verified A4 portrait dimensions, all four chart images, en dashes, no new popup, no chart extending beyond card padding, and chart renderer width matching the resized element.
- All 98 Report V2 JavaScript tests passed.
- Rendered and visually inspected the three-page Showcase PDF and four-page grouped-chart/table PDF, including the final boxplot axis label and period/table page breaks.
- git diff --check passed. No deployment data or SMTP used.

## Handoff

No deployment/server restart performed. Changes are uncommitted: AGENTS.md restricts commits to django/.git, but the actual checkout uses the workspace-root .git. Planning files were kept under django/.planning; no root Git metadata was modified.

The supplied untracked PDF was left unchanged. Synthetic PDF/PNG evidence remains in the operating-system temporary primer-export-evidence directory.
