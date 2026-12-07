# Report V2 direct A4 portrait PDF download

Scope: Report V2's browser PDF export only. Preserve Report V1 and the existing HTML email flow and template.

1. Reuse snapshot scope/expiry checks and the bounded Chromium PDF subprocess to download the current frozen report, including charts. Keep the existing automated API/email PDF mode unchanged.
2. Set portrait print geometry, constrain card/chart widths, and resize charts before printing. Use en dashes in print/PDF output. Preserve the screen preview layout.
3. Verify snapshot authentication, expiry, frozen overrides, PDF errors, direct browser download, portrait page dimensions, chart containment, pagination, and existing email tests with synthetic data only.

Reach: report_v2 exports/routes, print template/styles/module, report toolbar and print action, existing agent_api PDF subprocess entry points (default behavior preserved), focused Python/JS/browser tests.

Planning remains under django/.planning as required. The checkout's actual Git directory is at the workspace root; do not write commits outside the instructed django/.git boundary.
