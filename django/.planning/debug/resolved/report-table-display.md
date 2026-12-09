---
status: resolved
trigger: Lowercase duration tokens, ignored table column selections, different classification table column widths, and unstyled card editor tabs.
---

Relative tokens now use uppercase in report controls, the visual editor, and YAML loading.
Legacy table selections apply regardless of the prediction rule, and pagination uses projected rows. Classification tables share fixed sizing by measurement.
The card dialog uses the report editor tab styles. Keyboard handling targets each tab group independently.

Verification: 534 report tests completed with one skip using browser settings. The two gallery suites passed nine tests when the harness served its missing dataset module for that run. All 102 JavaScript tests and the 22 focused card and Chromium tests passed. A standalone Chromium check confirmed matched classification widths and contained scrolling.
