---
status: complete
---

# Persist report definitions and configure chart axes

- Mounted the private report definitions store as a named Compose volume and documented the first-rollout transfer for existing drafts and publications.
- Added month names to time-axis labels and optional per-card Y-axis bounds for line and bar charts. Web and print renderers receive the same bound settings.
- Verified the Compose mount path and declaration, 99 JavaScript tests, and 78 focused Django tests (77 passed, one skipped). Docker recreation requires a Docker host.
- The changes are local and uncommitted. Git metadata is at the workspace root, outside the instructed commit boundary.
