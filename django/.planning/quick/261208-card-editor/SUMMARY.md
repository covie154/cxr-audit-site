# Report V2 card editor

Implemented scalar prediction rules, card-local Visual and YAML editing, typed table results, and explicit chart mappings. The consolidation fixture at an inclusive cutoff of 80 evaluates five of seven eligible studies, with sensitivity of 66.7% and specificity of 50%.

Preview and Apply reconcile the same field snapshot. Retained bindings keep their pinned settings. Newly referenced fields use current settings. The enclosing report remains an unsaved draft until the existing Save or Publish action.

The five table presets cover Study list, Summary, Cross-tab, Classification performance, and Agreement. Report, CSV, print/PDF, and email share the effective scalar rule and caption. Summary-only Study list exports omit case records.

Verification used synthetic test data. The broad Report V2 Django run completed 507 tests with one skip. After the last chart adjustments, all 36 focused Django checks and all 102 JavaScript tests passed. Eight Chromium editor tests and one Chromium PDF export test also passed. Git diff check reported no whitespace errors.

Changes remain uncommitted as agreed.
